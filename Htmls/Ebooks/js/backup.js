// P5 備份／還原
// 備份檔是一般的 ZIP：
//   書櫃備份.json         書的資料、閱讀進度、分類、註記、音樂清單、設定
//   書/<原檔名>            完整備份才有（直接解壓縮也拿得回書）
//   音樂/<原檔名>          完整備份才有
//   _封面/<id>.jpg         書和音樂的封面
// 還原時用「檔名＋檔案大小」認書：同一本書在不同電腦匯入，id 不一樣也接得上
import { db } from './db.js';
import { ZipWriter, readZip } from './zip.js';

const APP = 'ebook-reading-room';
const MANIFEST = '書櫃備份.json';
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pad = n => String(n).padStart(2, '0');
export const fmtSize = v => v >= 1073741824 ? (v / 1073741824).toFixed(2) + ' GB' : v >= 1048576 ? (v / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(v / 1024)) + ' KB';
// 🔗 直接讀資料夾的書沒有書檔（size 0），用書的 id 認
const linked = x => !!(x.folder && x.folder.linked);
const keyOf = x => (linked(x) ? 'L|' + x.id : x.fileName + '|' + x.size);
const SETTING_KEYS = ['err.goal', 'err.theme', 'err.sound', 'err.text', 'err.mode', 'err.anno', 'err.annoTool', 'err.sort'];

/** 檔名裡不能用的字換掉 */
function safeName(s) { return String(s).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/\s+$/, '').slice(0, 120) || 'file'; }
function uniqueName(used, folder, name) {
  let n = safeName(name), k = 1;
  const dot = n.lastIndexOf('.');
  const base = dot > 0 ? n.slice(0, dot) : n, ext = dot > 0 ? n.slice(dot) : '';
  while (used.has(folder + n)) n = `${base} (${++k})${ext}`;
  used.add(folder + n);
  return folder + n;
}
function extOfType(type) { return /png/.test(type) ? '.png' : /webp/.test(type) ? '.webp' : '.jpg'; }

export function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

export class Backup {
  constructor({ toast, dialog, busy, version, afterRestore }) {
    Object.assign(this, { toast, dialog, busy, version, afterRestore });
  }

  get lastBackup() { return +localStorage.getItem('err.lastBackup') || 0; }

  /* ================= 備份 ================= */
  async start() {
    const [books, tracks] = await Promise.all([db.allBooks(), db.allTracks()]);
    if (!books.length && !tracks.length) { this.toast('書櫃還是空的，沒有東西可以備份'); return; }
    const bookBytes = books.reduce((s, b) => s + (b.size || 0), 0);
    const musicBytes = tracks.reduce((s, t) => s + (t.size || 0), 0);
    const ok = await this.dialog({
      title: '💾 備份書櫃',
      okText: '開始備份',
      html: `<div class="bk-dlg">
        <label class="bk-opt"><input type="radio" name="bkMode" value="full" checked>
          <span><b>完整備份</b>　約 ${fmtSize(bookBytes + 1)}${tracks.length ? '（不含音樂）' : ''}<small>書檔、閱讀進度、註記、分類、設定全部打包。換電腦、搬到網路版用這個。</small></span></label>
        ${tracks.length ? `<label class="bk-sub"><input type="checkbox" id="bkMusic" checked> 也包含音樂庫 ${tracks.length} 首（約 ${fmtSize(musicBytes)}）</label>` : ''}
        <label class="bk-opt"><input type="radio" name="bkMode" value="lite">
          <span><b>只備份註記和進度</b>　很小<small>不含書檔和音樂檔。還原時，書要已經在書櫃裡（用檔名和大小認書）。適合常常備份。</small></span></label>
        <p class="hint">共 ${books.length} 本書${tracks.length ? `、${tracks.length} 首音樂` : ''}。備份檔會存到瀏覽器的「下載」資料夾。</p>
        ${books.some(linked) ? `<p class="hint">🔗 ${books.filter(linked).length} 本「直接讀資料夾」的書：只備份註記和進度，圖片還在原本的資料夾，要自己保管。</p>` : ''}</div>`,
      init: body => {
        const sub = body.querySelector('#bkMusic');
        if (sub) body.addEventListener('change', () => { sub.disabled = body.querySelector('[name=bkMode]:checked').value !== 'full'; });
      },
    });
    if (!ok) return;
    const full = document.querySelector('[name=bkMode]:checked').value === 'full';
    const withMusic = full && !!(document.getElementById('bkMusic') || {}).checked;
    await this.make({ full, withMusic });
  }

