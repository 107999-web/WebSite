// 電子書櫃閱覽室：主程式（書櫃 ↔ 閱讀器）
import { db } from './db.js';
import { importFiles, importFolders, importLinked, prepareReload } from './importer.js';
import { estimate, fmtSize, checkRoom, openStoragePanel, WARN, FULL } from './storage.js';
import { openStatsPanel } from './stats.js';
import { renderShelf, forgetCover } from './shelf.js';
import { Reader } from './reader.js';
import { soundSettings, playFlip } from './sound.js';
import { applyTheme, currentTheme, openThemePicker } from './themes.js';
import { Music, isAudioName } from './music.js';
import { Backup } from './backup.js';
import { openExportMenu } from './export.js';
import { norm, markText } from './annotate.js';
import { foldersFromInput, readDrop, canLink, pickDir, scanHandle, bytesOf } from './folder.js';
import { getFolder } from './linked.js';

export const VERSION = '0.14.0';
const $ = id => document.getElementById(id);

/* ---------- 提示訊息 ---------- */
function toast(msg, isErr = false, ms = 3500) {
  const t = document.createElement('div');
  t.className = 'toast' + (isErr ? ' err' : '');
  t.textContent = msg;
  $('toasts').appendChild(t);
  if (ms) setTimeout(() => t.remove(), ms);
  return t;
}
function busyToast(msg) {
  const t = toast('', false, 0);
  t.innerHTML = '<div class="spinner"></div><span></span>';
  t.querySelector('span').textContent = msg;
  return { set: m => { t.querySelector('span').textContent = m; }, done: () => t.remove() };
}

/* ---------- 對話框（不用瀏覽器原生 confirm） ---------- */
function dialog({ title, html = '', okText = '確定', danger = false, init }) {
  const dlg = $('dlg');
  $('dlgTitle').textContent = title;
  $('dlgBody').innerHTML = html;
  const ok = $('dlgOk');
  ok.textContent = okText;
  ok.className = 'btn ' + (danger ? 'danger' : 'brass');
  if (init) init($('dlgBody'));
  dlg.returnValue = '';
  dlg.showModal();
  const first = $('dlgBody').querySelector('input');
  if (first) { first.focus(); first.select(); }
  return new Promise(res => dlg.addEventListener('close', () => res(dlg.returnValue === 'ok'), { once: true }));
}

/* ---------- 書櫃 ---------- */
let books = [];

async function refreshShelf() {
  books = await db.allBooks();
  drawShelf();
  updateStorageInfo();
}

function drawShelf() {
  const q = $('searchBox').value.trim().toLowerCase();
  const sort = $('sortSel').value;
  drawTagBar();
  let list = books.filter(b => !q || (b.title + ' ' + (b.author || '') + ' ' + b.fileName + ' ' + (b.tags || []).join(' ')).toLowerCase().includes(q));
  if (tagFilter === '__none') list = list.filter(b => !(b.tags && b.tags.length));
  else if (tagFilter) list = list.filter(b => (b.tags || []).includes(tagFilter));
  list.sort((a, b) => {
    if (sort === 'title') return a.title.localeCompare(b.title, 'zh-Hant', { numeric: true });
    if (sort === 'added') return b.addedAt - a.addedAt;
    return (b.lastOpened || b.addedAt) - (a.lastOpened || a.addedAt);
  });
  const read = books.filter(b => b.lastOpened).length, fin = books.filter(b => b.finishedAt).length;
  $('shelfStat').classList.add('has-stats');
  $('shelfStat').title = '📊 閱讀紀錄';
  $('shelfStat').textContent = books.length ? `共 ${books.length} 本書・讀過 ${read} 本${fin ? `・讀完 ${fin} 本` : ''}` : '我的書房';
  drawNoteHits(q);
  renderShelf($('shelf'), list, {
    filtered: !!q || !!tagFilter,
    onOpen: b => openBook(b.id),
    onMenu: showBookMenu,
    onEmptyClick: e => showAddMenu({ x: e.clientX, y: e.clientY }),
  });
}

