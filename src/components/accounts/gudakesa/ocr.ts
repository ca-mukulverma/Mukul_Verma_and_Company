"use client";

// Reading scanned bank statements, scanned POs and WhatsApp photos (OCR) in the
// browser with Tesseract (the desktop app used RapidOCR). Gives words with
// their boxes in pixels of the page drawn at `scale` – what gk/web.py expects.

interface OcrAsk {
  kind: string; // "pdf" | "image"
  data: string; // base64
  page: number;
  password: string;
  scale: number;
}

function bytesOf(b64: string) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function pageCanvas(data: Uint8Array, page: number, password: string, scale: number) {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
  const doc = await pdfjs.getDocument({ data, password: password || undefined }).promise;
  const pg = await doc.getPage(page + 1);
  const vp = pg.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(vp.width);
  canvas.height = Math.ceil(vp.height);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await pg.render({ canvasContext: ctx, viewport: vp }).promise;
  await doc.destroy();
  return canvas;
}

let worker: Promise<import("tesseract.js").Worker> | null = null;

export async function ocr(p: OcrAsk) {
  try {
    const data = bytesOf(p.data);
    const image: HTMLCanvasElement | Blob = p.kind === "pdf" ? await pageCanvas(data, p.page || 0, p.password, p.scale || 300 / 72) : new Blob([data]);
    const T = await import("tesseract.js");
    worker ??= T.createWorker("eng");
    const w = await worker;
    const r = await w.recognize(image, {}, { blocks: true });
    const words: { text: string; x0: number; y0: number; x1: number; y1: number; conf: number }[] = [];
    for (const block of r.data.blocks ?? [])
      for (const para of block.paragraphs)
        for (const line of para.lines)
          for (const word of line.words) {
            if (!word.text.trim()) continue;
            words.push({ text: word.text, x0: word.bbox.x0, y0: word.bbox.y0, x1: word.bbox.x1, y1: word.bbox.y1, conf: word.confidence / 100 });
          }
    return { ok: true, words };
  } catch (error) {
    return { ok: false, error: String((error as Error)?.message ?? error) };
  }
}