  async make({ full, withMusic }) {
    const busy = this.busy('正在準備備份…');
    try {
      const [books, notes, tracks, lists, logs] = await Promise.all([db.allBooks(), db.allNotes(), db.allTracks(), db.allPlaylists(), db.allLogs().catch(() => [])]);
      const zip = new ZipWriter({ force64: !!window.__zipForce64 });   // 測試 ZIP64 用
      const used = new Set();
      let total = 0, done = 0;
      if (full) total += books.reduce((s, b) => s + b.size, 0);
      if (withMusic) total += tracks.reduce((s, t) => s + t.size, 0);
      const tick = n => { done += n; if (total > 20 << 20) busy.set(`正在備份… ${Math.min(99, Math.round(done / total * 100))}%`); };

      const man = {
        app: APP, format: 1, version: this.version, created: new Date().toISOString(), full, music: withMusic,
        books: [], notes, tracks: [], playlists: lists, settings: {}, readlog: logs,
      };
      for (const k of SETTING_KEYS) { const v = localStorage.getItem(k); if (v != null) man.settings[k] = v; }

      for (const b of books) {
        const rec = { ...b };
        delete rec.cover;
        if (b.cover) { rec.coverFile = `_封面/${b.id}${extOfType(b.cover.type)}`; await zip.add(rec.coverFile, b.cover); }
        if (full) {
          busy.set(`正在備份《${b.title}》…`);
          const blob = await db.getFile(b.id);
          if (blob) { rec.file = uniqueName(used, '書/', b.fileName); await zip.add(rec.file, blob, tick); }
        }
        man.books.push(rec);
      }
      for (const t of tracks) {
        const rec = { ...t };
        delete rec.cover;
        if (t.cover) { rec.coverFile = `_封面/m_${t.id}${extOfType(t.cover.type)}`; await zip.add(rec.coverFile, t.cover); }
        if (withMusic) {
          busy.set(`正在備份音樂「${t.title}」…`);
          const blob = await db.getAudio(t.id);
          if (blob) { rec.file = uniqueName(used, '音樂/', t.fileName); await zip.add(rec.file, blob, tick); }
        }
        man.tracks.push(rec);
      }
      await zip.add(MANIFEST, JSON.stringify(man, null, 1));
      await zip.add('說明.txt', [
        '這是「電子書櫃閱覽室」的備份檔。',
        '還原：打開電子書櫃閱覽室 → 書櫃右上「💾 備份」→「還原備份…」→ 選這個檔案。',
        full ? '「書」資料夾裡是原本的書檔，直接解壓縮也可以拿回來。' : '這是「只有註記和進度」的備份，不含書檔。',
        `備份時間：${new Date().toLocaleString('zh-TW')}　版本：${this.version}`,
      ].join('\r\n'));
      const blob = zip.finish();
      const d = new Date();
      const name = `電子書櫃備份_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}_${full ? '完整' : '註記'}.zip`;
      downloadBlob(blob, name);
      localStorage.setItem('err.lastBackup', Date.now());
      this.toast(`💾 已備份 ${books.length} 本書（${fmtSize(blob.size)}）：${name}`, false, 7000);
      this.afterRestore && this.afterRestore(false);
      return { name, size: blob.size };
    } catch (err) {
      console.error(err);
      this.toast('備份失敗：' + (err.message || err), true, 8000);
    } finally {
      busy.done();
    }
  }

