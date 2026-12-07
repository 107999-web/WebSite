// 🔗 直接讀原本資料夾的書（v0.14）：打開時
// 1. 拿資料夾的位置、問使用者允許讀取（Edge／Chrome 每次重新開書櫃可能會問一次）
// 2. 找不到資料夾（搬走、改名、換了電腦、隨身碟換了代號）→ 請使用者重新選資料夾放在哪裡
// 3. 資料夾裡多了章節、少了圖片 → 用「圖片的路徑」把註記、讀到哪、閱讀紀錄搬到新的頁（不見的頁上有註記會先問）
import { db } from './db.js';
import { planFolder, scanHandle, canRead, canLink, pickDir, folderZip } from './folder.js';
import { compareKeys, applyRemap, folderInfo, makeCover } from './importer.js';
import { openSource } from './sources/index.js';

const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** 讀得到的資料夾：{ handle, plan }；使用者取消回傳 null */
export async function getFolder(book, { dialog, toast }, withFiles = false) {
  const name = book.folder.name || book.title;
  if (!canLink()) { toast(`《${book.title}》是直接讀電腦裡的資料夾，要用 Edge 或 Chrome 才能打開`, true, 7000); return null; }
  let handle = await db.getHandle(book.id), why = handle ? '' : 'none';
  for (;;) {
    if (handle) {
      let ok = await canRead(handle, true);
      if (ok === null) {   // 不是點一下打開的（例如重新整理畫面）：先請使用者點一下，才能問
        ok = await dialog({ title: '讀取資料夾', okText: '允許讀取',
          html: `<p>《${esc(book.title)}》的圖片在電腦的「<b>${esc(handle.name)}</b>」資料夾裡，要先允許書櫃讀取。</p>` })
          && await canRead(handle, true);
      }
      if (!ok) { toast(`沒有允許讀取「${handle.name}」資料夾，打不開《${book.title}》`, true, 6000); return null; }
      try {
        const scan = await scanHandle(handle, withFiles);
        const plan = planFolder(scan.name, scan.entries);
        if (plan.pages) return { handle, plan, entries: scan.entries };
        why = 'empty';
      } catch (err) {
        if (err.name !== 'NotFoundError' && err.name !== 'NotReadableError') throw err;
        why = 'gone';
      }
    }
    const msg = why === 'none' ? `這台電腦還不知道《${esc(book.title)}》的圖片放在哪裡（例如剛從備份還原、或換了一台電腦）。`
      : why === 'empty' ? `「${esc(handle.name)}」資料夾裡已經沒有圖片了。`
        : `找不到原本的「${esc(name)}」資料夾：可能搬走了、改了名字，或隨身碟換了一台電腦。`;
    const ok = await dialog({ title: '找不到《' + book.title + '》的圖片', okText: '選資料夾…',
      html: `<p>${msg}</p><p>請選「<b>${esc(name)}</b>」資料夾現在的位置。註記會用圖片的檔名對回去。</p>` });
    if (!ok) return null;
    const h = await pickDir();
    if (!h) return null;
    handle = h;
    await db.putHandle(book.id, handle);
  }
}

/**
 * 打開直接讀資料夾的書。回傳 { src, book }（book 可能更新過：頁數、讀到哪…）；使用者取消回傳 null。
 * prefs：openSource 的設定（右翻…）
 */
export async function openLinked(book, ui, prefs = {}) {
  const f = await getFolder(book, ui);
  if (!f) return null;
  const src = await openSource('comic', folderZip(f.plan), prefs, book.fileName);
  const oldKeys = book.folder.keys || [];
  const newKeys = src.pageKeys;
  if (oldKeys.join('\n') === newKeys.join('\n')) return { src, book };
  try {
    const notes = await db.notesOf(book.id);
    const c = compareKeys(oldKeys, newKeys, notes);
    const renamed = f.plan.title !== book.folder.name;
    if (c.lostNotes || (renamed && notes.length && c.removedImages)) {
      const ok = await ui.dialog({ title: '《' + book.title + '》的資料夾變了', okText: '照新的資料夾打開',
        html: `${renamed ? `<p class="warn">⚠️ 現在讀的是「${esc(f.plan.title)}」資料夾，原本是「${esc(book.folder.name)}」。</p>` : ''}
          <ul>${c.addedImages ? `<li>多了 <b>${c.addedImages}</b> 張圖片</li>` : ''}${c.removedImages ? `<li>少了 <b>${c.removedImages}</b> 張圖片</li>` : ''}</ul>
          ${c.lostNotes ? `<p class="warn">⚠️ 有 <b>${c.lostNotes}</b> 筆註記或索引標籤所在的圖片已經不在資料夾裡，會一起刪掉。</p>` : ''}
          <p>不想刪：按取消，把圖片放回資料夾再打開；或用書的選單「🔗 換資料夾位置…」選對的資料夾。</p>` });
      if (!ok) { src.destroy(); return null; }
    }
    const lastPage = await applyRemap(book, c.map, notes);
    const fresh = await db.getBook(book.id);
    const upd = {
      ...fresh, pageCount: src.pageCount, ratio: src.ratio, lastPage,
      folder: folderInfo(f.plan, { linked: true, keys: newKeys, bytes: fresh.folder.bytes }),
    };
    if (fresh.progress != null) upd.progress = fresh.lastOpened ? (lastPage + 1) / src.pageCount : 0;
    try { upd.cover = (await makeCover(src, book.title, book.author)).blob; } catch (err) { console.warn('封面沒更新', err); }
    await db.putBook(upd);
    const parts = [];
    if (c.addedChapters.length) parts.push(`新的章節：${c.addedChapters.slice(0, 3).join('、')}${c.addedChapters.length > 3 ? ` 等 ${c.addedChapters.length} 章` : ''}`);
    if (c.addedImages) parts.push(`多了 ${c.addedImages} 張`);
    if (c.removedImages) parts.push(`少了 ${c.removedImages} 張`);
    ui.toast(`🔗 資料夾有變動，已更新《${book.title}》${parts.length ? '：' + parts.join('，') : ''}`, false, 6000);
    return { src, book: upd };
  } catch (err) {
    src.destroy();
    throw err;
  }
}
