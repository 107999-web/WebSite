// 漫畫／圖片來源：CBZ、ZIP（一張圖一頁）
// v0.13：
// - 用 zip.js 的 readZip 只讀目錄、要哪張才切哪張（幾 GB 的圖片資料夾也不會整個讀進記憶體）；讀不懂的 ZIP 退回 JSZip
// - 有 ebook-folder.json（資料夾書）：照裡面的章節排頁，每章前面加一張畫出來的「章名頁」，目錄＝章節
// - 一般 CBZ 有兩個以上的資料夾：目錄自動用資料夾名稱（頁序不變，舊書的註記不受影響）
// - v0.14：也可以不是 ZIP，直接給「從資料夾讀圖片」的物件（不複製的資料夾書）
import { readZip } from '../zip.js';

const IMG_RE = /\.(jpe?g|png|webp|gif|bmp|avif)$/i;
const MANIFEST = 'ebook-folder.json';

export function isImageName(name) { return IMG_RE.test(name); }

export function naturalSort(a, b) {
  return a.localeCompare(b, 'zh-Hant', { numeric: true, sensitivity: 'base' });
}

const goodName = n => IMG_RE.test(n) && !/(^|\/)(__MACOSX\/|\.)/.test(n);

/** 回傳 { names, get(name) → Promise<Blob>, manifest } */
async function openZip(blob) {
  try {
    const z = await readZip(blob);
    const names = [...z.keys()].filter(goodName).sort(naturalSort);
    const m = z.get(MANIFEST);
    return { names, get: n => z.get(n).blob(), manifest: m ? JSON.parse(await m.text()) : null };
  } catch (err) {
    console.warn('readZip 讀不懂，改用 JSZip', err);
    const zip = await window.JSZip.loadAsync(blob);
    const names = Object.keys(zip.files).filter(n => !zip.files[n].dir && goodName(n)).sort(naturalSort);
    const m = zip.file(MANIFEST);
    return { names, get: n => zip.file(n).async('blob'), manifest: m ? JSON.parse(await m.async('string')) : null };
  }
}

/** 頁序：[{ name } | { chapter: k }]，目錄：[{ title, page, level }] */
function layout(names, manifest) {
  const pages = [], toc = [];
  if (manifest && Array.isArray(manifest.chapters)) {
    const have = new Set(names);
    let num = 0;
    manifest.chapters.forEach((ch, k) => {
      const files = (ch.files || []).filter(n => have.has(n));
      if (!files.length) return;
      const real = manifest.chapters.filter(c => !c.loose).length > 0;
      if (manifest.chapters.length > 1 || !ch.loose) toc.push({ title: ch.title, page: pages.length, level: 0 });
      if (manifest.titlePages && !ch.loose && real) pages.push({ chapter: k, num: ++num, title: ch.title, count: files.length });
      for (const n of files) pages.push({ name: n });
    });
    return { pages, toc };
  }
  // 一般 CBZ：頁序和以前一樣，只是有好幾個資料夾時拿來當目錄
  const top = n => (n.includes('/') ? n.slice(0, n.indexOf('/')) : '');
  const seen = new Set();
  names.forEach((n, i) => {
    pages.push({ name: n });
    const t = top(n);
    if (t && !seen.has(t)) { seen.add(t); toc.push({ title: t, page: i, level: 0 }); }
  });
  return { pages, toc: seen.size >= 2 ? toc : [] };
}

