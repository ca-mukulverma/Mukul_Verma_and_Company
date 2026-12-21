// The old Excel format (.xls, Excel 97-2003, BIFF8) read in the browser,
// cells only: enough for the bill registers billing software exports
// (Amrapali's "Party wise GSTR1 Summary"), so nobody has to open it in Excel
// and save it as .xlsx first. Numbers, text, shared strings, booleans and
// formulas' last values; no formats, dates stay as the text or serial number
// they are. Pure: used in the browser and in the tests.
import type { Cell, Sheets } from "./excel";

export class XlsError extends Error {}

const MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const END = 0xfffffffe;
const FREE = 0xffffffff;

/** An OLE compound file (.xls, .doc): true for its first bytes. */
export function isCompoundFile(bytes: Uint8Array): boolean {
  return bytes.length >= 512 && MAGIC.every((b, i) => bytes[i] === b);
}

// ── the compound file: the 'Workbook' stream out of it ──────────────────────

function streamOf(bytes: Uint8Array, wanted: string[]): Uint8Array | null {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (o: number) => dv.getUint32(o, true);
  const secSize = 1 << dv.getUint16(30, true);
  const miniSize = 1 << dv.getUint16(32, true);
  const fatCount = u32(44);
  const dirStart = u32(48);
  const miniCutoff = u32(56);
  const miniFatStart = u32(60);
  let difatNext = u32(68);
  const at = (s: number) => 512 + s * secSize;

  // the FAT's own sectors: 109 in the header, the rest in DIFAT sectors
  const fatSecs: number[] = [];
  for (let i = 0; i < 109 && fatSecs.length < fatCount; i++) {
    const s = u32(76 + i * 4);
    if (s !== FREE) fatSecs.push(s);
  }
  for (let guard = 0; difatNext !== END && difatNext !== FREE && fatSecs.length < fatCount && guard < 10_000; guard++) {
    const base = at(difatNext);
    for (let i = 0; i < secSize / 4 - 1 && fatSecs.length < fatCount; i++) {
      const s = u32(base + i * 4);
      if (s !== FREE) fatSecs.push(s);
    }
    difatNext = u32(base + secSize - 4);
  }
  const fat: number[] = [];
  for (const s of fatSecs) for (let i = 0; i < secSize / 4; i++) fat.push(at(s) + i * 4 + 4 <= bytes.length ? u32(at(s) + i * 4) : FREE);

  const chain = (start: number, table: number[]) => {
    const out: number[] = [];
    for (let s = start; s !== END && s !== FREE && s < table.length && out.length <= table.length; s = table[s]) out.push(s);
    return out;
  };
  const read = (start: number, size: number) => {
    const out = new Uint8Array(size);
    let off = 0;
    for (const s of chain(start, fat)) {
      if (off >= size) break;
      const part = bytes.subarray(at(s), Math.min(at(s) + secSize, bytes.length)).subarray(0, size - off);
      out.set(part, off);
      off += part.length;
    }
    return out;
  };

  // the directory
  const dirSecs = chain(dirStart, fat);
  const dir = new Uint8Array(dirSecs.length * secSize);
  dirSecs.forEach((s, i) => dir.set(bytes.subarray(at(s), at(s) + secSize), i * secSize));
  const dd = new DataView(dir.buffer);
  let root: { start: number; size: number } | null = null;
  let found: { start: number; size: number } | null = null;
  for (let o = 0; o + 128 <= dir.length; o += 128) {
    const type = dir[o + 66];
    if (!type) continue;
    const len = Math.max(0, Math.min(64, dd.getUint16(o + 64, true)) - 2);
    let name = "";
    for (let i = 0; i < len; i += 2) name += String.fromCharCode(dd.getUint16(o + i, true));
    const entry = { start: dd.getUint32(o + 116, true), size: dd.getUint32(o + 120, true) };
    if (type === 5) root = entry;
    else if (type === 2 && wanted.includes(name) && !found) found = entry;
  }
  if (!found) return null;
  if (found.size >= miniCutoff || !root) return read(found.start, found.size);

  // a small stream sits in the mini stream (64-byte sectors inside the root's stream)
  const mini = read(root.start, root.size);
  const miniFat: number[] = [];
  for (const s of chain(miniFatStart, fat)) for (let i = 0; i < secSize / 4; i++) miniFat.push(u32(at(s) + i * 4));
  const out = new Uint8Array(found.size);
  let off = 0;
  for (const s of chain(found.start, miniFat)) {
    if (off >= found.size) break;
    const part = mini.subarray(s * miniSize, s * miniSize + miniSize).subarray(0, found.size - off);
    out.set(part, off);
    off += part.length;
  }
  return out;
}