/* ---------- 書櫃搜尋：所有書的註記也找 ---------- */
let noteTok = 0;
/** 一筆註記裡可以搜尋的字 → [{ text, sub, item? }] */
function noteTexts(n) {
  if (n.kind === 'tab') return [{ icon: '🔖', text: n.label || '', sub: '索引標籤' }];
  if (n.kind === 'hl') return [{ icon: '🖍', text: n.text || '', sub: n.note || '劃重點' }];
  if (n.kind === 'layer') return (n.items || []).filter(i => (i.t === 'note' || i.t === 'text') && i.text)
    .map(i => ({ icon: i.t === 'note' ? '📝' : '🔤', text: i.text, sub: i.t === 'note' ? '便利貼' : '文字框', item: i.id }));
  return [];
}
async function drawNoteHits(raw) {
  const box = $('noteHits'), tok = ++noteTok;
  const q = norm(raw || '');
  if (!q) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  const notes = await db.allNotes().catch(() => []);
  if (tok !== noteTok) return;
  const byId = new Map(books.map(b => [b.id, b]));
  const hits = [];
  for (const n of notes) {
    const b = byId.get(n.bookId);
    if (!b) continue;
    for (const t of noteTexts(n)) if (norm(t.text + ' ' + t.sub).includes(q)) hits.push({ b, n, t });
  }
  if (!hits.length) { box.classList.add('hidden'); box.innerHTML = ''; return; }
  hits.sort((x, y) => (y.b.lastOpened || 0) - (x.b.lastOpened || 0) || (x.n.page || 0) - (y.n.page || 0));
  const show = hits.slice(0, 30);
  box.innerHTML = `<h4>📋 註記裡找到 ${hits.length} 筆<small>點一下打開書、翻到那一頁</small></h4><div class="nh-list">` +
    show.map((h, k) => `<button class="nh" data-k="${k}"><i>${h.t.icon}</i><span><b>${escHtml(h.b.title)}</b>${markText(h.t.text.slice(0, 80), q)}</span><small>${escHtml(h.t.sub)}${h.n.kind !== 'hl' && h.n.page != null && h.b.format !== 'epub' && h.b.format !== 'txt' ? '・第 ' + (h.n.page + 1) + ' 頁' : ''}</small></button>`).join('') +
    '</div>' + (hits.length > show.length ? `<p class="hint">只列出前 ${show.length} 筆，請打更多字。</p>` : '');
  box.classList.remove('hidden');
  box.onclick = e => {
    const el = e.target.closest('.nh');
    if (!el) return;
    const h = show[+el.dataset.k];
    reader.pendingJump = { bookId: h.b.id, note: h.n, item: h.t.item };
    openBook(h.b.id);
  };
}

/* ---------- 分類標籤 ---------- */
let tagFilter = localStorage.getItem('err.tagFilter') || '';
function allTags() {
  const m = new Map();
  for (const b of books) for (const t of b.tags || []) m.set(t, (m.get(t) || 0) + 1);
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh-Hant'));
}
function drawTagBar() {
  const bar = $('tagBar');
  const tags = allTags();
  if (tagFilter && tagFilter !== '__none' && !tags.some(([t]) => t === tagFilter)) tagFilter = '';
  if (!tags.length) { bar.innerHTML = ''; return; }
  const none = books.filter(b => !(b.tags && b.tags.length)).length;
  const chip = (v, label, n) => `<button class="tag-chip${tagFilter === v ? ' on' : ''}" data-tag="${escHtml(v)}">${escHtml(label)}<small>${n}</small></button>`;
  bar.innerHTML = chip('', '全部', books.length) + tags.map(([t, n]) => chip(t, '🏷 ' + t, n)).join('') + (none ? chip('__none', '未分類', none) : '');
}
$('tagBar').addEventListener('click', e => {
  const b = e.target.closest('.tag-chip');
  if (!b) return;
  tagFilter = b.dataset.tag;
  localStorage.setItem('err.tagFilter', tagFilter);
  drawShelf();
});
function escHtml(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

async function editTags(book) {
  const chosen = new Set(book.tags || []);
  const names = new Set([...allTags().map(([t]) => t), ...chosen]);
  const ok = await dialog({
    title: '分類標籤',
    html: `<div class="tag-dlg"><p class="hint">「<b></b>」屬於哪些分類？（可以選很多個）</p>
      <div class="tag-pick"></div>
      <div class="tag-new"><input type="text" id="tagNew" maxlength="16" placeholder="新標籤，例如：教材、小說、繪本"><button type="button" class="btn" id="tagAdd">加入</button></div></div>`,
    init: body => {
      body.querySelector('b').textContent = book.title;
      const pick = body.querySelector('.tag-pick');
      const draw = () => {
        pick.innerHTML = [...names].map(t => `<button type="button" class="tag-chip${chosen.has(t) ? ' on' : ''}" data-t="${escHtml(t)}">🏷 ${escHtml(t)}</button>`).join('');
      };
      draw();
      pick.onclick = e => {
        const b = e.target.closest('[data-t]');
        if (!b) return;
        const t = b.dataset.t;
        chosen.has(t) ? chosen.delete(t) : chosen.add(t);
        draw();
      };
      const add = () => {
        const inp = body.querySelector('#tagNew');
        const t = inp.value.trim().replace(/\s+/g, ' ');
        if (t) { names.add(t); chosen.add(t); inp.value = ''; draw(); }
        inp.focus();
      };
      body.querySelector('#tagAdd').onclick = add;
      body.querySelector('#tagNew').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); add(); } };
    },
  });
  if (!ok) return;
  const left = $('tagNew') && $('tagNew').value.trim();
  if (left) chosen.add(left);
  await db.updateBook(book.id, { tags: [...chosen] });
  refreshShelf();
}

