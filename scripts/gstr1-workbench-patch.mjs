#!/usr/bin/env node
// Turns a GSTR-1 Workbench HTML (the standalone file used on the GST desk)
// into the version the app serves from public/gstr1-workbench/<version>.html
// (see docs/GSTR1_WORKBENCH.md):
//
//   node scripts/gstr1-workbench-patch.mjs <GSTR-1_Workbench.html> v7
//
// It adds small hooks the app's bridge script (public/gstr1-workbench/bridge-N.js)
// listens to (file added / removed, working processed), keeps the register
// lines with the result (they make the compact saved working), exposes the
// workbench's functions to the bridge, and loads the bridge. Each patch must
// match exactly once; if a new workbench version changed that code, the
// script stops and says which patch to update.
//
// Keep every version already served: saved workings are rebuilt with the
// version they were made on.

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const BRIDGE = "bridge-1.js";

const PATCHES = [
  {
    name: "version marker",
    find: "<title>GSTR-1 Workbench</title>",
    replace: (v) => `<title>GSTR-1 Workbench</title>\n<meta name="wb-version" content="${v}">`,
  },
  {
    name: "privacy line",
    find: '<p class="privacy">🔒 Sab processing isi browser me. Client ka data kisi server par nahi jaata.</p>',
    replace: () =>
      '<p class="privacy">🔒 Processing isi browser me hoti hai. Files aur kaam office app me is client + period ke saath save hote hain.</p>',
  },
  {
    name: "hook helper",
    find: "const $=s=>document.querySelector(s);",
    replace: () =>
      "const $=s=>document.querySelector(s);\n" +
      "// App bridge hooks (public/gstr1-workbench/bridge-N.js); a failing hook never stops the workbench\n" +
      "const hook=(n,...a)=>{ try{ const h=window.WBHook; if(h&&typeof h[n]==='function') h[n](...a); }catch(e){ console.error('WBHook '+n,e); } };",
  },
  {
    name: "file added (multi-file slots)",
    find: "    }catch(err){ item.err=true; item.status='Error: '+(err.message||err); }\n    renderSlot(slot);",
    replace: () =>
      "    }catch(err){ item.err=true; item.status='Error: '+(err.message||err); }\n    renderSlot(slot);\n    hook('fileAdded',slot,item,file);",
  },
  {
    name: "file removed",
    find: "const k=list.findIndex(x=>x.id===+b.dataset.rm); if(k>=0) list.splice(k,1);",
    replace: () => "const k=list.findIndex(x=>x.id===+b.dataset.rm); if(k>=0){ hook('fileRemoved',slot,list[k]); list.splice(k,1); }",
  },
  {
    name: "file added (universal working)",
    find: "if(slot==='uni'){ B.file={name:file.name,buf};",
    replace: () => "if(slot==='uni'){ B.file={name:file.name,buf}; hook('fileAdded',slot,B.file,file);",
  },
  {
    name: "file added (utility template)",
    find: "if(slot==='utilA'||slot==='utilB'){ (slot==='utilA'?A:B).utilTpl=buf;",
    replace: () => "if(slot==='utilA'||slot==='utilB'){ (slot==='utilA'?A:B).utilTpl=buf; hook('fileAdded',slot,{name:file.name},file);",
  },
  {
    name: "register lines kept with the result",
    find: "A.result={o,home,checks,warns,issues};",
    replace: () => "A.result={o,home,checks,warns,issues,lines};",
  },
  {
    name: "processed (registers)",
    find: "    $('#stepResultA').scrollIntoView({behavior:'smooth',block:'start'});\n  }catch(e){ show('#procMsg','bad',e.message||String(e)); }",
    replace: () =>
      "    $('#stepResultA').scrollIntoView({behavior:'smooth',block:'start'});\n    hook('processed','A');\n  }catch(e){ show('#procMsg','bad',e.message||String(e)); }",
  },
  {
    name: "processed (universal working)",
    find: "  renderUtil('B',$('#utilB'),o,home,B.einv,()=>B);\n}",
    replace: () => "  renderUtil('B',$('#utilB'),o,home,B.einv,()=>B);\n  hook('processed','B');\n}",
  },
  {
    name: "functions for the bridge",
    find: "  renderUtil('B',$('#utilB'),o,home,B.einv,()=>B);\n  hook('processed','B');\n}\n})();",
    replace: () =>
      "  renderUtil('B',$('#utilB'),o,home,B.einv,()=>B);\n  hook('processed','B');\n}\n" +
      "window.WB={A,B,GST,handleFiles,handleFile,renderMaps,renderSlot,slotList,validateA,refreshDerived,setEinv,setEinvB,setMode,regItems,runB,tplUni,periodText,fileTag,monthOf,saveFile,show,buildNav};\n" +
      "})();",
  },
  {
    name: "bridge script",
    find: "</script>\n\n</body>\n</html>",
    replace: () => `</script>\n<script src="/gstr1-workbench/${BRIDGE}"></script>\n\n</body>\n</html>`,
  },
];

export function patchWorkbench(html, version) {
  if (!/^v\d+[a-z0-9-]*$/.test(version)) throw new Error(`Version should look like v7, not "${version}"`);
  if (html.includes('name="wb-version"')) throw new Error("This file is already patched");
  let out = html;
  for (const p of PATCHES) {
    const count = out.split(p.find).length - 1;
    if (count !== 1) throw new Error(`Patch "${p.name}": expected the code once, found it ${count} times. Update scripts/gstr1-workbench-patch.mjs for this workbench version.`);
    out = out.replace(p.find, () => p.replace(version));
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [input, version] = process.argv.slice(2);
  if (!input || !version) {
    console.error("Usage: node scripts/gstr1-workbench-patch.mjs <GSTR-1_Workbench.html> <version, e.g. v7>");
    process.exit(1);
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const target = path.join(root, "public", "gstr1-workbench", `${version}.html`);
  const html = await readFile(input, "utf8");
  await writeFile(target, patchWorkbench(html, version));
  console.log(`Wrote ${path.relative(root, target)}. Set CURRENT_WORKBENCH_VERSION in src/lib/gstr1-workbench.ts to "${version}" to make it the one new work opens in.`);
}
