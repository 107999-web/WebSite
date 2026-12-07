// 匯入：判斷格式 → 讀書名／頁數 → 畫封面 → 存進 IndexedDB
import { db } from './db.js';
import { openSource } from './sources/index.js';
import { isImageName, naturalSort } from './sources/comic.js';
import { drawGeneratedCover } from './sources/flow.js';
import { planFolder, packFolder, pageMap, folderZip, bytesOf } from './folder.js';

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
    cv = await source.renderToCanvas(source.coverIndex || 0, W, Math.round(W / source.ratio));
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

/* ---------------- 資料夾書（v0.13）＋ 🔗 直接讀資料夾（v0.14） ---------------- */
export function folderInfo(plan, extra) {
  return { name: plan.title, chapters: plan.chapters.filter(c => !c.loose).length, images: plan.pages, readAt: Date.now(), ...(extra || {}) };
}
export const isLinked = book => !!(book && book.folder && book.folder.linked);
export { makeCover };

/** folders：[{ name, entries }]（folder.js 的 foldersFromInput／readDrop／scanHandle）。回傳 { added, skipped } */
export async function importFolders(folders, onStep = () => {}) {
  const existing = await db.allBooks();
  const added = [], skipped = [];
  for (const f of folders) {
    try {
      const plan = planFolder(f.name, f.entries);
      if (!plan.pages) { skipped.push({ name: f.name, reason: '資料夾裡沒有圖片（JPG、PNG、WebP、GIF…）' }); continue; }
      const blob = await packFolder(plan, (n, all) => onStep(`正在讀「${f.name}」的圖片 ${n}／${all}`));
      const fileName = f.name + '.cbz';
      if (existing.some(b => b.fileName === fileName && b.size === blob.size)) { skipped.push({ name: f.name, reason: '已經在書櫃裡了' }); continue; }
      onStep(`正在做「${f.name}」的封面`);
      const source = await openSource('comic', blob, {}, fileName);
      try {
        const cover = await makeCover(source, f.name, '');
        const book = {
          id: newId(), title: f.name, author: '', format: 'comic', fileName, size: blob.size,
          pageCount: source.pageCount, ratio: source.ratio, folder: folderInfo(plan),
          cover: cover.blob, addedAt: Date.now(), lastOpened: 0, lastPage: 0, progress: 0,
        };
        await db.addBookWithFile(book, blob);
        existing.push(book);
        added.push(book);
      } finally { source.destroy(); }
    } catch (err) {
      console.warn('資料夾加入失敗', err);
      skipped.push({ name: f.name, reason: /QuotaExceeded|空間/.test(String(err)) ? '儲存空間不足' : (err.message || '讀不到資料夾') });
    }
  }
  return { added, skipped };
}

/** 🔗 不複製：只記住資料夾的位置。folders 要有 handle（folder.js 的 scanHandle／readDrop） */
export async function importLinked(folders, onStep = () => {}) {
  const existing = (await db.allBooks()).filter(isLinked);
  const added = [], skipped = [];
  for (const f of folders) {
    try {
      const plan = planFolder(f.name, f.entries);
      if (!plan.pages) { skipped.push({ name: f.name, reason: '資料夾裡沒有圖片（JPG、PNG、WebP、GIF…）' }); continue; }
      let dup = false;
      for (const b of existing) {
        const h = await db.getHandle(b.id);
        if (h && await h.isSameEntry(f.handle).catch(() => false)) { dup = true; break; }
      }
      if (dup) { skipped.push({ name: f.name, reason: '這個資料夾已經在書櫃裡了' }); continue; }
      onStep(`正在做「${f.name}」的封面`);
      const source = await openSource('comic', folderZip(plan), {}, f.name);
      try {
        const cover = await makeCover(source, f.name, '');
        const book = {
          id: newId(), title: f.name, author: '', format: 'comic', fileName: f.name + '.folder', size: 0,
          pageCount: source.pageCount, ratio: source.ratio,
          folder: folderInfo(plan, { linked: true, keys: source.pageKeys, bytes: bytesOf(f.entries) }),
          cover: cover.blob, addedAt: Date.now(), lastOpened: 0, lastPage: 0, progress: 0,
        };
        await db.putLinkedBook(book, f.handle);
        existing.push(book);
        added.push(book);
      } finally { source.destroy(); }
    } catch (err) {
      console.warn('資料夾加入失敗', err);
      skipped.push({ name: f.name, reason: err.message || '讀不到資料夾' });
    }
  }
  return { added, skipped };
}

/** 兩份頁序比一比：{ map, pages, oldPages, addedImages, removedImages, addedChapters, lostNotes, changed } */
export function compareKeys(oldKeys, newKeys, notes) {
  const map = pageMap(oldKeys, newKeys);
  const oldSet = new Set(oldKeys), oldCh = new Set(oldKeys.filter(k => k.startsWith('#ch:')));
  return {
    map, pages: newKeys.length, oldPages: oldKeys.length,
    addedImages: newKeys.filter(k => !k.startsWith('#ch:') && !oldSet.has(k)).length,
    removedImages: oldKeys.filter((k, i) => !k.startsWith('#ch:') && map[i] < 0).length,
    addedChapters: newKeys.filter(k => k.startsWith('#ch:') && !oldCh.has(k)).map(k => k.slice(4)),
    lostNotes: notes.filter(n => (n.kind === 'layer' && n.tag === 'fixed' && map[n.page] < 0) || (n.kind === 'tab' && map[n.page || 0] < 0)).length,
    changed: newKeys.join('\n') !== oldKeys.join('\n'),
  };
}