async function updateStorageInfo() {
  const e = await estimate(books.reduce((a, b) => a + (b.size || 0), 0)).catch(() => null);
  const last = backup.lastBackup;
  const days = last ? Math.floor((Date.now() - last) / 86400000) : -1;
  const bk = !books.length ? '' : last ? `　上次備份：${days < 1 ? '今天' : days + ' 天前'}` : '　還沒備份過';
  const f = $('storageInfo');
  if (e && e.quota) {
    const lvl = e.ratio >= FULL ? 'full' : e.ratio >= WARN ? 'warn' : 'ok';
    f.innerHTML = `<span>v${VERSION}</span><button type="button" id="storageBtn" class="st-foot ${lvl}" title="📦 儲存空間：哪些書最佔空間、清暫存">📦 書櫃 ${fmtSize(e.usage)}／約 ${fmtSize(e.quota)}`
      + `<i class="st-mini"><b style="width:${Math.max(1, Math.min(100, e.ratio * 100)).toFixed(1)}%"></b></i>${lvl === 'full' ? ' ⚠️ 幾乎滿了' : lvl === 'warn' ? ' ⚠️ 快滿了' : ''}</button><span>${bk}</span>`;
    $('storageBtn').onclick = () => openStoragePanel({ dialog, toast, onChange: id => { forgetCover(id); refreshShelf(); } }).then(refreshShelf);
    // 快滿了：一天提醒一次
    const today = new Date().toDateString();
    if (lvl !== 'ok' && localStorage.getItem('err.stWarned') !== today) {
      localStorage.setItem('err.stWarned', today);
      toast(`⚠️ 書櫃空間${lvl === 'full' ? '幾乎滿了' : '快滿了'}（用了 ${Math.round(e.ratio * 100)}%）：點下方「📦 書櫃」看哪些書最佔空間`, true, 8000);
    }
  } else f.textContent = `v${VERSION}${bk}`;
  $('backupBtn').classList.toggle('remind', books.length > 0 && (days < 0 || days > 30));
}

function closeMenu() { document.querySelectorAll('.menu').forEach(m => m.remove()); }

