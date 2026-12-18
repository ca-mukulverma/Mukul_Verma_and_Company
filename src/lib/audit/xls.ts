// Old Excel files (.xls, BIFF8 in an OLE2 compound file) read into rows, without any package. Marg ERP saves its
// reports this way ("MARG ERP AI+ Excel Report"), and the client's staff put them in the shared folder as they are,
// so the desk reads them instead of asking for .xlsx. Only what a report holds is read: text (shared strings and
// inline), numbers (NUMBER, RK, MULRK), formula results and booleans. Formatting, dates as formats and merged
// cells are not; a date typed as text ("01-04-2026") stays text, which is how Marg writes it.

export type XlsRows = unknown[][];

const FREE = -1, END = -2; // FAT: free sector, end of chain

/** The streams of a compound file by name ("Workbook", "Book" ...). */
function cfbStreams(buf: Buffer): Map<string, Buffer> {
  if (buf.length < 512 || buf.readUInt32LE(0) !== 0xe011cfd0 || buf.readUInt32LE(4) !== 0xe11ab1a1) throw new Error("not an OLE2 file");
  const ss = 1 << buf.readUInt16LE(0x1e);
  const mss = 1 << buf.readUInt16LE(0x20);
  const nFat = buf.readUInt32LE(0x2c);
  const dirStart = buf.readInt32LE(0x30);
  const cutoff = buf.readUInt32LE(0x38);
  const miniFatStart = buf.readInt32LE(0x3c);
  let difatNext = buf.readInt32LE(0x44);
  const sector = (n: number) => {
    const at = (n + 1) * ss;
    if (n < 0 || at >= buf.length) throw new Error("bad sector");
    return buf.subarray(at, Math.min(at + ss, buf.length));
  };
  // the FAT's own sectors: 109 in the header, the rest in the DIFAT chain
  const fatSectors: number[] = [];
  for (let i = 0; i < 109 && fatSectors.length < nFat; i++) fatSectors.push(buf.readInt32LE(0x4c + 4 * i));
  for (let guard = 0; difatNext >= 0 && fatSectors.length < nFat && guard < 1e5; guard++) {
    const s = sector(difatNext);
    for (let i = 0; i < ss / 4 - 1 && fatSectors.length < nFat; i++) fatSectors.push(s.readInt32LE(4 * i));
    difatNext = s.readInt32LE(ss - 4);
  }
  const fat: number[] = [];
  for (const f of fatSectors) {
    const s = sector(f);
    for (let i = 0; i + 4 <= s.length; i += 4) fat.push(s.readInt32LE(i));
  }
  const chain = (start: number, next: number[]) => {
    const out: number[] = [];
    const seen = new Set<number>();
    for (let n = start; n !== END && n !== FREE && n >= 0; n = next[n]) {
      if (seen.has(n) || n >= next.length) break;
      seen.add(n);
      out.push(n);
    }
    return out;
  };
  const big = (start: number, size?: number) => {
    const b = Buffer.concat(chain(start, fat).map(sector));
    return size === undefined ? b : b.subarray(0, size);
  };
  const dir = big(dirStart);
  const entries: { name: string; type: number; start: number; size: number }[] = [];
  for (let i = 0; i + 128 <= dir.length; i += 128) {
    const nameLen = dir.readUInt16LE(i + 0x40);
    const name = nameLen > 2 ? dir.subarray(i, i + nameLen - 2).toString("utf16le") : "";
    entries.push({ name, type: dir[i + 0x42], start: dir.readInt32LE(i + 0x74), size: dir.readUInt32LE(i + 0x78) });
  }
  const root = entries.find((e) => e.type === 5);
  let mini: Buffer | null = null, miniFat: number[] = [];
  const out = new Map<string, Buffer>();
  for (const e of entries) {
    if (e.type !== 2) continue;
    if (e.size < cutoff) {
      if (!mini) {
        mini = root ? big(root.start, root.size) : Buffer.alloc(0);
        const mf = miniFatStart >= 0 ? big(miniFatStart) : Buffer.alloc(0);
        miniFat = [];
        for (let i = 0; i + 4 <= mf.length; i += 4) miniFat.push(mf.readInt32LE(i));
      }
      const m = mini;
      out.set(e.name, Buffer.concat(chain(e.start, miniFat).map((n) => m.subarray(n * mss, n * mss + mss))).subarray(0, e.size));
    } else out.set(e.name, big(e.start, e.size));
  }
  return out;
}