// ── BIFF8 records ───────────────────────────────────────────────────────────

interface Rec {
  type: number;
  data: Uint8Array;
}

function records(stream: Uint8Array): Rec[] {
  const out: Rec[] = [];
  const dv = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  for (let o = 0; o + 4 <= stream.length; ) {
    const type = dv.getUint16(o, true);
    const len = dv.getUint16(o + 2, true);
    out.push({ type, data: stream.subarray(o + 4, Math.min(o + 4 + len, stream.length)) });
    o += 4 + len;
  }
  return out;
}

const view = (d: Uint8Array) => new DataView(d.buffer, d.byteOffset, d.byteLength);

function chars(d: Uint8Array, o: number, n: number, wide: boolean): [string, number] {
  let s = "";
  if (wide) {
    const dv = view(d);
    for (let i = 0; i < n && o + 1 < d.length; i++, o += 2) s += String.fromCharCode(dv.getUint16(o, true));
  } else for (let i = 0; i < n && o < d.length; i++, o++) s += String.fromCharCode(d[o]);
  return [s, o];
}

// A string with a 16-bit length (LABEL, STRING) or an 8-bit one (sheet names)
function xlString(d: Uint8Array, o: number, lenBytes: 1 | 2): string {
  const n = lenBytes === 2 ? view(d).getUint16(o, true) : d[o];
  const flags = d[o + lenBytes];
  return chars(d, o + lenBytes + 1, n, !!(flags & 1))[0];
}

// The shared strings: the SST record and its CONTINUE records. A string's
// characters may run on into the next record, which then starts with a new
// flags byte (8 or 16 bits per character).
function sharedStrings(parts: Uint8Array[]): string[] {
  const out: string[] = [];
  let p = 0;
  let o = 8;
  const total = parts[0]?.length >= 8 ? view(parts[0]).getUint32(4, true) : 0;
  const next = () => {
    p++;
    o = 0;
  };
  const byte = () => {
    while (p < parts.length && o >= parts[p].length) next();
    return p < parts.length ? parts[p][o++] : 0;
  };
  const u16 = () => byte() | (byte() << 8);
  const u32 = () => (u16() | (u16() << 16)) >>> 0;
  const skip = (n: number) => {
    while (n > 0 && p < parts.length) {
      const take = Math.min(n, parts[p].length - o);
      o += take;
      n -= take;
      if (o >= parts[p].length && n > 0) next();
    }
  };
  for (let i = 0; i < total && p < parts.length; i++) {
    const n = u16();
    const flags = byte();
    let wide = !!(flags & 1);
    const runs = flags & 8 ? u16() : 0;
    const ext = flags & 4 ? u32() : 0;
    let s = "";
    let left = n;
    while (left > 0 && p < parts.length) {
      if (o >= parts[p].length) {
        next();
        if (p >= parts.length) break;
        wide = !!(parts[p][o++] & 1);
      }
      const room = Math.floor((parts[p].length - o) / (wide ? 2 : 1));
      const take = Math.min(left, room);
      const [txt, end] = chars(parts[p], o, take, wide);
      s += txt;
      o = end;
      left -= take;
      if (take === 0) o = parts[p].length;
    }
    skip(runs * 4 + ext);
    out.push(s);
  }
  return out;
}