/** 照 map 把註記、索引標籤、閱讀紀錄搬到新的頁，清掉頁面暫存；回傳新的「讀到哪」 */
export async function applyRemap(book, map, notes) {
  // 註記：先刪掉所有要搬或不見的，再寫新的位置（避免互相蓋掉）
  const del = [], put = [];
  for (const n of notes) {
    if (n.kind === 'layer' && n.tag === 'fixed') {
      const j = map[n.page];
      if (j === n.page) continue;
      del.push(n.id);
      if (j >= 0) put.push({ ...n, id: book.id + '|p' + j, key: 'p' + j, page: j });
    } else if (n.kind === 'tab' && !n.loc) {
      const j = map[n.page || 0];
      if (j === (n.page || 0)) continue;
      if (j < 0) del.push(n.id); else put.push({ ...n, page: j });
    }
  }
  for (const id of del) await db.deleteNote(id);
  for (const n of put) await db.putNote(n);
  // 閱讀紀錄的「讀過哪幾頁」
  for (const L of (await db.allLogs()).filter(l => l.bookId === book.id)) {
    const pages = (L.pages || []).map(p => map[p]).filter(p => p >= 0);
    if (pages.join() !== (L.pages || []).join()) await db.putLog({ ...L, pages });
  }
  await db.clearPageCache(book.id);
  // 讀到哪：那頁不見了就退到前面最近還在的頁
  let i = Math.min(book.lastPage || 0, map.length - 1), lastPage = 0;
  for (; i >= 0; i--) if (map[i] >= 0) { lastPage = map[i]; break; }
  return lastPage;
}

/** 這本資料夾書現在的頁序（複製的：讀書檔；直接讀的：加入／上次打開時記下的） */
async function keysOf(book) {
  if (isLinked(book)) return book.folder.keys || [];
  const src = await openSource('comic', await db.getFile(book.id), {}, book.fileName);
  const keys = src.pageKeys;
  src.destroy();
  return keys;
}

/**
 * 重新讀取資料夾：先讀好、比對（還沒改書櫃），回傳 { summary, commit(), cancel() }。
 * 用「圖片在 A 裡的路徑」對回原本的頁：註記、索引標籤、讀到哪、閱讀紀錄跟著搬；不見的頁上的註記刪掉。
 * mode：'copy'＝複製進書櫃（重新讀取、或 🔗 改成複製）；'link'＝改成直接讀資料夾（folder 要有 handle）
 */
export async function prepareReload(book, folder, onStep = () => {}, mode = 'copy') {
  const plan = planFolder(folder.name, folder.entries);
  if (!plan.pages) throw new Error('這個資料夾裡沒有圖片');
  const oldKeys = await keysOf(book);
  const blob = mode === 'copy' ? await packFolder(plan, (n, all) => onStep(`正在讀「${folder.name}」的圖片 ${n}／${all}`)) : null;
  const src = await openSource('comic', blob || folderZip(plan), {}, book.fileName);
  const newKeys = src.pageKeys;
  const notes = await db.notesOf(book.id);
  const cmp = compareKeys(oldKeys, newKeys, notes);
  const summary = {
    ...cmp, map: undefined, sameName: folder.name === (book.folder ? book.folder.name : book.title), folderName: folder.name,
    bytes: blob ? blob.size : bytesOf(folder.entries),
  };
  summary.changed = cmp.changed || cmp.addedImages || cmp.removedImages || (blob && !isLinked(book) && blob.size !== book.size);

  async function commit() {
    onStep('正在更新書櫃…');
    try {
      const cover = await makeCover(src, book.title, book.author);
      const lastPage = await applyRemap(book, cmp.map, notes);
      const fresh = await db.getBook(book.id);
      const upd = { ...fresh, pageCount: src.pageCount, ratio: src.ratio, cover: cover.blob, lastPage };
      if (fresh.progress != null) upd.progress = fresh.lastOpened ? (lastPage + 1) / src.pageCount : 0;
      if (blob) {
        Object.assign(upd, { size: blob.size, fileName: folder.name + '.cbz', folder: folderInfo(plan) });
        if (!isLinked(book)) upd.fileName = book.fileName;
        await db.putCopiedBook(upd, blob);
      } else {
        Object.assign(upd, { size: 0, fileName: folder.name + '.folder', folder: folderInfo(plan, { linked: true, keys: newKeys, bytes: summary.bytes }) });
        await db.putLinkedBook(upd, folder.handle);
      }
      return upd;
    } finally { src.destroy(); }
  }
  return { summary, commit, cancel: () => src.destroy() };
}
