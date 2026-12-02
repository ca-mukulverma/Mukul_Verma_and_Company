#!/usr/bin/env node
// Turns the GST desk's GSTR-2B Reconciliation / GSTR-3B Workbench HTML into
// the page the app serves from public/gst-tools/ (see docs/GST_CHAIN.md):
//
//   node scripts/gst-tools-patch.mjs gstr2b path/to/GSTR-2B_Reconciliation.html v1
//   node scripts/gst-tools-patch.mjs gstr3b path/to/GSTR-3B_Workbench_v2.html v2
//
// writes public/gst-tools/gstr2b-v1.html / gstr3b-v2.html. The patches add
// hooks the app's bridge scripts listen to (window.WBHook: file added /
// removed, processed, and reading the portal's 2B JSON), expose the page's
// functions (window.W2 / window.W3), and on the 3B page add the GSTR-1A
// liability change to the calculation. Each must match exactly once; if a
// new version changed that code, the script stops and names the patch.
//
// Keep every version already served: saved work opens in the version it was
// made on. Add the new one to PAGES / CURRENT_VERSION in src/lib/gst-tools.ts.

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Shared by both pages; the bridges are cached for a year, so a changed one
// gets a new name (core-2.js…) and these constants change with it
export const CORE = "core-1.js";
export const BRIDGES = { gstr2b: "gstr2b-1.js", gstr3b: "gstr3b-1.js" };

const common = (tool, version) => [
  {
    name: "version marker",
    find: "</title>",
    once: true,
    replace: `</title>\n<meta name="wb-version" content="${tool}-${version}">`,
  },
  {
    name: "privacy line",
    find: '<p class="privacy">🔒 Sab processing isi browser me. Client ka data kisi server par nahi jaata.</p>',
    replace: '<p class="privacy">🔒 Processing isi browser me hoti hai. Files aur kaam office app me is client + period ke saath save hote hain.</p>',
  },
  {
    name: "hook helper",
    find: "const $=s=>document.querySelector(s);",
    replace:
      "const $=s=>document.querySelector(s);\n" +
      "// App bridge hooks (public/gst-tools/); a failing hook never stops the page\n" +
      "const hook=(n,...a)=>{ try{ const h=window.WBHook; if(h&&typeof h[n]==='function') return h[n](...a); }catch(e){ console.error('WBHook '+n,e); } };",
  },
  {
    name: "2B JSON from the portal",
    find: "const t=G3.read2B(GST.readWorkbook(buf),file.name);",
    replace: "const t=hook('read2B',buf,file.name)||G3.read2B(GST.readWorkbook(buf),file.name);",
  },
  {
    name: "file added",
    find: "    }catch(e){ item.err=true; item.status='Error: '+(e.message||e); }\n    renderSlot(s);",
    replace: "    }catch(e){ item.err=true; item.status='Error: '+(e.message||e); }\n    renderSlot(s);\n    hook('fileAdded',s,item,file);",
  },
  {
    name: "file removed",
    find: "const k=ST[s].findIndex(x=>x.id===id); if(k>=0) ST[s].splice(k,1);",
    replace: "const k=ST[s].findIndex(x=>x.id===id); if(k>=0){ hook('fileRemoved',s,ST[s][k]); ST[s].splice(k,1); }",
  },
  {
    name: "bridge scripts",
    find: "</script>\n</body>\n</html>",
    replace: `</script>\n<script src="/gst-tools/${CORE}"></script>\n<script src="/gst-tools/${BRIDGES[tool]}"></script>\n</body>\n</html>`,
  },
];