/** 章名頁：紙色底、章序、章名（太長自動換行）、這章幾頁 */
function drawChapterPage(cv, p) {
  const g = cv.getContext('2d'), W = cv.width, H = cv.height, u = Math.min(W, H) / 100;
  g.fillStyle = '#f8f3e8';
  g.fillRect(0, 0, W, H);
  g.strokeStyle = 'rgba(120, 84, 48, .35)';
  g.lineWidth = Math.max(1, u * 0.4);
  g.strokeRect(u * 5, u * 5, W - u * 10, H - u * 10);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  const serif = '"Noto Serif TC", "Source Han Serif TC", "PMingLiU", "MingLiU", serif';
  g.fillStyle = '#9a6b3c';
  g.font = `${Math.round(u * 6)}px ${serif}`;
  g.fillText(`· ${p.num} ·`, W / 2, H * 0.36);
  // 章名：一行放不下就拆字換行，最多 4 行
  let size = Math.round(u * 11);
  g.font = `bold ${size}px ${serif}`;
  const maxW = W - u * 22;
  const lines = [];
  let cur = '';
  for (const ch of [...p.title]) {
    if (g.measureText(cur + ch).width > maxW && cur) { lines.push(cur); cur = ch; } else cur += ch;
  }
  if (cur) lines.push(cur);
  if (lines.length > 4) { lines.length = 4; lines[3] = lines[3].slice(0, -1) + '…'; }
  g.fillStyle = '#3d2a1a';
  const lh = size * 1.3, y0 = H * 0.5 - (lines.length - 1) * lh / 2;
  lines.forEach((l, i) => g.fillText(l, W / 2, y0 + i * lh));
  const yLine = y0 + (lines.length - 1) * lh + size * 1.1;
  g.strokeStyle = '#b8895a';
  g.beginPath(); g.moveTo(W / 2 - u * 12, yLine); g.lineTo(W / 2 + u * 12, yLine); g.stroke();
  g.fillStyle = '#8a7560';
  g.font = `${Math.round(u * 4.2)}px ${serif}`;
  g.fillText(`${p.count} 頁`, W / 2, yLine + u * 6);
}

/** blob：CBZ／ZIP；或直接給 { names, get, manifest }（🔗 直接讀資料夾的書，folder.js 的 folderZip） */
export async function openComic(blob) {
  const z = blob && Array.isArray(blob.names) && typeof blob.get === 'function' ? blob : await openZip(blob);
  if (!z.names.length) throw new Error('壓縮檔裡沒有圖片');
  const { pages, toc } = layout(z.names, z.manifest);
  if (!pages.length) throw new Error('壓縮檔裡沒有圖片');

  const cache = new Map();   // 圖檔名 → Promise<ImageBitmap>，只留最近幾張
  function bitmap(name) {
    if (cache.has(name)) {
      const p = cache.get(name);
      cache.delete(name); cache.set(name, p);   // 移到最新
      return p;
    }
    const p = z.get(name).then(b => createImageBitmap(b));
    p.catch(() => cache.delete(name));
    cache.set(name, p);
    while (cache.size > 16) cache.delete(cache.keys().next().value);
    return p;
  }

  const coverIndex = Math.max(0, pages.findIndex(p => p.name));
  const first = await bitmap(pages[coverIndex].name);

  return {
    kind: 'comic',
    pageCount: pages.length,
    ratio: first.width / first.height,
    coverIndex,
    folder: !!z.manifest,
    /** 每一頁的身分（重新讀取資料夾時用來對回原本的頁） */
    pageKeys: pages.map(p => (p.name ? p.name : '#ch:' + p.title)),
    async getMeta() { return {}; },
    async getToc() { return toc.map(t => ({ ...t })); },
    async renderToCanvas(i, w, h, isCancelled) {
      const p = pages[i];
      const cv = document.createElement('canvas');
      cv.width = Math.round(w);
      cv.height = Math.round(h);
      if (!p.name) { drawChapterPage(cv, p); return cv; }
      const bmp = await bitmap(p.name);
      if (isCancelled && isCancelled()) return null;
      const g = cv.getContext('2d');
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, cv.width, cv.height);
      const s = Math.min(cv.width / bmp.width, cv.height / bmp.height);
      const dw = bmp.width * s, dh = bmp.height * s;
      g.imageSmoothingQuality = 'high';
      g.drawImage(bmp, (cv.width - dw) / 2, (cv.height - dh) / 2, dw, dh);
      return cv;
    },
    destroy() { cache.clear(); },
  };
}