function rk(v: number): number {
  let n: number;
  if (v & 2) n = v >> 2;
  else {
    const b = new DataView(new ArrayBuffer(8));
    b.setUint32(0, v & 0xfffffffc, false);
    b.setUint32(4, 0, false);
    n = b.getFloat64(0, false);
  }
  return v & 1 ? n / 100 : n;
}

/** Every sheet of an .xls as rows of cells (the same shape as readSheets gives for an .xlsx). */
export function readXls(input: ArrayBuffer | Uint8Array): Sheets {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!isCompoundFile(bytes)) throw new XlsError("This is not an Excel 97-2003 (.xls) file.");
  const stream = streamOf(bytes, ["Workbook", "Book"]);
  if (!stream) throw new XlsError("No workbook inside this .xls file.");
  const recs = records(stream);
  if (recs.some((r) => r.type === 0x002f)) throw new XlsError("This .xls is password-protected. Open it in Excel, remove the password and save it again.");

  // workbook globals: sheet names and their places, the shared strings
  const sheetsAt: { name: string; pos: number }[] = [];
  let sst: string[] = [];
  let offset = 0;
  const offsets: number[] = [];
  for (const r of recs) {
    offsets.push(offset);
    offset += 4 + r.data.length;
  }
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (r.type === 0x0085 && r.data.length >= 8) {
      const kind = r.data[5];
      if (kind === 0) sheetsAt.push({ pos: view(r.data).getUint32(0, true), name: xlString(r.data, 6, 1) });
    } else if (r.type === 0x00fc) {
      const parts = [r.data];
      for (let j = i + 1; j < recs.length && recs[j].type === 0x003c; j++) parts.push(recs[j].data);
      sst = sharedStrings(parts);
    }
  }

  const out: Sheets = {};
  for (const sh of sheetsAt) {
    let i = offsets.indexOf(sh.pos);
    if (i < 0) continue;
    const grid: Cell[][] = [];
    const put = (row: number, col: number, v: Cell) => {
      if (row > 1_000_000 || col > 16_384) return;
      while (grid.length <= row) grid.push([]);
      const line = grid[row];
      while (line.length <= col) line.push(null);
      line[col] = v;
    };
    let pendingFormula: [number, number] | null = null;
    for (i = i + 1; i < recs.length; i++) {
      const { type, data } = recs[i];
      if (type === 0x000a) break; // EOF of the sheet
      const dv = view(data);
      if (data.length < 6 && type !== 0x0207) continue;
      const row = data.length >= 2 ? dv.getUint16(0, true) : 0;
      const col = data.length >= 4 ? dv.getUint16(2, true) : 0;
      if (type === 0x00fd && data.length >= 10) put(row, col, sst[dv.getUint32(6, true)] ?? "");
      else if (type === 0x0203 && data.length >= 14) put(row, col, dv.getFloat64(6, true));
      else if (type === 0x027e && data.length >= 10) put(row, col, rk(dv.getUint32(6, true)));
      else if (type === 0x00bd) {
        const last = dv.getUint16(data.length - 2, true);
        for (let c = col, o = 4; c <= last && o + 6 <= data.length - 2; c++, o += 6) put(row, c, rk(dv.getUint32(o + 2, true)));
      } else if (type === 0x0204 || type === 0x00d6) put(row, col, xlString(data, 6, 2));
      else if (type === 0x0205 && data.length >= 8) put(row, col, data[7] ? null : !!data[6]);
      else if (type === 0x0006 && data.length >= 14) {
        pendingFormula = null;
        if (data[12] === 0xff && data[13] === 0xff) {
          const t = data[6];
          if (t === 0) pendingFormula = [row, col]; // the text comes in the next STRING record
          else if (t === 1) put(row, col, !!data[8]);
          else put(row, col, null);
        } else put(row, col, dv.getFloat64(6, true));
      } else if (type === 0x0207 && pendingFormula) {
        put(pendingFormula[0], pendingFormula[1], xlString(data, 0, 2));
        pendingFormula = null;
      }
    }
    out[sh.name] = grid;
  }
  return out;
}