function showBookMenu(book, anchor) {
  closeMenu();
  const m = document.createElement('div');
  m.className = 'menu';
  m.innerHTML = `
    <button data-a="open">📖 開始閱讀</button>
    <button data-a="rename">✏️ 修改書名／作者</button>
    <button data-a="tags">🏷 分類標籤…</button>
    <button data-a="finish">${book.finishedAt ? '↺ 取消「讀完了」' : '✅ 標成讀完了'}</button>
    <button data-a="restart">↺ 從第一頁開始</button>${book.format === 'pdf' || book.format === 'comic' ? '<button data-a="prep">⚡ 先準備好每一頁（翻頁更快）</button>' : ''}${!book.folder ? '' : book.folder.linked
      ? '<button data-a="relink">🔗 換資料夾位置…</button><button data-a="tocopy">📦 改成複製進書櫃</button>'
      : '<button data-a="reload">📂 重新讀取資料夾…</button>' + (canLink() ? `<button data-a="tolink">🔗 改成直接讀原本的資料夾（省 ${fmtSize(book.size || 0)}）</button>` : '')}
    <button data-a="delete" class="danger">🗑 從書櫃移除</button>`;
  document.body.appendChild(m);
  const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: anchor.x, bottom: anchor.y };
  m.style.left = Math.min(r.left, innerWidth - m.offsetWidth - 8) + 'px';
  m.style.top = Math.min(r.bottom + 4, innerHeight - m.offsetHeight - 8) + 'px';
  m.addEventListener('click', async e => {
    const a = e.target.closest('button')?.dataset.a;
    if (!a) return;
    closeMenu();
    if (a === 'open') openBook(book.id);
    if (a === 'rename') {
      const ok = await dialog({
        title: '修改書名／作者',
        html: `<label>書名</label><input type="text" id="fTitle"><label>作者</label><input type="text" id="fAuthor">`,
        init: body => { body.querySelector('#fTitle').value = book.title; body.querySelector('#fAuthor').value = book.author || ''; },
      });
      if (ok) {
        const title = $('fTitle').value.trim() || book.title;
        await db.updateBook(book.id, { title, author: $('fAuthor').value.trim() });
        refreshShelf();
      }
    }
    if (a === 'tags') editTags(book);
    if (a === 'finish') { await db.updateBook(book.id, { finishedAt: book.finishedAt ? null : Date.now() }); toast(book.finishedAt ? '已取消「讀完了」' : `🎉 讀完《${book.title}》了！`); refreshShelf(); }
    if (a === 'prep') { reader.pendingPrep = book.id; openBook(book.id); }
    if (a === 'reload') pickFolder({ reload: book });
    if (a === 'tolink') pickFolder({ tolink: book });
    if (a === 'relink') {
      const h = await pickDir();
      if (!h) return;
      await db.putHandle(book.id, h);
      toast(`🔗 已記住《${book.title}》的新位置：「${h.name}」資料夾（打開時會比對圖片，註記跟著圖片走）`, false, 6000);
    }
    if (a === 'tocopy') {
      const f = await getFolder(book, { dialog, toast }, true);
      if (f) reloadFolder(book, { name: f.plan.title, entries: f.entries, handle: f.handle }, 'tocopy');
    }
    if (a === 'restart') { await db.updateBook(book.id, { lastPage: 0 }); refreshShelf(); }
    if (a === 'delete') {
      const ok = await dialog({
        title: '從書櫃移除？',
        html: `<p>「<b></b>」會從書櫃移除（電腦裡原本的檔案不受影響）。</p>`,
        okText: '移除', danger: true,
        init: body => { body.querySelector('b').textContent = book.title; },
      });
      if (ok) { await db.deleteBook(book.id); forgetCover(book.id); refreshShelf(); toast('已移除'); }
    }
  });
}
document.addEventListener('mousedown', e => { if (!e.target.closest('.menu')) closeMenu(); });

/* ---------- 匯入 ---------- */
/** 加入資料夾：📦 複製進書櫃，還是 🔗 直接讀原本的資料夾？取消回傳 null */
async function askFolderMode(folders) {
  const all = folders.flatMap(f => f.entries);
  const bytes = bytesOf(all);
  const one = folders.length === 1 ? folders[0] : null;
  const ok = await dialog({
    title: one ? `加入《${one.name}》` : `加入 ${folders.length} 個資料夾`,
    okText: '加入',
    html: `<div class="bk-dlg"><p class="hint">共 ${all.filter(e => /\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(e.path)).length} 張圖片、${fmtSize(bytes || 1)}。要怎麼放進書櫃？</p>
      <label class="bk-opt"><input type="radio" name="fdMode" value="copy" checked>
        <span><b>📦 複製進書櫃（建議）</b><small>多佔 ${fmtSize(bytes || 1)} 空間。原本的資料夾搬走、刪掉，或把書櫃帶到別台電腦，都照常能看；完整備份包含圖片。</small></span></label>
      <label class="bk-opt"><input type="radio" name="fdMode" value="link">
        <span><b>🔗 直接讀原本的資料夾（不佔空間）</b><small>每次打開直接讀資料夾裡的圖片，資料夾補了新章節會自動出現。資料夾不能搬走或改名；換電腦、隨身碟換到別台要重新選位置；完整備份不含圖片。</small></span></label></div>`,
  });
  if (!ok) return null;
  return (document.querySelector('[name=fdMode]:checked') || {}).value || 'copy';
}

