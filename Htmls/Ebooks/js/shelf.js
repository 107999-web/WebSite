// 書櫃畫面：木頭層板＋封面陳列
const coverUrls = new Map();   // id → objectURL

function coverUrl(book) {
  if (!book.cover) return '';
  let u = coverUrls.get(book.id);
  if (!u) { u = URL.createObjectURL(book.cover); coverUrls.set(book.id, u); }
  return u;
}
export function forgetCover(id) {
  const u = coverUrls.get(id);
  if (u) { URL.revokeObjectURL(u); coverUrls.delete(id); }
}

const FORMAT_LABEL = { pdf: 'PDF', comic: '漫畫', epub: 'EPUB', txt: 'TXT' };

function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

/**
 * @param {HTMLElement} el
 * @param {Array} books 已排序、已篩選
 * @param {{onOpen, onMenu, onEmptyClick, filtered}} h
 */
export function renderShelf(el, books, h) {
  el.innerHTML = '';
  if (!books.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-shelf';
    empty.innerHTML = h.filtered
      ? '<div class="big">🔎</div><h2>書名、作者沒有符合的</h2><p>換個關鍵字試試看（註記裡找到的會列在上面）</p>'
      : '<div class="big">📖</div><h2>書櫃還是空的</h2><p>把 PDF、EPUB、TXT、漫畫 CBZ／ZIP、圖片或圖片資料夾<b>拖進這個視窗</b>，<br>或按這裡選擇檔案、資料夾。</p>';
    if (!h.filtered) empty.addEventListener('click', h.onEmptyClick);
    el.appendChild(empty);
    return;
  }

  const width = Math.min(el.clientWidth - 64, 1500);
  const cardW = window.innerWidth <= 760 ? 110 : 150;
  const gap = window.innerWidth <= 760 ? 20 : 34;
  const pad = window.innerWidth <= 760 ? 32 + 28 : 72 + 28;
  const perRow = Math.max(1, Math.floor((width - pad + gap) / (cardW + gap)));

  const week = Date.now() - 3 * 86400e3;
  for (let r = 0; r < books.length; r += perRow) {
    const row = document.createElement('div');
    row.className = 'shelf-row';
    const wrap = document.createElement('div');
    wrap.className = 'shelf-books';
    for (const b of books.slice(r, r + perRow)) {
      const card = document.createElement('div');
      card.className = 'book-card';
      card.tabIndex = 0;
      card.dataset.id = b.id;
      card.title = b.title + (b.author ? '\n' + b.author : '');
      const pct = Math.round((b.progress != null ? b.progress : (b.pageCount ? ((b.lastPage || 0) + 1) / b.pageCount : 0)) * 100);
      const ratio = Math.max(0.5, Math.min(1.4, b.ratio || 0.72));
      card.innerHTML = `
        ${!b.lastOpened && b.addedAt > week ? '<span class="book-new" title="新加入"></span>' : ''}
        <div class="book-cover" style="--ratio:${ratio}">
          ${b.cover ? `<img src="${coverUrl(b)}" alt="" draggable="false">` : ''}
          <span class="book-badge">${b.folder ? (b.folder.linked ? '🔗 ' : '📁 ') + (b.folder.chapters ? b.folder.chapters + ' 章' : '圖片') : (FORMAT_LABEL[b.format] || b.format)}</span>
          ${b.finishedAt ? '<span class="book-done" title="讀完了">✓</span>' : ''}
          ${b.lastOpened ? `<div class="book-progress" title="讀到 ${pct}%"><i style="width:${pct}%"></i></div>` : ''}
        </div>
        <button class="book-more" title="更多">⋯</button>
        <div class="book-meta"><div class="book-label">${esc(b.title)}</div>
        ${b.tags && b.tags.length ? `<div class="book-tags">${b.tags.slice(0, 3).map(t => `<span>${esc(t)}</span>`).join('')}</div>` : ''}</div>`;
      // 觸控：長按 0.55 秒＝書的選單（iPad 的 Safari 不會送右鍵事件，要自己算）
      let lp = null;
      const lpClear = () => { if (lp) clearTimeout(lp.t); };
      card.addEventListener('pointerdown', e => {
        if (e.pointerType !== 'touch') return;
        lpClear();
        const x = e.clientX, y = e.clientY;
        lp = { x, y, fired: false };
        lp.t = setTimeout(() => { lp.fired = true; if (navigator.vibrate) navigator.vibrate(15); h.onMenu(b, { x, y }); }, 550);
      });
      card.addEventListener('pointermove', e => { if (lp && !lp.fired && Math.hypot(e.clientX - lp.x, e.clientY - lp.y) > 10) { lpClear(); lp = null; } });
      card.addEventListener('pointerup', lpClear);
      // 長按開了選單：放開手指時不要再送「點一下」（瀏覽器會補送滑鼠點擊，把選單關掉或打開書）
      card.addEventListener('touchend', e => { if (lp && lp.fired) e.preventDefault(); });
      card.addEventListener('pointercancel', () => { lpClear(); lp = null; });
      card.addEventListener('click', e => {
        if (lp && lp.fired) { lp = null; return; }
        if (e.target.closest('.book-more')) { e.stopPropagation(); h.onMenu(b, e.target.closest('.book-more')); return; }
        h.onOpen(b);
      });
      card.addEventListener('keydown', e => { if (e.key === 'Enter') h.onOpen(b); });
      card.addEventListener('contextmenu', e => {
        e.preventDefault();
        if (lp && lp.fired) return;     // 長按已經開過選單
        h.onMenu(b, { x: e.clientX, y: e.clientY });
      });
      wrap.appendChild(card);
    }
    const plank = document.createElement('div');
    plank.className = 'plank';
    row.append(wrap, plank);
    el.appendChild(row);
  }
}
