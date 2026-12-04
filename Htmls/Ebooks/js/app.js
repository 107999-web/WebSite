// 電子書櫃閱覽室：主程式（書櫃 ↔ 閱讀器）
import { db } from './db.js';
import { importFiles } from './importer.js';
import { renderShelf, forgetCover } from './shelf.js';
import { Reader } from './reader.js';
import { soundSettings, playFlip } from './sound.js';
import { applyTheme, currentTheme, openThemePicker } from './themes.js';
import { Music, isAudioName } from './music.js';
import { Backup } from './backup.js';
import { openExportMenu } from './export.js';

export const VERSION = '0.6.1';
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
  const read = books.filter(b => b.lastOpened).length;
  $('shelfStat').textContent = books.length ? `共 ${books.length} 本書・讀過 ${read} 本` : '我的書房';
  renderShelf($('shelf'), list, {
    filtered: !!q || !!tagFilter,
    onOpen: b => openBook(b.id),
    onMenu: showBookMenu,
    onEmptyClick: () => $('fileInput').click(),
  });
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
  if (!navigator.storage || !navigator.storage.estimate) return;
  const { usage = 0, quota = 0 } = await navigator.storage.estimate();
  const mb = v => (v / 1048576).toFixed(v > 1048576 * 100 ? 0 : 1) + ' MB';
  const gb = v => (v / 1073741824).toFixed(1) + ' GB';
  const last = backup.lastBackup;
  const days = last ? Math.floor((Date.now() - last) / 86400000) : -1;
  const bk = !books.length ? '' : last ? `　上次備份：${days < 1 ? '今天' : days + ' 天前'}` : '　還沒備份過';
  $('storageInfo').textContent = `v${VERSION}　書櫃使用 ${mb(usage)}／可用約 ${gb(quota)}${bk}`;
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
    <button data-a="restart">↺ 從第一頁開始</button>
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
async function doImport(files) {
  if (!files || !files.length) return;
  const busy = busyToast('準備加入…');
  try {
    const songs = files.filter(f => isAudioName(f.name));
    const bookFiles = files.filter(f => !isAudioName(f.name));
    if (songs.length) {
      const r = await music.importFiles(songs, m => busy.set(m));
      if (r.added.length) toast(`已加入 ${r.added.length} 首音樂 🎵` + (music.panelOpen ? '' : '（按 🎵 打開音樂庫）'));
      for (const s of r.skipped) toast(`「${s.name}」沒有加入：${s.reason}`, true, 6000);
    }
    if (!bookFiles.length) return;
    const { added, skipped } = await importFiles(bookFiles, m => busy.set(m));
    if (added.length) toast(`已加入 ${added.length} 本書 📚`);
    for (const s of skipped) toast(`「${s.name}」沒有加入：${s.reason}`, true, 6000);
  } catch (err) {
    console.error(err);
    toast('加入失敗：' + err.message, true);
  } finally {
    busy.done();
    refreshShelf();
  }
}

$('importBtn').onclick = () => $('fileInput').click();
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
  doImport([...e.dataTransfer.files]);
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