async function doImport(files, folders = []) {
  files = files || [];
  if (!files.length && !folders.length) return;
  let linkFolders = [];
  if (folders.some(f => f.handle)) {
    const mode = await askFolderMode(folders);
    if (!mode) return;
    if (mode === 'link') { linkFolders = folders.filter(f => f.handle); folders = folders.filter(f => !f.handle); }
  }
  const bytes = files.reduce((a, f) => a + (f.size || 0), 0) + folders.reduce((a, d) => a + d.entries.reduce((b, e) => b + (e.file.size || 0), 0), 0);
  if (!await checkRoom(bytes, dialog)) return;
  const busy = busyToast('準備加入…');
  try {
    const songs = files.filter(f => isAudioName(f.name));
    const bookFiles = files.filter(f => !isAudioName(f.name));
    if (songs.length) {
      const r = await music.importFiles(songs, m => busy.set(m));
      if (r.added.length) toast(`已加入 ${r.added.length} 首音樂 🎵` + (music.panelOpen ? '' : '（按 🎵 打開音樂庫）'));
      for (const s of r.skipped) toast(`「${s.name}」沒有加入：${s.reason}`, true, 6000);
    }
    const added = [], skipped = [];
    if (folders.length) { const r = await importFolders(folders, m => busy.set(m)); added.push(...r.added); skipped.push(...r.skipped); }
    if (linkFolders.length) { const r = await importLinked(linkFolders, m => busy.set(m)); added.push(...r.added); skipped.push(...r.skipped); }
    if (bookFiles.length) { const r = await importFiles(bookFiles, m => busy.set(m)); added.push(...r.added); skipped.push(...r.skipped); }
    const fb = added.filter(b => b.folder);
    if (fb.length === 1 && added.length === 1) toast(`已加入《${fb[0].title}》：${fb[0].folder.chapters ? fb[0].folder.chapters + ' 章、' : ''}${fb[0].folder.images} 張圖片 ${fb[0].folder.linked ? '🔗（直接讀原本的資料夾）' : '📁'}`);
    else if (added.length) toast(`已加入 ${added.length} 本書 📚`);
    for (const s of skipped) toast(`「${s.name}」沒有加入：${s.reason}`, true, 6000);
  } catch (err) {
    console.error(err);
    toast('加入失敗：' + err.message, true);
  } finally {
    busy.done();
    refreshShelf();
  }
}

/** ＋ 加入書籍：選檔案，或選一個資料夾（子資料夾＝章節） */
function showAddMenu(anchor) {
  closeMenu();
  const m = document.createElement('div');
  m.className = 'menu add-menu';
  m.innerHTML = `<button data-a="file">📄 選檔案<small>PDF、EPUB、TXT、漫畫 CBZ／ZIP、圖片、音樂</small></button>
    <button data-a="folder">📁 選資料夾<small>裡面每個子資料夾＝一章，圖片一張一頁${canLink() ? '；可以複製進書櫃，或直接讀原本的資料夾' : ''}</small></button>
    <div class="menu-note">也可以把檔案或資料夾直接拖進視窗</div>`;
  document.body.appendChild(m);
  const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, bottom: anchor.y };
  m.style.left = Math.max(8, Math.min(r.right - m.offsetWidth, innerWidth - m.offsetWidth - 8)) + 'px';
  m.style.top = Math.min(r.bottom + 4, innerHeight - m.offsetHeight - 8) + 'px';
  m.onclick = ev => {
    const a = ev.target.closest('button')?.dataset.a;
    if (!a) return;
    closeMenu();
    if (a === 'file') $('fileInput').click();
    if (a === 'folder') pickFolder();
  };
}
let folderPurpose = null;
/** 選資料夾：Edge／Chrome 用資料夾視窗（拿得到位置，可以選「直接讀」）；其他瀏覽器用 <input webkitdirectory> */
async function pickFolder(purpose = null) {
  if (!canLink()) {
    if (purpose && purpose.tolink) { toast('這個瀏覽器不能直接讀資料夾，請用 Edge 或 Chrome', true); return; }
    folderPurpose = purpose; $('folderInput').click(); return;
  }
  let h;
  try { h = await pickDir(); } catch (err) { toast('不能選這個資料夾：' + (err.message || err), true, 6000); return; }
  if (!h) return;
  const busy = busyToast(`正在讀「${h.name}」資料夾…`);
  let folder;
  try { folder = await scanHandle(h, true); } catch (err) { toast('讀不到資料夾：' + (err.message || err), true); return; } finally { busy.done(); }
  if (purpose && purpose.reload) reloadFolder(purpose.reload, folder);
  else if (purpose && purpose.tolink) reloadFolder(purpose.tolink, folder, 'tolink');
  else doImport([], [folder]);
}
$('folderInput').onchange = e => {
  const list = [...e.target.files], purpose = folderPurpose;
  e.target.value = '';
  folderPurpose = null;
  if (!list.length) return;
  const folders = foldersFromInput(list);
  if (purpose && purpose.reload) reloadFolder(purpose.reload, folders[0]);
  else doImport([], folders);
};

