// 漫畫／圖片來源：CBZ、ZIP（一張圖一頁）
const IMG_RE = /\.(jpe?g|png|webp|gif|bmp|avif)$/i;

export function isImageName(name) { return IMG_RE.test(name); }

export function naturalSort(a, b) {
  return a.localeCompare(b, 'zh-Hant', { numeric: true, sensitivity: 'base' });
}

export async function openComic(blob) {
  const zip = await window.JSZip.loadAsync(blob);
  const names = Object.keys(zip.files)
    .filter(n => !zip.files[n].dir && IMG_RE.test(n) && !/(^|\/)(__MACOSX\/|\.)/.test(n))
    .sort(naturalSort);
  if (!names.length) throw new Error('壓縮檔裡沒有圖片');

  const cache = new Map();   // 頁 → Promise<ImageBitmap>，只留最近幾張
  function bitmap(i) {
    if (cache.has(i)) {
      const p = cache.get(i);
      cache.delete(i); cache.set(i, p);   // 移到最新
      return p;
    }
    const p = zip.file(names[i]).async('blob').then(b => createImageBitmap(b));
    cache.set(i, p);
    while (cache.size > 16) cache.delete(cache.keys().next().value);
    return p;
  }

  const first = await bitmap(0);

  return {
    kind: 'comic',
    pageCount: names.length,
    ratio: first.width / first.height,
    async getMeta() { return {}; },
    async getToc() { return []; },
    async renderToCanvas(i, w, h, isCancelled) {
      const bmp = await bitmap(i);
      if (isCancelled && isCancelled()) return null;
      const cv = document.createElement('canvas');
      cv.width = Math.round(w);
      cv.height = Math.round(h);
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
