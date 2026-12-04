// PDF 來源：pdf.js
import * as pdfjsLib from '../../vendor/pdfjs/pdf.min.mjs';

const BASE = new URL('../../vendor/pdfjs/', import.meta.url).href;
pdfjsLib.GlobalWorkerOptions.workerSrc = BASE + 'pdf.worker.min.mjs';

export async function openPdf(blob) {
  const data = new Uint8Array(await blob.arrayBuffer());
  const task = pdfjsLib.getDocument({
    data,
    cMapUrl: BASE + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: BASE + 'standard_fonts/',
    wasmUrl: BASE + 'wasm/',
  });
  const doc = await task.promise;
  const p1 = await doc.getPage(1);
  const vp1 = p1.getViewport({ scale: 1 });

  return {
    kind: 'pdf',
    pageCount: doc.numPages,
    ratio: vp1.width / vp1.height,

    async getMeta() {
      try {
        const m = await doc.getMetadata();
        return { title: (m.info && m.info.Title) || '', author: (m.info && m.info.Author) || '' };
      } catch { return {}; }
    },

    /** 書籤（大綱）→ [{title, page, level}] */
    async getToc() {
      try {
        const outline = await doc.getOutline();
        if (!outline) return [];
        const out = [];
        const walk = async (items, level) => {
          for (const it of items) {
            let page = -1;
            try {
              let dest = it.dest;
              if (typeof dest === 'string') dest = await doc.getDestination(dest);
              if (Array.isArray(dest) && dest[0]) {
                page = typeof dest[0] === 'number' ? dest[0] : await doc.getPageIndex(dest[0]);
              }
            } catch {}
            if (page >= 0) out.push({ title: (it.title || '').trim(), page, level });
            if (it.items && it.items.length && level < 3) await walk(it.items, level + 1);
          }
        };
        await walk(outline, 0);
        return out;
      } catch { return []; }
    },

    /** 把第 i 頁（0 起算）畫成 w×h 的點陣圖（置中、等比例） */
    async renderToCanvas(i, w, h, isCancelled) {
      const page = await doc.getPage(i + 1);
      if (isCancelled && isCancelled()) return null;
      const v1 = page.getViewport({ scale: 1 });
      const scale = Math.min(w / v1.width, h / v1.height);
      const vp = page.getViewport({ scale });
      const cv = document.createElement('canvas');
      cv.width = Math.round(w);
      cv.height = Math.round(h);
      const g = cv.getContext('2d');
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, cv.width, cv.height);
      const ox = (cv.width - vp.width) / 2;
      const oy = (cv.height - vp.height) / 2;
      const rt = page.render({ canvas: null, canvasContext: g, viewport: vp, transform: [1, 0, 0, 1, ox, oy] });
      await rt.promise;
      page.cleanup();
      return cv;
    },

    /** 匯出 PDF 用：第 i 頁顯示時的大小（點）、旋轉角度，和「畫面座標 → PDF 座標」 */
    async pageInfo(i) {
      const page = await doc.getPage(i + 1);
      const vp = page.getViewport({ scale: 1 });
      return { vw: vp.width, vh: vp.height, rotate: page.rotate || 0, toPdf: (x, y) => vp.convertToPdfPoint(x, y) };
    },

    destroy() { task.destroy(); },
  };
}
