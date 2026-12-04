// 匯入：判斷格式 → 讀書名／頁數 → 畫封面 → 存進 IndexedDB
import { db } from './db.js';
import { openSource } from './sources/index.js';
import { isImageName, naturalSort } from './sources/comic.js';
import { drawGeneratedCover } from './sources/flow.js';

const LATER = { mobi: 'MOBI（Kindle）', azw3: 'AZW3（Kindle）', azw: 'AZW（Kindle）', kfx: 'KFX（Kindle）', djvu: 'DjVu', fb2: 'FB2' };

function ext(name) { const m = /\.([^.]+)$/.exec(name); return m ? m[1].toLowerCase() : ''; }
function baseName(name) { return name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim(); }
function newId() {
  return (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
}

function goodTitle(t) {
  if (!t) return false;
  t = t.trim();
  return t.length > 0 && t.length < 90 && !/^(untitled|無標題|microsoft (word|powerpoint))/i.test(t);
}

function loadImg(url) {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
}

/** 回傳 { blob, ratio } */
async function makeCover(source, title, author) {
  const W = 420;
  let cv;
  if (source.kind === 'flow') {
    if (source.coverUrl) {
      try {
        const img = await loadImg(source.coverUrl);
        cv = document.createElement('canvas');
        const r = img.naturalWidth / img.naturalHeight || 0.68;
        cv.width = W; cv.height = Math.round(W / r);
        cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      } catch { cv = null; }
    }
    if (!cv) cv = drawGeneratedCover(title, author, W);
  } else {
    cv = await source.renderToCanvas(0, W, Math.round(W / source.ratio));
  }
  const blob = await new Promise(res => cv.toBlob(b => res(b), 'image/jpeg', 0.86));
  return { blob, ratio: cv.width / cv.height };
}

/** 把多張圖片打包成一本 CBZ */
async function packImages(files) {
  const zip = new window.JSZip();
  const sorted = [...files].sort((a, b) => naturalSort(a.name, b.name));
  sorted.forEach((f, i) => zip.file(String(i + 1).padStart(4, '0') + '_' + f.name, f));
  return zip.generateAsync({ type: 'blob', compression: 'STORE' });
}

/**
 * 匯入檔案。onStep(訊息) 用來顯示進度。
 * 回傳 { added: [book], skipped: [{name, reason}] }
 */
export async function importFiles(fileList, onStep = () => {}) {
  const files = [...fileList];
  const existing = await db.allBooks();
  const added = [], skipped = [];

  // 圖片集合成一本書
  const images = files.filter(f => isImageName(f.name));
  const others = files.filter(f => !isImageName(f.name));
  const jobs = others.map(f => ({ file: f }));
  if (images.length) jobs.push({ images });

  let n = 0;
  for (const job of jobs) {
    n++;
    const label = job.file ? job.file.name : `${job.images.length} 張圖片`;
    onStep(`正在加入「${label}」（${n}/${jobs.length}）`);
    try {
      let format, blob, title, fileName, size;
      if (job.images) {
        format = 'comic';
        blob = await packImages(job.images);
        const first = [...job.images].sort((a, b) => naturalSort(a.name, b.name))[0];
        const folder = (first.webkitRelativePath || '').split('/').slice(-2, -1)[0];
        title = folder || ('圖片集 ' + new Date().toLocaleDateString('zh-TW'));
        fileName = title + '.cbz';
        size = blob.size;
      } else {
        const f = job.file;
        const e = ext(f.name);
        fileName = f.name; size = f.size; blob = f; title = baseName(f.name);
        if (e === 'pdf') format = 'pdf';
        else if (e === 'cbz' || e === 'zip') format = 'comic';
        else if (e === 'epub') format = 'epub';
        else if (e === 'txt') format = 'txt';
        else if (LATER[e]) { skipped.push({ name: f.name, reason: `${LATER[e]} 格式目前不支援（可先用 Calibre 轉成 EPUB）` }); continue; }
        else { skipped.push({ name: f.name, reason: '不認得的格式' }); continue; }
      }

      if (existing.some(b => b.fileName === fileName && b.size === size)) {
        skipped.push({ name: fileName, reason: '已經在書櫃裡了' });
        continue;
      }

      const source = await openSource(format, blob, {}, fileName);
      try {
        const meta = await source.getMeta();
        if ((format === 'pdf' || format === 'epub') && goodTitle(meta.title)) title = meta.title.trim();
        const author = (meta.author || '').trim();
        const cover = await makeCover(source, title, author);
        const book = {
          id: newId(), title, author, format, fileName, size,
          pageCount: source.pageCount || 0, ratio: source.kind === 'flow' ? cover.ratio : source.ratio,
          cover: cover.blob, addedAt: Date.now(), lastOpened: 0, lastPage: 0, progress: 0,
        };
        if (source.encoding) book.detectedEncoding = source.encoding;   // 只是記錄；book.encoding 才是使用者指定的
        await db.addBookWithFile(book, blob);
        existing.push(book);
        added.push(book);
      } finally {
        source.destroy();
      }
    } catch (err) {
      console.warn('匯入失敗', err);   // 已經用提示訊息告訴使用者
      const msg = /password/i.test(err && err.name + err.message) ? '有密碼保護，無法開啟'
        : (/QuotaExceeded|空間/.test(String(err)) ? '儲存空間不足' : (err.message || '檔案損壞或無法讀取'));
      skipped.push({ name: job.file ? job.file.name : '圖片集', reason: msg });
    }
  }
  return { added, skipped };
}
