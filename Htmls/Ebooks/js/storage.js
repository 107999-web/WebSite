// 儲存空間（v0.11）：書櫃下方的用量條、快滿了提醒、加書前先算放不放得下、📦 儲存空間面板
// - 面板：書檔／音樂／翻頁加速暫存／註記白板各佔多少；每本書多大、多久沒打開；可以清暫存、移除書
// - 有沒有「永久保存」（navigator.storage.persisted）：沒有的話電腦空間很少時瀏覽器可能清掉書櫃 → 提醒備份
import { db } from './db.js';

export const WARN = 0.8, FULL = 0.95;

export function fmtSize(v) {
  if (!v) return '0';
  if (v >= 1073741824) return (v / 1073741824).toFixed(v >= 10737418240 ? 0 : 1) + ' GB';
  if (v >= 1048576) return (v / 1048576).toFixed(v >= 104857600 ? 0 : 1) + ' MB';
  return Math.max(1, Math.round(v / 1024)) + ' KB';
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function ago(t) {
  if (!t) return '還沒打開過';
  const d = Math.floor((Date.now() - t) / 86400000);
  if (d < 1) return '今天看過';
  if (d < 30) return d + ' 天前看過';
  if (d < 365) return Math.floor(d / 30) + ' 個月前看過';
  return Math.floor(d / 365) + ' 年前看過';
}

/** known：已知的資料量（書檔加起來）。瀏覽器的估計有時候比較慢更新，取大的那個 */
export async function estimate(known = 0) {
  if (!navigator.storage || !navigator.storage.estimate) return null;
  let { usage = 0, quota = 0 } = await navigator.storage.estimate();
  usage = Math.max(usage, known);
  return { usage, quota, ratio: quota ? usage / quota : 0, free: Math.max(0, quota - usage) };
}

/** 加書／加音樂前：放不放得下？放不下就問要不要照樣試 */
export async function checkRoom(bytes, dialog) {
  const e = await estimate().catch(() => null);
  if (!e || !e.quota) return true;
  if (bytes <= e.free * 0.9 && (e.usage + bytes) / e.quota < FULL) return true;
  return dialog({
    title: '書櫃空間可能不夠',
    html: `<p>這次要加入的檔案共 <b>${fmtSize(bytes)}</b>，書櫃大約只剩 <b>${fmtSize(e.free)}</b>。</p>
      <p>可以先到「📦 儲存空間」移除不看的書、清掉翻頁加速暫存，或先備份再移除。</p><p>還是要試著加入嗎？（放不下的會跳過）</p>`,
    okText: '照樣加入',
  });
}

/** 📦 儲存空間面板（在對話框裡）；onChange：移除書之後書櫃要重畫 */
export async function openStoragePanel({ dialog, toast, onChange }) {
  const p = dialog({ title: '📦 儲存空間', html: '<p class="st-wait">正在計算…</p>', okText: '關閉', init: body => { body.closest('dialog').classList.add('wide'); } });
  const body = document.getElementById('dlgBody');
  body.classList.add('storage-panel');
  const draw = async () => {
    const [books, tracks, notes, cache, persisted] = await Promise.all([
      db.allBooks(), db.allTracks(), db.allNotes().catch(() => []),
      db.pageCacheStats().catch(() => new Map()),
      navigator.storage && navigator.storage.persisted ? navigator.storage.persisted().catch(() => false) : false,
    ]);
    const bookBytes = books.reduce((a, b) => a + (b.size || 0) + (b.cover ? b.cover.size : 0), 0);
    const musicBytes = tracks.reduce((a, t) => a + (t.size || 0) + (t.cover ? t.cover.size || 0 : 0), 0);
    let cacheBytes = 0;
    for (const o of cache.values()) cacheBytes += o.bytes;
    const noteBytes = notes.reduce((a, n) => a + JSON.stringify(n).length, 0);
    const e = await estimate(bookBytes + musicBytes + cacheBytes + noteBytes).catch(() => null);
    const ratio = e && e.quota ? e.usage / e.quota : 0;
    const lvl = ratio >= FULL ? 'full' : ratio >= WARN ? 'warn' : 'ok';
    const rows = books.map(b => ({ b, size: (b.size || 0), cache: cache.get(b.id) ? cache.get(b.id).bytes : 0 }))
      .sort((x, y) => (y.size + y.cache) - (x.size + x.cache));
    const FMT = { pdf: 'PDF', epub: 'EPUB', txt: 'TXT', comic: '漫畫' };
    body.innerHTML = `
      ${e && e.quota ? `<div class="st-bar ${lvl}"><i style="width:${Math.max(0.5, Math.min(100, ratio * 100)).toFixed(1)}%"></i></div>
      <p class="st-sum">書櫃用了 <b>${fmtSize(e.usage)}</b>／這台電腦給書櫃約 <b>${fmtSize(e.quota)}</b>（${(ratio * 100).toFixed(ratio < 0.1 ? 1 : 0)}%）
        ${lvl === 'full' ? '<br><b class="st-bad">⚠️ 空間幾乎滿了：新的書、註記可能存不進去</b>' : lvl === 'warn' ? '<br><b class="st-warnt">⚠️ 空間快滿了</b>' : ''}</p>` : '<p>這個瀏覽器不能查詢儲存空間。</p>'}
      <p class="st-persist">${persisted ? '✅ 已設為「永久保存」：瀏覽器不會自己清掉書櫃'
        : '⚠️ 還沒設為「永久保存」：電腦空間很少時，瀏覽器可能清掉書櫃，請記得備份。<button type="button" data-st="persist">再申請一次</button>'}</p>
      <table class="st-kinds">
        <tr><td>📚 書檔</td><td>${fmtSize(bookBytes)}</td><td>${books.length} 本</td><td></td></tr>
        <tr><td>🎵 音樂</td><td>${fmtSize(musicBytes)}</td><td>${tracks.length} 首</td><td></td></tr>
        <tr><td>⚡ 翻頁加速暫存</td><td>${fmtSize(cacheBytes)}</td><td>${cache.size} 本</td><td>${cacheBytes ? '<button type="button" data-st="clearall">全部清掉</button>' : ''}</td></tr>
        <tr><td>✏️ 註記、白板</td><td>${fmtSize(noteBytes)}</td><td>${notes.length} 筆</td><td></td></tr>
      </table>
      <p class="st-note">翻頁加速暫存是掃描書、大 PDF 畫好的頁面，清掉不會少任何東西，只是下次翻頁會慢一點；不會放進備份。</p>
      <h4>每本書（大的在前）</h4>
      <div class="st-books">${rows.map(({ b, size, cache: c }) => `
        <div class="st-book" data-id="${b.id}">
          <span class="st-t"><b>${esc(b.title)}</b><small>${FMT[b.format] || ''}・${b.folder && b.folder.linked ? '🔗 讀原本的資料夾，不佔空間' : fmtSize(size)}${c ? '＋暫存 ' + fmtSize(c) : ''}・${ago(b.lastOpened)}</small></span>
          ${c ? '<button type="button" data-st="clear">清暫存</button>' : ''}
          <button type="button" data-st="del" class="st-del">移除</button>
        </div>`).join('') || '<p>書櫃是空的</p>'}</div>`;
  };
  body.onclick = async ev => {
    const b = ev.target.closest('button[data-st]');
    if (!b) return;
    const row = b.closest('.st-book'), id = row && row.dataset.id, a = b.dataset.st;
    if (a === 'persist') {
      const ok = navigator.storage && navigator.storage.persist ? await navigator.storage.persist().catch(() => false) : false;
      toast(ok ? '✅ 已設為永久保存' : '瀏覽器沒有同意（安裝成 App、或常用這個網頁之後比較容易同意）', !ok);
    } else if (a === 'clearall') { await db.clearPageCache(); toast('已清掉翻頁加速暫存'); }
    else if (a === 'clear') { await db.clearPageCache(id); toast('已清掉這本書的暫存'); }
    else if (a === 'del') {
      if (!b.classList.contains('sure')) { b.classList.add('sure'); b.textContent = '確定移除？'; return; }
      await db.deleteBook(id);
      toast('已移除（電腦裡原本的檔案不受影響）');
      onChange && onChange(id);
    }
    await draw();
  };
  await draw();
  await p;
  body.classList.remove('storage-panel');
  body.onclick = null;
  body.closest('dialog').classList.remove('wide');
}