/**
 * 重新讀取資料夾：新的章節補進來，註記、讀到哪、閱讀紀錄都保留。
 * kind：'reload'＝更新複製的書；'tocopy'＝🔗 改成複製進書櫃；'tolink'＝📦 改成直接讀原本的資料夾
 */
async function reloadFolder(book, folder, kind = 'reload') {
  const bytes = bytesOf(folder.entries);
  if (kind !== 'tolink' && !await checkRoom(Math.max(0, bytes - (kind === 'reload' ? book.size || 0 : 0)), dialog)) return;
  const busy = busyToast('正在讀資料夾…');
  let prep;
  try {
    prep = await prepareReload(book, folder, m => busy.set(m), kind === 'tolink' ? 'link' : 'copy');
  } catch (err) {
    busy.done();
    toast('讀不到資料夾：' + (err.message || err), true);
    return;
  }
  busy.done();
  const s = prep.summary;
  if (!s.changed && kind === 'reload') { prep.cancel(); toast(`「${s.folderName}」沒有變化，不用更新`); return; }
  const esc = t => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const lines = [];
  if (s.addedChapters.length) lines.push(`新的章節：<b>${s.addedChapters.slice(0, 8).map(esc).join('、')}</b>${s.addedChapters.length > 8 ? ` 等 ${s.addedChapters.length} 章` : ''}`);
  if (s.addedImages) lines.push(`多了 <b>${s.addedImages}</b> 張圖片`);
  if (s.removedImages) lines.push(`少了 <b>${s.removedImages}</b> 張圖片`);
  if (s.changed && !s.addedImages && !s.removedImages) lines.push('圖片的內容或順序有變');
  if (s.changed) lines.push(`更新後共 ${s.pages} 頁（原本 ${s.oldPages} 頁）`);
  const intro = kind === 'tocopy' ? `<p>會把「${esc(s.folderName)}」的圖片複製一份存進書櫃（多佔 <b>${fmtSize(s.bytes || 1)}</b>）。之後原本的資料夾搬走、刪掉，或帶到別台電腦都能看。</p>`
    : kind === 'tolink' ? `<p>書櫃會省下 <b>${fmtSize(book.size || 1)}</b>，之後直接讀「${esc(s.folderName)}」資料夾裡的圖片。</p>
      <p class="warn">⚠️ 這個資料夾以後不能搬走或改名；換電腦要重新選位置；完整備份不含這本書的圖片。</p>` : '';
  const ok = await dialog({
    title: kind === 'tocopy' ? `把《${book.title}》複製進書櫃？` : kind === 'tolink' ? `《${book.title}》改成直接讀資料夾？` : '更新《' + book.title + '》？',
    html: `${s.sameName ? '' : `<p class="warn">⚠️ 選的資料夾是「${esc(s.folderName)}」，和原本的「${esc(book.folder ? book.folder.name : book.title)}」名稱不同，確定是同一本嗎？</p>`}
      ${intro}${lines.length ? `<ul>${lines.map(l => `<li>${l}</li>`).join('')}</ul>` : ''}
      <p>註記、索引標籤、讀到哪、閱讀紀錄都會跟著原本的圖片保留。</p>
      ${s.lostNotes ? `<p class="warn">⚠️ 有 <b>${s.lostNotes}</b> 筆註記或索引標籤所在的圖片已經不在資料夾裡，會一起刪掉。</p>` : ''}`,
    okText: kind === 'tocopy' ? '複製進書櫃' : kind === 'tolink' ? '改成直接讀' : '更新',
  });
  if (!ok) { prep.cancel(); return; }
  const busy2 = busyToast('正在更新書櫃…');
  try {
    const b = await prep.commit();
    forgetCover(book.id);
    const ch = b.folder.chapters ? b.folder.chapters + ' 章、' : '';
    toast(kind === 'tocopy' ? `📦 《${b.title}》已複製進書櫃：共 ${ch}${b.pageCount} 頁`
      : kind === 'tolink' ? `🔗 《${b.title}》改成直接讀「${s.folderName}」資料夾，書櫃省下 ${fmtSize(book.size || 1)}`
        : `已更新《${b.title}》：共 ${ch}${b.pageCount} 頁 📁`, false, 5000);
  } catch (err) {
    console.error(err);
    toast('更新失敗：' + (err.message || err), true);
  } finally {
    busy2.done();
    refreshShelf();
  }
}