interface Rec { type: number; data: Buffer }

function records(wb: Buffer): Rec[] {
  const out: Rec[] = [];
  for (let i = 0; i + 4 <= wb.length; ) {
    const type = wb.readUInt16LE(i), len = wb.readUInt16LE(i + 2);
    out.push({ type, data: wb.subarray(i + 4, i + 4 + len) });
    i += 4 + len;
  }
  return out;
}

/** The shared strings: the SST record and its CONTINUE records, where a string's characters may run on. */
function sharedStrings(parts: Buffer[]): string[] {
  let p = 0, at = 0;
  const left = () => parts[p].length - at;
  const ensure = () => { while (p < parts.length && at >= parts[p].length) { p++; at = 0; } };
  const bytes = (n: number) => { // plain bytes, may run on into the next record (rich-text runs, phonetic data)
    const out: Buffer[] = [];
    while (n > 0) {
      ensure();
      if (p >= parts.length) break;
      const take = Math.min(n, left());
      out.push(parts[p].subarray(at, at + take));
      at += take;
      n -= take;
    }
    return Buffer.concat(out);
  };
  const u8 = () => bytes(1)[0] ?? 0;
  const u16 = () => { const b = bytes(2); return b.length === 2 ? b.readUInt16LE(0) : 0; };
  const u32 = () => { const b = bytes(4); return b.length === 4 ? b.readUInt32LE(0) : 0; };
  u32(); // total
  const unique = u32();
  const out: string[] = [];
  for (let k = 0; k < unique; k++) {
    ensure();
    if (p >= parts.length) break;
    const cch = u16();
    let flags = u8();
    const runs = flags & 0x08 ? u16() : 0;
    const ext = flags & 0x04 ? u32() : 0;
    let s = "", need = cch;
    while (need > 0) {
      ensure();
      if (p >= parts.length) break;
      if (at === 0 && s.length > 0) flags = (flags & ~1) | (parts[p][at++] & 1); // a CONTINUE restarts with its own width
      const wide = flags & 1;
      const n = Math.min(need, Math.floor(left() / (wide ? 2 : 1)));
      if (n <= 0) { at = parts[p].length; continue; }
      const chunk = parts[p].subarray(at, at + n * (wide ? 2 : 1));
      s += wide ? chunk.toString("utf16le") : chunk.toString("latin1");
      at += chunk.length;
      need -= n;
    }
    bytes(runs * 4);
    bytes(ext);
    out.push(s);
  }
  return out;
}

function rk(v: number): number {
  let n: number;
  if (v & 2) n = v >> 2;
  else {
    const b = Buffer.alloc(8);
    b.writeInt32LE(v & 0xfffffffc, 4);
    n = b.readDoubleLE(0);
  }
  return v & 1 ? n / 100 : n;
}

/** A BIFF8 string with a 16-bit (LABEL) or 8-bit (sheet name) length. */
function biffString(d: Buffer, at: number, lenBytes: 1 | 2): string {
  const cch = lenBytes === 2 ? d.readUInt16LE(at) : d[at];
  const flags = d[at + lenBytes];
  const s = at + lenBytes + 1;
  return flags & 1 ? d.subarray(s, s + cch * 2).toString("utf16le") : d.subarray(s, s + cch).toString("latin1");
}