const PATCHES = {
  gstr2b: (v) => [
    ...common("gstr2b", v),
    { name: "2B JSON accepted", find: 'accept=".xlsx,.xls" data-slot="tbB"', replace: 'accept=".xlsx,.xls,.json" data-slot="tbB"' },
    { name: "processed", find: "B.R=R; renderB(R);", replace: "B.R=R; renderB(R); hook('processed','2B');" },
    {
      name: "functions for the bridge",
      find: "buildNav();\n\n})();\n</script>",
      replace: "buildNav();\nwindow.W2={ST,B,onFiles,renderSlot,afterChange,renderBookMaps,renderB,saveFile,show,periodText,ctx,makeTabs};\n\n})();\n</script>",
    },
  ],
  gstr3b: (v) => [
    ...common("gstr3b", v),
    { name: "2B JSON accepted", find: 'accept=".xlsx,.xls" data-slot="tbA"', replace: 'accept=".xlsx,.xls,.json" data-slot="tbA"' },
    { name: "universal removed", find: "if(s==='uni') ST.uni=null;", replace: "if(s==='uni'){ hook('fileRemoved','uni',ST.uni); ST.uni=null; }" },
    { name: "processed", find: "A.res=r; renderA(r);", replace: "A.res=r; renderA(r); hook('processed','3B');" },
    {
      name: "GSTR-1A rows",
      find: "['otherRcmTx','RCM ke upar taxable value']];",
      replace: "['otherRcmTx','RCM ke upar taxable value'],\n  ['sec','GSTR-1A (GSTR-1 ke baad badla hua output tax)'],['liab1a','GSTR-1A: output tax me badlav (+/-)'],['liab1aTx','GSTR-1A: taxable value me badlav (+/-)']];",
    },
    { name: "single-value rows", find: "if(k==='otherRcmTx'){", replace: "if(k==='otherRcmTx'||k==='liab1aTx'){" },
    { name: "single-value ids", find: "i.id='in_otherRcmTx';", replace: "i.id='in_'+k;" },
    { name: "GSTR-1A into the calculation", find: "mode:$('#mode').value});", replace: "mode:$('#mode').value,liabAdj:vec('liab1a'),liabAdjTx:val('in_liab1aTx')});" },
    {
      name: "GSTR-1A liability",
      find: "const net = { I: s3.net.igst, C: s3.net.cgst, S: s3.net.sgst, X: 0 };",
      replace:
        "const net = { I: s3.net.igst, C: s3.net.cgst, S: s3.net.sgst, X: 0 };\n" +
        "    // GSTR-1A filed after the GSTR-1: its change to the output tax (app patch)\n" +
        "    if (inp.liabAdj) HEADS.forEach(h => { net[h] = r2(net[h] + z(inp.liabAdj[h])); });",
    },
    { name: "GSTR-1A taxable", find: "taxableNet: s3.net.taxable,", replace: "taxableNet: r2(s3.net.taxable + z(inp.liabAdjTx)), gstr1a: !!(inp.liabAdj && HEADS.some(h => z(inp.liabAdj[h]))) || !!z(inp.liabAdjTx)," },
    {
      name: "functions for the bridge",
      find: "buildNav();\n\n})();\n</script>",
      replace: "buildNav();\nwindow.W3={ST,A,onFiles,renderSlot,afterChange,runCalc,saveFile,show,vec,val,makeTabs};\n\n})();\n</script>",
    },
  ],
};

export function patchTool(html, tool, version) {
  if (!PATCHES[tool]) throw new Error(`Tool should be gstr2b or gstr3b, not "${tool}"`);
  if (!/^v\d+[a-z0-9-]*$/.test(version)) throw new Error(`Version should look like v2, not "${version}"`);
  if (html.includes('name="wb-version"')) throw new Error("This file is already patched");
  let out = html;
  for (const p of PATCHES[tool](version)) {
    const count = out.split(p.find).length - 1;
    if (p.once ? count < 1 : count !== 1) {
      throw new Error(`Patch "${p.name}": expected the code once, found it ${count} times. Update scripts/gst-tools-patch.mjs for this version.`);
    }
    out = out.replace(p.find, () => p.replace);
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [tool, input, version] = process.argv.slice(2);
  if (!tool || !input || !version) {
    console.error("Usage: node scripts/gst-tools-patch.mjs <gstr2b|gstr3b> <file.html> <version, e.g. v2>");
    process.exit(1);
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const target = path.join(root, "public", "gst-tools", `${tool}-${version}.html`);
  await writeFile(target, patchTool(await readFile(input, "utf8"), tool, version));
  console.log(`Wrote ${path.relative(root, target)}. Add "${tool}-${version}" to PAGES and CURRENT_VERSION in src/lib/gst-tools.ts.`);
}