$('importBtn').onclick = e => showAddMenu(e.currentTarget);
$('statsBtn').onclick = $('shelfStat').onclick = () => openStatsPanel({ dialog, onChange: refreshShelf });
$('fileInput').onchange = e => { doImport([...e.target.files]); e.target.value = ''; };
$('searchBox').oninput = drawShelf;
$('sortSel').onchange = () => { localStorage.setItem('err.sort', $('sortSel').value); drawShelf(); };
$('sortSel').value = localStorage.getItem('err.sort') || 'recent';

let dragDepth = 0;
const hasFiles = e => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
window.addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $('dropOverlay').classList.remove('hidden'); });
window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('dragleave', e => { if (!hasFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; $('dropOverlay').classList.add('hidden'); } });
window.addEventListener('drop', e => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $('dropOverlay').classList.add('hidden');
  readDrop(e.dataTransfer).then(r => doImport(r.files, r.folders)).catch(err => { console.error(err); toast('讀不到拖進來的東西：' + err.message, true); });
});

/* ---------- 備份／還原 ---------- */
const backup = new Backup({
  toast, dialog, busy: busyToast, version: VERSION,
  afterRestore: async settings => {
    if (settings) { location.hash = ''; location.reload(); return; }
    refreshShelf();
    music.tracks.clear(); music.lists.clear();
    await music.init();
  },
});
$('backupBtn').onclick = e => {
  closeMenu();
  const m = document.createElement('div');
  m.className = 'menu';
  const last = backup.lastBackup;
  m.innerHTML = `<button data-a="backup">💾 備份書櫃…</button><button data-a="restore">♻️ 還原備份…</button>
    <div class="menu-note">${last ? '上次備份：' + new Date(last).toLocaleString('zh-TW') : '還沒備份過。書和註記存在這個瀏覽器裡，清除瀏覽資料會不見，建議定期備份。'}</div>`;
  document.body.appendChild(m);
  const r = e.currentTarget.getBoundingClientRect();
  m.style.left = Math.min(r.left, innerWidth - m.offsetWidth - 8) + 'px';
  m.style.top = r.bottom + 4 + 'px';
  m.onclick = ev => {
    const a = ev.target.closest('button')?.dataset.a;
    if (!a) return;
    closeMenu();
    if (a === 'backup') backup.start();
    if (a === 'restore') backup.pick();
  };
};

/* ---------- 閱讀器 ---------- */
const reader = new Reader({ onClose: () => { location.hash = ''; }, toast, dialog });

$('exportBtn').onclick = e => openExportMenu(reader, e.currentTarget, { toast, dialog, busy: busyToast });

/* ---------- 音樂庫 ---------- */
const music = new Music({ toast, dialog, getBook: () => (reader.isOpen ? reader.book : null) });
music.buildPanel();
music.onImport = files => doImport(files);
const musicReady = music.init().catch(err => console.warn('音樂庫讀取失敗', err));

async function openBook(id) {
  if (location.hash !== '#read/' + id) { location.hash = '#read/' + id; return; }
}