  /* ================= 還原 ================= */
  pick() {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.zip,application/zip';
    inp.onchange = () => { if (inp.files[0]) this.restore(inp.files[0]); };
    inp.click();
  }

  async restore(file) {
    let zip, man;
    try {
      zip = await readZip(file);
      const m = zip.get(MANIFEST);
      if (!m) throw new Error('這不是電子書櫃的備份檔（找不到「書櫃備份.json」）');
      man = JSON.parse(await m.text());
      if (man.app !== APP) throw new Error('這不是電子書櫃的備份檔');
    } catch (err) {
      this.toast('不能還原：' + (err.message || err), true, 8000);
      return;
    }
    const [books, tracks] = await Promise.all([db.allBooks(), db.allTracks()]);
    const have = new Map(books.map(b => [keyOf(b), b]));
    const haveT = new Map(tracks.map(t => [keyOf(t), t]));
    const inShelf = man.books.filter(b => have.has(keyOf(b)));
    const canAdd = man.books.filter(b => !have.has(keyOf(b)) && ((b.file && zip.has(b.file)) || linked(b)));
    const missing = man.books.filter(b => !have.has(keyOf(b)) && !(b.file && zip.has(b.file)) && !linked(b));
    const nLinked = canAdd.filter(linked).length;
    const newTracks = man.tracks.filter(t => !haveT.has(keyOf(t)) && t.file && zip.has(t.file));
    const noteCount = man.notes.length;
    const when = new Date(man.created).toLocaleString('zh-TW');
    const ok = await this.dialog({
      title: '♻️ 還原備份',
      okText: '開始還原',
      html: `<div class="bk-dlg">
        <p>備份時間：<b>${esc(when)}</b>（${man.full ? '完整備份' : '只有註記和進度'}）</p>
        <ul class="bk-sum">
          ${canAdd.length ? `<li>📚 加入 <b>${canAdd.length}</b> 本書櫃裡沒有的書${nLinked ? `（其中 ${nLinked} 本 🔗 直接讀資料夾：第一次打開時要選資料夾在哪裡）` : ''}</li>` : ''}
          ${inShelf.length ? `<li>🔄 <b>${inShelf.length}</b> 本書已經在書櫃裡：接上註記和進度</li>` : ''}
          <li>✏️ 註記、標籤、劃重點共 <b>${noteCount}</b> 筆</li>
          ${newTracks.length ? `<li>🎵 加入 <b>${newTracks.length}</b> 首音樂</li>` : ''}
          ${man.playlists.length ? `<li>📃 播放清單 ${man.playlists.length} 個</li>` : ''}
        </ul>
        ${missing.length ? `<div class="bk-missing">⚠️ 這 ${missing.length} 本書不在書櫃裡、備份裡也沒有書檔，它們的註記先跳過：<br><small>${missing.slice(0, 8).map(b => '《' + esc(b.title) + '》').join('、')}${missing.length > 8 ? '…' : ''}</small><br><small>先把書加進書櫃，再還原一次就會接上。</small></div>` : ''}
        ${inShelf.length ? `<label class="bk-opt"><input type="radio" name="bkHow" value="merge" checked><span><b>合併</b><small>保留現在的註記，再加上備份裡的（同一筆以備份為準）。</small></span></label>
        <label class="bk-opt"><input type="radio" name="bkHow" value="replace"><span><b>換成備份的</b><small>這些書現在的註記會被備份裡的取代。</small></span></label>` : ''}
        <label class="bk-sub"><input type="checkbox" id="bkSettings" ${Object.keys(man.settings || {}).length ? 'checked' : 'disabled'}> 也還原設定（風格、字型、翻頁聲、註記工具）</label></div>`,
    });
    if (!ok) return;
    const how = (document.querySelector('[name=bkHow]:checked') || {}).value || 'merge';
    const withSettings = !!document.getElementById('bkSettings').checked;
    return this.apply(zip, man, { how, withSettings });
  }

