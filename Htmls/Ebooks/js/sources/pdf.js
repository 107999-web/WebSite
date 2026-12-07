// PDF 來源：pdf.js
// v0.11 大 PDF 加速：
// - 很大的檔（超過 150 MB）不一次讀進記憶體：用 PDFDataRangeTransport 從 Blob 需要哪段讀哪段（打開快、記憶體省）
// - 畫到一半不需要了（翻走了）就取消，先畫老師正要看的頁
import * as pdfjsLib from '../../vendor/pdfjs/pdf.min.mjs';

const BASE = new URL('../../vendor/pdfjs/', import.meta.url).href;
pdfjsLib.GlobalWorkerOptions.workerSrc = BASE + 'pdf.worker.min.mjs';

const RANGE_FROM = 150 * 1048576;   // 這麼大以上才分段讀（分段讀第一次翻頁會慢一點，換到記憶體省很多；一般大小的書整本讀比較快）
const FIRST = 1048576;            // 一開始先讀 1 MB（檔頭；很多 PDF 的目錄在檔尾，pdf.js 會再要）

/** 從 Blob 分段讀：pdf.js 要哪一段就 slice 哪一段（不用把整個檔案讀進記憶體） */
async function rangeOf(blob) {
  const first = new Uint8Array(await blob.slice(0, FIRST).arrayBuffer());
  const t = new pdfjsLib.PDFDataRangeTransport(blob.size, first);
  t.requestDataRange = (begin, end) => {
    blob.slice(begin, end).arrayBuffer()
      .then(buf => t.onDataRange(begin, new Uint8Array(buf)))
      .catch(err => console.warn('PDF 分段讀取失敗', err));
  };
  return t;
}

export async function openPdf(blob) {
  const big = blob.size > RANGE_FROM;
  const src = big
    ? { range: await rangeOf(blob), length: blob.size, rangeChunkSize: 65536, disableAutoFetch: true, disableStream: true }
    : { data: new Uint8Array(await blob.arrayBuffer()) };
  const task = pdfjsLib.getDocument({
    ...src,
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
    ranged: big,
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
      // 翻走了就不要畫完（每 40ms 問一次還要不要）
      const watch = isCancelled ? setInterval(() => { if (isCancelled()) rt.cancel(); }, 40) : 0;
      try {
        await rt.promise;
      } catch (err) {
        if (err && err.name === 'RenderingCancelledException') { cv.width = 0; return null; }
        throw err;
      } finally {
        clearInterval(watch);
        page.cleanup();
      }
      return cv;
    },

    /** 匯出 PDF 用：第 i 頁顯示時的大小（點）、旋轉角度，和「畫面座標 → PDF 座標」 */
    async pageInfo(i) {
      const page = await doc.getPage(i + 1);
      const vp = page.getViewport({ scale: 1 });
      return { vw: vp.width, vh: vp.height, rotate: page.rotate || 0, toPdf: (x, y) => vp.convertToPdfPoint(x, y) };
    },

    /** 搜尋用：第 i 頁的文字（每一段文字和它在頁面上的位置，單位＝scale 1 的畫面點） */
    async getPageText(i) {
      const page = await doc.getPage(i + 1);
      const vp = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      const [a, b, c, d, e, f] = vp.transform;
      const items = [];
      for (const it of tc.items) {
        if (!it.str) { if (it.hasEOL) items.push({ str: '\n' }); continue; }
        const [ta, tb, tcc, td, te, tf] = it.transform;
        // 文字座標 → 畫面座標（含頁面旋轉）
        const m = [a * ta + c * tb, b * ta + d * tb, a * tcc + c * td, b * tcc + d * td, a * te + c * tf + e, b * te + d * tf + f];
        const fh = Math.hypot(m[2], m[3]) || Math.abs(it.height) || 10;
        const vert = !!(tc.styles[it.fontName] && tc.styles[it.fontName].vertical);
        items.push({ str: it.str, x: m[4], y: m[5], fh, len: vert ? it.height : it.width, ang: Math.atan2(m[1], m[0]), vert });
        if (it.hasEOL) items.push({ str: '\n' });
      }
      page.cleanup();
      return { items, vw: vp.width, vh: vp.height };
    },

    destroy() { task.destroy(); },
  };
}