async function route() {
  const m = /^#read\/(.+)$/.exec(location.hash);
  if (m) {
    $('shelfView').classList.add('hidden');
    document.querySelectorAll('.toast:not(:has(.spinner))').forEach(t => t.remove());
    $('readerView').classList.remove('hidden');
    if (reader.isOpen && reader.book && reader.book.id === m[1]) return;
    if (reader.isOpen) reader.close();
    try { await reader.open(decodeURIComponent(m[1])); } catch { location.hash = ''; return; }
    music.render();
    music.onBookOpen(reader.book);
  } else {
    if (reader.isOpen) reader.close();
    $('readerView').classList.add('hidden');
    $('shelfView').classList.remove('hidden');
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    refreshShelf();
    music.render();
  }
}
window.addEventListener('hashchange', route);

document.addEventListener('keydown', e => {
  if ($('dlg').open) return;
  // 只有打字的欄位才擋快捷鍵（勾選框、滑桿不算）
  const typing = e.target.matches && (e.target.matches('textarea, select, input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=button])') || e.target.isContentEditable);
  if (e.key === 'Escape' && music.panelOpen && !typing) { music.closePanel(); e.preventDefault(); return; }
  if (!$('readerView').classList.contains('hidden') && reader.onKey(e)) return;
  if ((e.key === 'm' || e.key === 'M') && !typing && !e.ctrlKey && !e.altKey && !e.metaKey) { music.toggle(); e.preventDefault(); }
});

/* ---------- 音效設定 ---------- */
function loadSound() {
  const s = JSON.parse(localStorage.getItem('err.sound') || '{}');
  Object.assign(soundSettings, s);
  $('volSlider').value = Math.round(soundSettings.volume * 100);
  $('soundStyle').value = soundSettings.style;
  $('soundBtn').textContent = soundSettings.enabled ? '🔊' : '🔇';
  $('soundBtn').classList.toggle('off', !soundSettings.enabled);
}
function saveSound() { localStorage.setItem('err.sound', JSON.stringify(soundSettings)); loadSound(); }
$('soundBtn').onclick = () => { soundSettings.enabled = !soundSettings.enabled; saveSound(); if (soundSettings.enabled) playFlip(); };
$('volSlider').oninput = e => { soundSettings.volume = e.target.value / 100; saveSound(); };
$('volSlider').onchange = () => playFlip();
$('soundStyle').onchange = e => { soundSettings.style = e.target.value; saveSound(); playFlip(); };
loadSound();

/* ---------- 風格 ---------- */
applyTheme(currentTheme());
$('themeBtn').onclick = e => openThemePicker(e.currentTarget);
$('themeBtn2').onclick = e => openThemePicker(e.currentTarget);

/* ---------- 啟動 ---------- */
let shelfResize = 0;
window.addEventListener('resize', () => {
  if ($('shelfView').classList.contains('hidden')) return;
  clearTimeout(shelfResize);
  shelfResize = setTimeout(drawShelf, 150);
});
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
route();
// 還原設定後重新載入：把訊息顯示出來
try {
  const flash = JSON.parse(sessionStorage.getItem('err.flash') || 'null');
  if (flash) { sessionStorage.removeItem('err.flash'); for (const [m, e] of flash) toast(m, e, 8000); }
} catch {}

/* ---------- 網路版（GitHub）：離線安裝（PWA） ---------- */
// 只有發布用的 index.html 有 <meta name="err-pwa">；本機版、可攜版不用（每次都讀最新的檔案）
if (document.querySelector('meta[name="err-pwa"]') && 'serviceWorker' in navigator) {
  const firstTime = !navigator.serviceWorker.controller;   // 要在註冊前記下來（新版啟用時會立刻接手這一頁）
  navigator.serviceWorker.register('sw.js').then(reg => {
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w && w.addEventListener('statechange', () => {
        if (w.state === 'activated' && !firstTime) toast('📦 已下載新版本，重新整理（F5）就會更新', false, 8000);
        if (w.state === 'activated' && firstTime) toast('✅ 已存到這台電腦：之後沒有網路也能打開', false, 6000);
      });
    });
  }).catch(err => console.warn('離線功能沒有啟用', err));
  let installEvt = null;
  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    installEvt = e;
    $('installBtn').classList.remove('hidden');
  });
  $('installBtn').onclick = async () => {
    if (!installEvt) return;
    installEvt.prompt();
    const r = await installEvt.userChoice;
    if (r.outcome === 'accepted') $('installBtn').classList.add('hidden');
    installEvt = null;
  };
}

// 給自動測試用
window.__app = { db, reader, music, musicReady, backup, refreshShelf, doImport, VERSION };