  async apply(zip, man, { how, withSettings }) {
    const busy = this.busy('正在還原…');
    const stat = { added: 0, merged: 0, notes: 0, skipped: 0, tracks: 0, failed: [] };
    try {
      const books = await db.allBooks();
      const have = new Map(books.map(b => [keyOf(b), b]));
      const ids = new Set(books.map(b => b.id));
      const idMap = new Map();   // 備份裡的書 id → 書櫃裡的書 id
      let n = 0;
      for (const rb of man.books) {
        n++;
        busy.set(`正在還原《${rb.title}》（${n}/${man.books.length}）…`);
        const local = have.get(keyOf(rb));
        const cover = rb.coverFile && zip.has(rb.coverFile) ? await zip.get(rb.coverFile).blob('image/jpeg') : null;
        if (local) {
          idMap.set(rb.id, local.id);
          const patch = { tags: [...new Set([...(local.tags || []), ...(rb.tags || [])])] };
          const newer = (rb.lastOpened || 0) > (local.lastOpened || 0);
          if (newer || how === 'replace') for (const k of ['lastPage', 'loc', 'progress', 'lastOpened']) if (k in rb) patch[k] = rb[k];
          for (const k of ['finishedAt', 'firstOpened']) if (rb[k] && (!local[k] || (k === 'firstOpened' && rb[k] < local[k]))) patch[k] = rb[k];
          for (const k of ['vertical', 'rtl', 'encoding', 'music']) if (rb[k] !== undefined && local[k] === undefined) patch[k] = rb[k];
          if (how === 'replace') { patch.title = rb.title; patch.author = rb.author; }
          await db.updateBook(local.id, patch);
          stat.merged++;
          continue;
        }
        if (linked(rb) && !(rb.file && zip.has(rb.file))) {   // 🔗 只有書的資料，打開時再選資料夾位置
          const rec = { ...rb, cover };
          delete rec.file; delete rec.coverFile;
          if (ids.has(rec.id)) rec.id = uid();
          ids.add(rec.id);
          await db.putBook(rec);
          idMap.set(rb.id, rec.id);
          have.set(keyOf(rec), rec);
          stat.added++;
          continue;
        }
        if (!rb.file || !zip.has(rb.file)) { stat.skipped++; continue; }
        try {
          const blob = await zip.get(rb.file).blob();
          const rec = { ...rb, cover };
          delete rec.file; delete rec.coverFile;
          if (ids.has(rec.id)) rec.id = uid();
          ids.add(rec.id);
          await db.addBookWithFile(rec, blob);
          idMap.set(rb.id, rec.id);
          have.set(keyOf(rec), rec);
          stat.added++;
        } catch (err) {
          stat.failed.push(`《${rb.title}》：${/Quota/i.test(String(err)) ? '儲存空間不足' : err.message}`);
        }
      }

      // 註記：layer 的 id＝書 id｜key，要跟著新的書 id
      busy.set('正在還原註記…');
      const byBook = new Map();
      for (const rec of man.notes) {
        const bid = idMap.get(rec.bookId);
        if (!bid) continue;
        if (!byBook.has(bid)) byBook.set(bid, []);
        byBook.get(bid).push(rec);
      }
      for (const [bid, recs] of byBook) {
        const cur = await db.notesOf(bid);
        if (how === 'replace') for (const c of cur) await db.deleteNote(c.id);
        const curLayers = how === 'replace' ? new Map() : new Map(cur.filter(c => c.kind === 'layer').map(c => [c.key, c]));
        for (const r of recs) {
          const rec = { ...r, bookId: bid };
          if (rec.kind === 'layer') {
            rec.id = bid + '|' + rec.key;
            const old = curLayers.get(rec.key);
            if (old) {   // 同一頁：兩邊的筆跡合在一起（同一筆以備份為準）
              const m = new Map(old.items.map(it => [it.id, it]));
              for (const it of rec.items) m.set(it.id, it);
              rec.items = [...m.values()];
            }
          }
          if (rec.kind === 'board') {   // 白板：一本書一份，id 跟著新的書 id；合併時把備份裡沒有的頁接在後面
            rec.id = bid + '|board';
            const old = how === 'replace' ? null : cur.find(c => c.kind === 'board');
            if (old) {
              const have = new Set(old.pages.map(p => p.id));
              rec.pages = [...old.pages, ...rec.pages.filter(p => !have.has(p.id))];
              rec.cur = old.cur || 0;
            }
          }
          await db.putNote(rec);
          stat.notes++;
        }
      }

      // 閱讀紀錄：一天一本書一台電腦一筆，id 換成這邊的書 id；同一筆（同一台電腦）以時間長的為準，所以重複還原不會加倍
      for (const rl of man.readlog || []) {
        const bid = idMap.get(rl.bookId) || rl.bookId;   // 書不在書櫃裡也留著（面板顯示「已從書櫃移除」）
        const rec = { ...rl, bookId: bid, id: `${rl.date}|${bid}|${rl.dev}` };
        const old = await db.getLog(rec.id);
        if (old && how !== 'replace') {
          if ((old.ms || 0) >= (rec.ms || 0)) continue;
          rec.pages = [...new Set([...(old.pages || []), ...(rec.pages || [])])];
        }
        await db.putLog(rec);
        stat.logs = (stat.logs || 0) + 1;
      }

      // 音樂
      const tracks = await db.allTracks();
      const haveT = new Map(tracks.map(t => [keyOf(t), t]));
      const tIds = new Set(tracks.map(t => t.id));
      const tMap = new Map();
      for (const rt of man.tracks) {
        const local = haveT.get(keyOf(rt));
        if (local) { tMap.set(rt.id, local.id); continue; }
        if (!rt.file || !zip.has(rt.file)) continue;
        busy.set(`正在還原音樂「${rt.title}」…`);
        try {
          const blob = await zip.get(rt.file).blob(rt.type || '');
          const cover = rt.coverFile && zip.has(rt.coverFile) ? await zip.get(rt.coverFile).blob('image/jpeg') : null;
          const rec = { ...rt, cover };
          delete rec.file; delete rec.coverFile;
          if (tIds.has(rec.id)) rec.id = uid();
          tIds.add(rec.id);
          await db.addTrackWithAudio(rec, blob);
          tMap.set(rt.id, rec.id);
          stat.tracks++;
        } catch (err) {
          stat.failed.push(`音樂「${rt.title}」：${err.message}`);
        }
      }
      const lists = new Map((await db.allPlaylists()).map(l => [l.id, l]));
      for (const rl of man.playlists) {
        const ids2 = rl.trackIds.map(id => tMap.get(id)).filter(Boolean);
        const cur = lists.get(rl.id);
        const rec = cur ? { ...cur, trackIds: [...new Set([...cur.trackIds, ...ids2])] } : { ...rl, trackIds: ids2 };
        await db.putPlaylist(rec);
      }

      if (withSettings) for (const [k, v] of Object.entries(man.settings || {})) localStorage.setItem(k, v);
      const parts = [stat.added && `加入 ${stat.added} 本書`, stat.merged && `接上 ${stat.merged} 本書的進度`, `${stat.notes} 筆註記`, stat.tracks && `${stat.tracks} 首音樂`, stat.logs && `${stat.logs} 筆閱讀紀錄`].filter(Boolean);
      const msgs = [['♻️ 還原完成：' + parts.join('、'), false]];
      if (stat.skipped) msgs.push([`有 ${stat.skipped} 本書不在書櫃裡，註記先跳過`, true]);
      for (const f of stat.failed) msgs.push(['沒有還原：' + f, true]);
      // 還原了設定就重新載入整個畫面（風格、字型、工具都重讀），訊息帶到重新載入之後再顯示
      if (withSettings) sessionStorage.setItem('err.flash', JSON.stringify(msgs));
      else for (const [m, e] of msgs) this.toast(m, e, 8000);
      this.afterRestore && this.afterRestore(withSettings);
      return stat;
    } catch (err) {
      console.error(err);
      this.toast('還原失敗：' + (err.message || err), true, 8000);
    } finally {
      busy.done();
    }
  }
}