/** Every sheet's rows (first sheet first), as readSheets gives them for .xlsx. */
export function readXls(buf: Buffer): { name: string; rows: XlsRows }[] {
  const streams = cfbStreams(buf);
  const wb = streams.get("Workbook") ?? streams.get("Book") ?? [...streams.entries()].find(([n]) => /^(work)?book$/i.test(n))?.[1];
  if (!wb) throw new Error("no workbook stream");
  const recs = records(wb);
  if (recs[0]?.type !== 0x0809) throw new Error("not a BIFF workbook");
  if (recs[0].data.readUInt16LE(0) !== 0x0600) throw new Error("only Excel 97-2003 (.xls BIFF8) files are read");
  // the globals: sheet names and offsets, and the shared strings
  const sheets: { name: string; pos: number }[] = [];
  let sst: string[] = [];
  let offset = 0;
  const posOf = new Map<number, number>(); // stream offset -> record index
  for (let i = 0; i < recs.length; i++) {
    posOf.set(offset, i);
    offset += 4 + recs[i].data.length;
  }
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (r.type === 0x000a) break; // EOF of the globals
    if (r.type === 0x002f) throw new Error("the file is protected with a password");
    if (r.type === 0x0085) {
      if (r.data[5] !== 0) continue; // not a worksheet (chart, macro sheet)
      sheets.push({ pos: r.data.readUInt32LE(0), name: biffString(r.data, 6, 1) });
    }
    if (r.type === 0x00fc) {
      const parts = [r.data];
      for (let j = i + 1; j < recs.length && recs[j].type === 0x003c; j++) parts.push(recs[j].data);
      sst = sharedStrings(parts);
    }
  }
  return sheets.map((sh) => {
    const rows: XlsRows = [];
    const put = (r: number, c: number, v: unknown) => {
      (rows[r] ??= [])[c] = v;
    };
    let i = posOf.get(sh.pos);
    if (i === undefined) return { name: sh.name, rows };
    let formulaAt: [number, number] | null = null;
    for (i++; i < recs.length; i++) {
      const { type, data: d } = recs[i];
      if (type === 0x000a) break; // EOF of the sheet
      if (type === 0x0809) { // an embedded chart's BOF: skip to its EOF
        let depth = 1;
        while (depth && ++i < recs.length) depth += recs[i].type === 0x0809 ? 1 : recs[i].type === 0x000a ? -1 : 0;
        continue;
      }
      if (d.length < 6 && type !== 0x0207) continue;
      switch (type) {
        case 0x0203: put(d.readUInt16LE(0), d.readUInt16LE(2), d.readDoubleLE(6)); break; // NUMBER
        case 0x027e: put(d.readUInt16LE(0), d.readUInt16LE(2), rk(d.readInt32LE(6))); break; // RK
        case 0x00bd: { // MULRK
          const r = d.readUInt16LE(0), c0 = d.readUInt16LE(2);
          for (let k = 0; 4 + k * 6 + 6 <= d.length - 2; k++) put(r, c0 + k, rk(d.readInt32LE(4 + k * 6 + 2)));
          break;
        }
        case 0x00fd: put(d.readUInt16LE(0), d.readUInt16LE(2), sst[d.readUInt32LE(6)] ?? ""); break; // LABELSST
        case 0x0204: put(d.readUInt16LE(0), d.readUInt16LE(2), biffString(d, 6, 2)); break; // LABEL
        case 0x00d6: put(d.readUInt16LE(0), d.readUInt16LE(2), biffString(d, 6, 2)); break; // RSTRING
        case 0x0205: put(d.readUInt16LE(0), d.readUInt16LE(2), d[7] ? "" : !!d[6]); break; // BOOLERR (errors blank)
        case 0x0006: { // FORMULA: the cached result
          const r = d.readUInt16LE(0), c = d.readUInt16LE(2);
          formulaAt = null;
          if (d.readUInt16LE(12) === 0xffff) {
            if (d[6] === 0) formulaAt = [r, c]; // a string: in the STRING record that follows
            else if (d[6] === 1) put(r, c, !!d[8]);
            else put(r, c, "");
          } else put(r, c, d.readDoubleLE(6));
          break;
        }
        case 0x0207: // STRING (a formula's text result)
          if (formulaAt) put(formulaAt[0], formulaAt[1], biffString(d, 0, 2));
          formulaAt = null;
          break;
      }
    }
    for (let r = 0; r < rows.length; r++) {
      rows[r] ??= [];
      for (let c = 0; c < rows[r].length; c++) if (rows[r][c] === undefined) rows[r][c] = "";
    }
    return { name: sh.name, rows };
  });
}

/** An HTML table saved with an .xls name (some programs export so): its rows. */
export function readHtmlTable(text: string): XlsRows {
  const decode = (s: string) =>
    s.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).trim();
  const rows: XlsRows = [];
  for (const tr of text.match(/<tr[\s\S]*?<\/tr>/gi) ?? []) {
    const cells: unknown[] = [];
    for (const m of tr.matchAll(/<t([dh])([^>]*)>([\s\S]*?)<\/t\1>/gi)) {
      cells.push(decode(m[3]));
      const span = /colspan\s*=\s*"?(\d+)/i.exec(m[2]);
      for (let k = 1; span && k < Number(span[1]); k++) cells.push("");
    }
    rows.push(cells);
  }
  return rows;
}
