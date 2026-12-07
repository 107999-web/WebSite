// P4 音樂庫：匯入音樂（讀 ID3 標題、歌手、封面）、播放清單、背景播放（書櫃與閱讀時都不中斷）、
//            隨機／重複、淡入淡出、音量和翻頁聲分開、每本書可以綁一個清單自動播放、媒體鍵
import { db } from './db.js';

const $ = id => document.getElementById(id);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ALL = '__all';
export const AUDIO_EXT = ['mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'flac', 'weba', 'webm'];
const NO_EXT = { wma: 'WMA', ape: 'APE', mid: 'MIDI', midi: 'MIDI', amr: 'AMR' };
export function isAudioName(name) {
  const e = (/\.([^.]+)$/.exec(name) || [])[1];
  return !!e && (AUDIO_EXT.includes(e.toLowerCase()) || e.toLowerCase() in NO_EXT);
}
export function fmtTime(t) {
  if (!isFinite(t) || t < 0) t = 0;
  t = Math.floor(t);
  const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = t % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
}

/* ---------------- ID3v2：標題、歌手、專輯、封面 ---------------- */
function decodeText(bytes, enc) {
  const strip = s => s.replace(/\0+$/g, '').replace(/\0/g, ' / ').trim();
  try {
    if (enc === 1) return strip(new TextDecoder('utf-16').decode(bytes));
    if (enc === 2) return strip(new TextDecoder('utf-16be').decode(bytes));
    if (enc === 3) return strip(new TextDecoder('utf-8').decode(bytes));
    // ISO-8859-1：台灣的舊 MP3 常常其實是 Big5
    if (bytes.some(b => b >= 0x80)) { try { return strip(new TextDecoder('big5', { fatal: true }).decode(bytes)); } catch {} }
    return strip(new TextDecoder('latin1').decode(bytes));
  } catch { return ''; }
}
export async function readId3(blob) {
  const head = new Uint8Array(await blob.slice(0, 10).arrayBuffer());
  if (head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return {};
  const ver = head[3];
  const size = (head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9];
  const buf = new Uint8Array(await blob.slice(10, 10 + Math.min(size, 8e6)).arrayBuffer());
  const out = {};
  let p = 0;
  if (head[5] & 0x40 && ver >= 3) {   // extended header
    const ext = ver === 4 ? (buf[0] << 21) | (buf[1] << 14) | (buf[2] << 7) | buf[3] : ((buf[0] << 24) | (buf[1] << 16) | (buf[2] << 8) | buf[3]) + 4;
    p += ext;
  }
  const idLen = ver === 2 ? 3 : 4, hdLen = ver === 2 ? 6 : 10;
  while (p + hdLen < buf.length) {
    const id = String.fromCharCode(...buf.slice(p, p + idLen));
    if (!/^[A-Z0-9]+$/.test(id)) break;
    let fs;
    if (ver === 2) fs = (buf[p + 3] << 16) | (buf[p + 4] << 8) | buf[p + 5];
    else if (ver === 4) fs = (buf[p + 4] << 21) | (buf[p + 5] << 14) | (buf[p + 6] << 7) | buf[p + 7];
    else fs = ((buf[p + 4] << 24) | (buf[p + 5] << 16) | (buf[p + 6] << 8) | buf[p + 7]) >>> 0;
    const body = buf.slice(p + hdLen, p + hdLen + fs);
    p += hdLen + fs;
    if (!fs || !body.length) continue;
    const key = { TIT2: 'title', TT2: 'title', TPE1: 'artist', TP1: 'artist', TALB: 'album', TAL: 'album' }[id];
    if (key) { const v = decodeText(body.slice(1), body[0]); if (v) out[key] = v; continue; }
    if ((id === 'APIC' || id === 'PIC') && !out.cover) {
      const enc = body[0];
      let q = 1, mime;
      if (id === 'PIC') { mime = 'image/' + String.fromCharCode(...body.slice(1, 4)).toLowerCase().replace('jpg', 'jpeg'); q = 4; }
      else { const e = body.indexOf(0, 1); mime = String.fromCharCode(...body.slice(1, e)) || 'image/jpeg'; q = e + 1; }
      q += 1;   // 圖片種類
      if (enc === 1 || enc === 2) { while (q + 1 < body.length && (body[q] || body[q + 1])) q += 2; q += 2; }
      else { while (q < body.length && body[q]) q++; q++; }
      if (q < body.length) out.cover = new Blob([body.slice(q)], { type: mime.includes('/') ? mime : 'image/jpeg' });
    }
  }
  return out;
}

function probeDuration(blob) {
  return new Promise(res => {
    const a = new Audio();
    const url = URL.createObjectURL(blob);
    const done = v => { clearTimeout(t); URL.revokeObjectURL(url); a.removeAttribute('src'); res(v); };
    const t = setTimeout(() => done(null), 10000);
    a.preload = 'metadata';
    a.onloadedmetadata = () => {
      if (a.duration === Infinity) {   // 有些檔案要跳到最後才知道長度
        a.ondurationchange = () => { if (isFinite(a.duration)) done(a.duration); };
        a.currentTime = 1e7;
      } else done(a.duration);
    };
    a.onerror = () => done(-1);
    a.src = url;
  });
}

/* ================================================================ */
export class Music {
  constructor({ toast, dialog, getBook }) {
    this.toast = toast;
    this.dialog = dialog;
    this.getBook = getBook;
    this.tracks = new Map();
    this.lists = new Map();
    this.audio = new Audio();
    this.audio.preload = 'auto';
    const st = JSON.parse(localStorage.getItem('err.music') || '{}');
    this.vol = st.vol ?? 0.5;
    this.shuffle = !!st.shuffle;
    this.repeat = st.repeat || 'all';        // all／one／off
    this.listId = st.listId || ALL;          // 正在播的清單
    this.viewId = this.listId;               // 面板上看的清單
    this.cur = st.cur || null;
    this.resumeAt = st.t || 0;
    this.order = [];
    this.fade = 1;
    this.duck = 1;               // 朗讀時背景音樂調小
    window.addEventListener('err-duck', e => { this.duck = e.detail ? 0.3 : 1; this.applyVol(); });
    this.url = null;
    this.covers = new Map();
    this.bind();
  }

  async init() {
    const [tracks, lists] = await Promise.all([db.allTracks(), db.allPlaylists()]);
    tracks.forEach(t => this.tracks.set(t.id, t));
    lists.forEach(l => this.lists.set(l.id, l));
    if (!this.lists.has(this.listId)) this.listId = ALL;
    if (!this.lists.has(this.viewId)) this.viewId = ALL;
    if (this.cur && !this.tracks.has(this.cur)) this.cur = null;
    this.makeOrder();
    if (this.cur) await this.load(this.cur, this.resumeAt);   // 回到上次的歌，但不自動播
    this.render();
  }

  /* ---------------- 清單 ---------------- */
  sortedTracks() { return [...this.tracks.values()].sort((a, b) => (a.order ?? a.addedAt) - (b.order ?? b.addedAt)); }
  idsOf(listId) {
    if (listId === ALL) return this.sortedTracks().map(t => t.id);
    const l = this.lists.get(listId);
    return l ? l.trackIds.filter(id => this.tracks.has(id)) : [];
  }
  listName(id) { return id === ALL ? '全部音樂' : (this.lists.get(id) || {}).name || '?'; }
  makeOrder(keepCur = true) {
    const ids = this.idsOf(this.listId);
    if (!this.shuffle) { this.order = ids; return; }
    const a = ids.filter(id => !(keepCur && id === this.cur));
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    this.order = keepCur && this.cur && ids.includes(this.cur) ? [this.cur, ...a] : a;
  }

  /* ---------------- 播放 ---------------- */
  save() {
    localStorage.setItem('err.music', JSON.stringify({
      vol: this.vol, shuffle: this.shuffle, repeat: this.repeat, listId: this.listId, cur: this.cur,
      t: Math.floor(this.audio.currentTime || 0),
    }));
  }
  get playing() { return !this.audio.paused && !this.audio.ended; }
  applyVol() { this.audio.volume = Math.max(0, Math.min(1, this.vol * this.fade * (this.duck || 1))); }
  fadeTo(target, ms = 400) {
    cancelAnimationFrame(this._fadeRaf);
    const from = this.fade, t0 = performance.now();
    return new Promise(res => {
      const step = () => {
        const k = Math.min(1, (performance.now() - t0) / ms);
        this.fade = from + (target - from) * k;
        this.applyVol();
        if (k < 1) this._fadeRaf = requestAnimationFrame(step); else res();
      };
      step();
    });
  }
  async load(id, at = 0) {
    const tr = this.tracks.get(id);
    if (!tr) return false;
    this.switching = (this.switching || 0) + 1;   // 換歌中：舊歌的「播完」不算數
    try { return await this._load(id, tr, at); } finally { this.switching--; }
  }
  async _load(id, tr, at) {
    const blob = await db.getAudio(id);
    if (!blob) { this.toast(`找不到「${tr.title}」的音樂檔`, true); return false; }
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = URL.createObjectURL(blob);
    this.cur = id;
    this.audio.src = this.url;
    if (at) {
      await new Promise(r => { this.audio.addEventListener('loadedmetadata', r, { once: true }); setTimeout(r, 3000); });
      if (at < (tr.duration || 1e9) - 2) this.audio.currentTime = at;
    }
    this.updateSession();
    this.save();
    this.render();
    return true;
  }
  async play() {
    if (!this.cur) {
      if (!this.order.length) this.makeOrder();
      if (!this.order.length) { this.toast('音樂庫還是空的，先按「＋ 加入音樂」'); this.openPanel(); return; }
      if (!await this.load(this.order[0])) return;
    }
    this.fade = 0; this.applyVol();
    try {
      await this.audio.play();
      this.fadeTo(1, 500);
    } catch (err) {
      if (err.name === 'NotAllowedError') this.toast('瀏覽器要先點一下畫面，才能播放音樂', true);
      else if (err.name !== 'AbortError') console.warn('播放失敗', err);
    }
  }
  async pause() {
    if (this.audio.paused) return;
    await this.fadeTo(0, 300);
    this.audio.pause();
    this.fade = 1; this.applyVol();
    this.save();
  }
  toggle() { return this.playing ? this.pause() : this.play(); }
  async playTrack(id, listId = this.viewId) {
    this.listId = listId;
    this.cur = id;
    this.makeOrder();
    this.switching = (this.switching || 0) + 1;
    try { if (!await this.load(id)) return; } finally { this.switching--; }
    await this.play();
  }
  async playList(listId) {
    this.listId = listId;
    this.cur = null;
    this.makeOrder(false);
    if (!this.order.length) { this.toast(`「${this.listName(listId)}」還沒有歌`, true); return; }
    if (await this.load(this.order[0])) await this.play();
  }
  async next(auto) {
    if (!this.order.length || !this.order.includes(this.cur)) this.makeOrder();
    if (!this.order.length) return;
    let k = this.order.indexOf(this.cur) + 1;
    if (k >= this.order.length) {
      if (auto && this.repeat === 'off') { this.audio.currentTime = 0; this.audio.pause(); this.render(); return; }
      if (this.shuffle) { this.cur = null; this.makeOrder(false); }
      k = 0;
    }
    if (await this.load(this.order[k])) await this.play();
  }
  async prev() {
    if (this.audio.currentTime > 3) { this.audio.currentTime = 0; return; }
    if (!this.order.includes(this.cur)) this.makeOrder();
    if (!this.order.length) return;
    let k = this.order.indexOf(this.cur) - 1;
    if (k < 0) k = this.order.length - 1;
    const was = this.playing;
    if (await this.load(this.order[k]) && was) await this.play();
  }
  setVolume(v) {
    this.vol = Math.max(0, Math.min(1, v));
    this.applyVol();
    this.save();
    document.querySelectorAll('.mp-vol input').forEach(i => { i.value = Math.round(this.vol * 100); });
  }

  bind() {
    const a = this.audio;
    a.addEventListener('ended', () => {
      if (this.switching) return;
      if (this.repeat === 'one') { a.currentTime = 0; a.play(); return; }
      this.next(true);
    });
    a.addEventListener('play', () => this.render());
    a.addEventListener('pause', () => this.render());
    a.addEventListener('error', () => {
      if (!a.src || !this.cur) return;
      const tr = this.tracks.get(this.cur);
      this.toast(`「${tr ? tr.title : ''}」不能播放（瀏覽器不支援這個格式）`, true);
    });
    a.addEventListener('timeupdate', () => {
      this.drawTime();
      const now = Date.now();
      if (now - (this._saved || 0) > 4000) { this._saved = now; this.save(); }
    });
    if ('mediaSession' in navigator) {
      const ms = navigator.mediaSession;
      ms.setActionHandler('play', () => this.play());
      ms.setActionHandler('pause', () => this.pause());
      ms.setActionHandler('nexttrack', () => this.next());
      ms.setActionHandler('previoustrack', () => this.prev());
      try { ms.setActionHandler('seekto', d => { a.currentTime = d.seekTime; }); } catch {}
    }
    window.addEventListener('beforeunload', () => this.save());
  }
  coverUrl(tr) {
    if (!tr || !tr.cover) return '';
    let u = this.covers.get(tr.id);
    if (!u) { u = URL.createObjectURL(tr.cover); this.covers.set(tr.id, u); }
    return u;
  }
  updateSession() {
    if (!('mediaSession' in navigator) || !window.MediaMetadata) return;
    const tr = this.tracks.get(this.cur);
    if (!tr) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: tr.title, artist: tr.artist || '', album: tr.album || '電子書櫃閱覽室',
      artwork: tr.cover ? [{ src: this.coverUrl(tr), sizes: '512x512', type: tr.cover.type }] : [],
    });
  }

  /* ---------------- 匯入 ---------------- */
  async importFiles(files, onStep = () => {}) {
    const added = [], skipped = [];
    let order = Math.max(0, ...[...this.tracks.values()].map(t => t.order ?? 0)) + 1;
    let n = 0;
    for (const f of files) {
      n++;
      onStep(`正在加入音樂「${f.name}」（${n}/${files.length}）`);
      const e = ((/\.([^.]+)$/.exec(f.name) || [])[1] || '').toLowerCase();
      if (NO_EXT[e]) { skipped.push({ name: f.name, reason: `${NO_EXT[e]} 格式瀏覽器不能播放（請先轉成 MP3）` }); continue; }
      if ([...this.tracks.values()].some(t => t.fileName === f.name && t.size === f.size)) { skipped.push({ name: f.name, reason: '已經在音樂庫裡了' }); continue; }
      const dur = await probeDuration(f);
      if (dur === -1 || dur === null) { skipped.push({ name: f.name, reason: dur === -1 ? '瀏覽器不能播放這個檔案' : '讀不出長度（檔案可能損壞）' }); continue; }
      let tag = {};
      try { tag = await readId3(f); } catch {}
      const base = f.name.replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim();
      let title = tag.title, artist = tag.artist || '';
      if (!title) {   // 「歌手 - 歌名」這種檔名
        const m = /^(.+?)\s+-\s+(.+)$/.exec(base);
        if (m && !artist) { artist = m[1].trim(); title = m[2].trim(); } else title = base;
      }
      const tr = {
        id: uid(), title, artist, album: tag.album || '', duration: dur, size: f.size, type: f.type,
        fileName: f.name, addedAt: Date.now(), order: order++, cover: tag.cover || null,
      };
      try {
        await db.addTrackWithAudio(tr, f);
      } catch (err) {
        skipped.push({ name: f.name, reason: /Quota/i.test(String(err)) ? '儲存空間不足' : '存不進去' });
        continue;
      }
      this.tracks.set(tr.id, tr);
      added.push(tr);
    }
    if (added.length) {
      // 正在看某個清單時，加入的歌也放進那個清單
      if (this.viewId !== ALL && this.lists.has(this.viewId)) {
        const l = this.lists.get(this.viewId);
        l.trackIds.push(...added.map(t => t.id));
        await db.putPlaylist(l);
      }
      if (this.listId === this.viewId || this.listId === ALL) this.makeOrder();
    }
    this.render();
    return { added, skipped };
  }

  /* ---------------- 編輯 ---------------- */
  async newList(withTrack) {
    let name = '';
    const ok = await this.dialog({
      title: '新增播放清單',
      html: '<label>清單名稱</label><input type="text" id="plName" maxlength="30" placeholder="例如：專心讀書、睡前故事">',
    });
    if (!ok) return null;
    name = ($('plName').value || '').trim() || `播放清單 ${this.lists.size + 1}`;
    const l = { id: uid(), name, trackIds: withTrack ? [withTrack] : [], created: Date.now() };
    await db.putPlaylist(l);
    this.lists.set(l.id, l);
    if (!withTrack) this.viewId = l.id;
    this.render();
    return l;
  }
  async addToList(listId, trackId) {
    const l = this.lists.get(listId);
    if (!l) return;
    if (l.trackIds.includes(trackId)) { this.toast(`已經在「${l.name}」裡了`); return; }
    l.trackIds.push(trackId);
    await db.putPlaylist(l);
    if (this.listId === listId) this.makeOrder();
    this.toast(`已加入「${l.name}」`);
    this.render();
  }
  async removeFromList(listId, trackId) {
    const l = this.lists.get(listId);
    if (!l) return;
    l.trackIds = l.trackIds.filter(id => id !== trackId);
    await db.putPlaylist(l);
    if (this.listId === listId) this.makeOrder();
    this.render();
  }
  async deleteTrack(id) {
    const tr = this.tracks.get(id);
    const ok = await this.dialog({
      title: '從音樂庫刪除？', okText: '刪除', danger: true,
      html: '<p>「<b></b>」會從音樂庫和所有播放清單移除（電腦裡原本的檔案不受影響）。</p>',
      init: b => { b.querySelector('b').textContent = tr.title; },
    });
    if (!ok) return;
    if (this.cur === id) { this.audio.pause(); this.audio.removeAttribute('src'); this.cur = null; }
    await db.deleteTrack(id);
    this.tracks.delete(id);
    for (const l of this.lists.values()) {
      if (l.trackIds.includes(id)) { l.trackIds = l.trackIds.filter(x => x !== id); await db.putPlaylist(l); }
    }
    this.makeOrder();
    this.save();
    this.render();
  }
  async renameTrack(id) {
    const tr = this.tracks.get(id);
    const ok = await this.dialog({
      title: '修改歌名／歌手',
      html: '<label>歌名</label><input type="text" id="trT"><label>歌手</label><input type="text" id="trA">',
      init: b => { b.querySelector('#trT').value = tr.title; b.querySelector('#trA').value = tr.artist || ''; },
    });
    if (!ok) return;
    tr.title = $('trT').value.trim() || tr.title;
    tr.artist = $('trA').value.trim();
    await db.putTrack(tr);
    if (this.cur === id) this.updateSession();
    this.render();
  }
  async renameList(id) {
    const l = this.lists.get(id);
    const ok = await this.dialog({
      title: '重新命名清單', html: '<label>清單名稱</label><input type="text" id="plName" maxlength="30">',
      init: b => { b.querySelector('input').value = l.name; },
    });
    if (!ok) return;
    l.name = $('plName').value.trim() || l.name;
    await db.putPlaylist(l);
    this.render();
  }
  async deleteList(id) {
    const l = this.lists.get(id);
    const ok = await this.dialog({
      title: '刪除播放清單？', okText: '刪除', danger: true,
      html: '<p>刪除清單「<b></b>」（歌還會留在音樂庫）。</p>',
      init: b => { b.querySelector('b').textContent = l.name; },
    });
    if (!ok) return;
    await db.deletePlaylist(id);
    this.lists.delete(id);
    if (this.viewId === id) this.viewId = ALL;
    if (this.listId === id) { this.listId = ALL; this.makeOrder(); }
    this.render();
  }
  /** 拖曳排序：把 from 移到 to 的前面（to＝null 放到最後） */
  async reorder(fromId, toId) {
    const ids = this.idsOf(this.viewId).filter(id => id !== fromId);
    const k = toId ? ids.indexOf(toId) : ids.length;
    ids.splice(k < 0 ? ids.length : k, 0, fromId);
    if (this.viewId === ALL) {
      ids.forEach((id, i) => { const t = this.tracks.get(id); t.order = i + 1; });
      await Promise.all(ids.map(id => db.putTrack(this.tracks.get(id))));
    } else {
      const l = this.lists.get(this.viewId);
      l.trackIds = ids;
      await db.putPlaylist(l);
    }
    if (this.listId === this.viewId && !this.shuffle) this.makeOrder();
    this.render();
  }

  /* ---------------- 每本書的背景音樂 ---------------- */
  async onBookOpen(book) {
    const m = book && book.music;
    if (!m || !m.auto) return;
    if (m.list !== ALL && !this.lists.has(m.list)) return;
    if (this.listId === m.list && this.playing) return;
    if (!this.idsOf(m.list).length) return;
    await this.playList(m.list);
    if (this.playing) this.toast(`🎵 播放這本書的背景音樂：${this.listName(m.list)}`);
  }

  /* ---------------- 面板 ---------------- */
  get panelOpen() { return !$('musicPanel').classList.contains('hidden'); }
  openPanel() { $('musicPanel').classList.remove('hidden'); this.render(); }
  closePanel() { $('musicPanel').classList.add('hidden'); this.closePop(); }
  togglePanel() { this.panelOpen ? this.closePanel() : this.openPanel(); }

  drawTime() {
    const a = this.audio, tr = this.tracks.get(this.cur);
    const d = isFinite(a.duration) ? a.duration : (tr ? tr.duration : 0);
    const p = $('musicPanel');
    if (!p || p.classList.contains('hidden')) return;
    if (!this._seeking) p.querySelector('.mp-seek').value = d ? Math.round(a.currentTime / d * 1000) : 0;
    p.querySelector('.mp-cur').textContent = fmtTime(a.currentTime);
    p.querySelector('.mp-dur').textContent = fmtTime(d);
  }

  /** 書櫃與閱讀器上方的小播放器 */
  renderMini() {
    const tr = this.tracks.get(this.cur);
    const has = !!tr;
    document.querySelectorAll('.music-mini').forEach(m => {
      m.classList.toggle('has', has);
      m.classList.toggle('playing', this.playing);
      m.querySelector('.mm-play').textContent = this.playing ? '⏸' : '▶';
      m.querySelector('.mm-play').title = this.playing ? '暫停音樂（M）' : '播放音樂（M）';
      const t = m.querySelector('.mm-title');
      t.textContent = has ? tr.title + (tr.artist ? ' － ' + tr.artist : '') : '';
      t.title = t.textContent;
    });
  }

  render() {
    this.renderMini();
    const p = $('musicPanel');
    if (!p || p.classList.contains('hidden')) return;
    const tr = this.tracks.get(this.cur);
    p.querySelector('.mp-art').innerHTML = tr && tr.cover ? `<img src="${this.coverUrl(tr)}" alt="">` : '<span>♪</span>';
    p.querySelector('.mp-t').textContent = tr ? tr.title : '還沒有播放';
    p.querySelector('.mp-a').textContent = tr ? [tr.artist, tr.album].filter(Boolean).join('・') || '　' : '選一首歌開始';
    p.querySelector('[data-act="toggle"]').textContent = this.playing ? '⏸' : '▶';
    p.querySelector('[data-act="shuffle"]').classList.toggle('on', this.shuffle);
    const rp = p.querySelector('[data-act="repeat"]');
    rp.classList.toggle('on', this.repeat !== 'off');
    rp.textContent = this.repeat === 'one' ? '🔂' : '🔁';
    rp.title = { all: '重複：整個清單', one: '重複：這一首', off: '不重複（播完就停）' }[this.repeat];
    p.querySelector('.mp-vol input').value = Math.round(this.vol * 100);
    p.querySelector('.mp-playing-list').textContent = tr ? `正在播：${this.listName(this.listId)}${this.shuffle ? '（隨機）' : ''}` : '';
    this.drawTime();

    const sel = p.querySelector('.mp-sel');
    sel.innerHTML = `<option value="${ALL}">🎵 全部音樂（${this.tracks.size}）</option>` +
      [...this.lists.values()].sort((a, b) => a.created - b.created)
        .map(l => `<option value="${l.id}">📃 ${esc(l.name)}（${this.idsOf(l.id).length}）</option>`).join('');
    sel.value = this.viewId;
    p.querySelector('[data-act="listmenu"]').disabled = this.viewId === ALL;
    p.querySelector('[data-act="playlist"]').disabled = !this.idsOf(this.viewId).length;

    // 這本書的背景音樂
    const book = this.getBook && this.getBook();
    const link = p.querySelector('.mp-link');
    link.classList.toggle('hidden', !book);
    if (book) {
      link.querySelector('span').textContent = `打開《${book.title.slice(0, 18)}》時自動播放「${this.listName(this.viewId)}」`;
      link.querySelector('input').checked = !!(book.music && book.music.auto && book.music.list === this.viewId);
    }

    const ids = this.idsOf(this.viewId);
    const box = p.querySelector('.mp-tracks');
    if (!this.tracks.size) {
      box.innerHTML = '<div class="mp-empty">🎧<p>音樂庫還是空的。</p><p>按下面的「＋ 加入音樂」，或把 MP3 等音樂檔<b>拖進視窗</b>。</p><small>支援 MP3、M4A、AAC、WAV、OGG、OPUS、FLAC</small></div>';
    } else if (!ids.length) {
      box.innerHTML = '<div class="mp-empty">📃<p>這個清單還沒有歌。</p><p>到「全部音樂」，按歌曲右邊的 ⋯ →「加入清單」。</p></div>';
    } else {
      box.innerHTML = ids.map((id, k) => {
        const t = this.tracks.get(id);
        const on = id === this.cur && this.listId === this.viewId;
        return `<div class="mp-row${on ? ' on' : ''}${on && this.playing ? ' playing' : ''}" data-id="${id}" draggable="true">
          <span class="mp-no">${on ? '<i class="eq"><b></b><b></b><b></b></i>' : k + 1}</span>
          <span class="mp-ti"><b>${esc(t.title)}</b><small>${esc(t.artist || '　')}</small></span>
          <span class="mp-len">${fmtTime(t.duration)}</span>
          <button class="mp-more" title="更多">⋯</button></div>`;
      }).join('');
    }
    const total = ids.reduce((s, id) => s + (this.tracks.get(id).duration || 0), 0);
    p.querySelector('.mp-stat').textContent = ids.length ? `${ids.length} 首・${fmtTime(total)}` : '';
  }

  buildPanel() {
    const p = $('musicPanel');
    p.innerHTML = `
      <div class="toc-head"><b>🎵 音樂庫</b><button class="icon-btn" data-act="close" title="關閉">✕</button></div>
      <div class="mp-now">
        <div class="mp-art"></div>
        <div class="mp-meta"><b class="mp-t"></b><small class="mp-a"></small><small class="mp-playing-list"></small></div>
        <div class="mp-bar"><span class="mp-cur">0:00</span><input type="range" class="mp-seek" min="0" max="1000" value="0" aria-label="播放位置"><span class="mp-dur">0:00</span></div>
        <div class="mp-ctrl">
          <button data-act="shuffle" title="隨機播放">🔀</button>
          <button data-act="prev" title="上一首">⏮</button>
          <button data-act="toggle" class="big" title="播放／暫停（M）">▶</button>
          <button data-act="next" title="下一首">⏭</button>
          <button data-act="repeat" title="重複">🔁</button>
        </div>
        <label class="mp-vol" title="音樂音量（翻頁聲在上方另外調）"><span>🎵</span><input type="range" min="0" max="100" aria-label="音樂音量"><small>音樂音量</small></label>
      </div>
      <div class="mp-lists">
        <select class="mp-sel" aria-label="播放清單"></select>
        <button class="icon-btn" data-act="playlist" title="從頭播放這個清單">▶ 播放</button>
        <button class="icon-btn" data-act="newlist" title="新增播放清單">＋ 清單</button>
        <button class="icon-btn" data-act="listmenu" title="清單：重新命名、刪除">⋯</button>
      </div>
      <label class="mp-link hidden"><input type="checkbox"><span></span></label>
      <div class="mp-tracks"></div>
      <div class="mp-foot">
        <button class="btn brass" data-act="add">＋ 加入音樂</button>
        <input type="file" class="mp-file" multiple hidden accept="audio/*,${AUDIO_EXT.map(e => '.' + e).join(',')}">
        <small class="mp-stat"></small>
      </div>`;
    p.addEventListener('click', e => this.onPanelClick(e));
    const seek = p.querySelector('.mp-seek');
    seek.addEventListener('input', () => {
      this._seeking = true;
      const tr = this.tracks.get(this.cur);
      const d = isFinite(this.audio.duration) ? this.audio.duration : (tr ? tr.duration : 0);
      p.querySelector('.mp-cur').textContent = fmtTime(seek.value / 1000 * d);
    });
    seek.addEventListener('change', () => {
      const d = this.audio.duration;
      if (isFinite(d)) this.audio.currentTime = seek.value / 1000 * d;
      this._seeking = false;
    });
    p.querySelector('.mp-vol input').addEventListener('input', e => this.setVolume(e.target.value / 100));
    p.querySelector('.mp-sel').addEventListener('change', e => { this.viewId = e.target.value; this.render(); });
    p.querySelector('.mp-link input').addEventListener('change', async e => {
      const book = this.getBook && this.getBook();
      if (!book) return;
      book.music = e.target.checked ? { list: this.viewId, auto: true } : null;
      await db.updateBook(book.id, { music: book.music });
      this.toast(e.target.checked ? `以後打開這本書會自動播放「${this.listName(this.viewId)}」` : '這本書不再自動播放音樂');
      if (e.target.checked && !this.playing && this.idsOf(this.viewId).length) this.playList(this.viewId);
    });
    p.querySelector('.mp-file').addEventListener('change', e => { const f = [...e.target.files]; e.target.value = ''; this.onImport && this.onImport(f); });
    // 拖曳排序
    const box = p.querySelector('.mp-tracks');
    let dragId = null;
    box.addEventListener('dragstart', e => {
      const r = e.target.closest('.mp-row');
      if (!r) return;
      dragId = r.dataset.id; r.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/x-track', dragId);
    });
    box.addEventListener('dragover', e => {
      if (!dragId) return;
      e.preventDefault();
      box.querySelectorAll('.drop-before').forEach(x => x.classList.remove('drop-before'));
      const r = e.target.closest('.mp-row');
      if (r && r.dataset.id !== dragId) r.classList.add('drop-before');
    });
    box.addEventListener('drop', e => {
      if (!dragId) return;
      e.preventDefault(); e.stopPropagation();
      const r = e.target.closest('.mp-row');
      const to = r ? r.dataset.id : null;
      const from = dragId; dragId = null;
      if (to !== from) this.reorder(from, to); else this.render();
    });
    box.addEventListener('dragend', () => { dragId = null; box.querySelectorAll('.dragging, .drop-before').forEach(x => x.classList.remove('dragging', 'drop-before')); });
    document.addEventListener('pointerdown', e => { if (!e.target.closest('.mp-pop, .mp-more, [data-act="listmenu"]')) this.closePop(); }, true);
    // 小播放器
    document.querySelectorAll('.music-mini').forEach(m => {
      m.querySelector('.mm-open').onclick = () => this.togglePanel();
      m.querySelector('.mm-play').onclick = () => this.toggle();
      m.querySelector('.mm-next').onclick = () => this.next();
      m.querySelector('.mm-title').onclick = () => this.togglePanel();
    });
  }

  onPanelClick(e) {
    const b = e.target.closest('button');
    const row = e.target.closest('.mp-row');
    if (b && b.classList.contains('mp-more') && row) { this.trackMenu(row.dataset.id, b); return; }
    if (row && !b) { this.playTrack(row.dataset.id, this.viewId); return; }
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'close') this.closePanel();
    if (act === 'toggle') this.toggle();
    if (act === 'next') this.next();
    if (act === 'prev') this.prev();
    if (act === 'shuffle') { this.shuffle = !this.shuffle; this.makeOrder(); this.save(); this.render(); this.toast(this.shuffle ? '🔀 隨機播放' : '依照順序播放'); }
    if (act === 'repeat') { this.repeat = { all: 'one', one: 'off', off: 'all' }[this.repeat]; this.save(); this.render(); }
    if (act === 'add') $('musicPanel').querySelector('.mp-file').click();
    if (act === 'newlist') this.newList();
    if (act === 'playlist') this.playList(this.viewId);
    if (act === 'listmenu') this.listMenu(b);
  }
  closePop() { document.querySelectorAll('.mp-pop').forEach(p => p.remove()); }
  popAt(anchor, html) {
    this.closePop();
    const m = document.createElement('div');
    m.className = 'menu mp-pop';
    m.innerHTML = html;
    document.body.appendChild(m);
    const r = anchor.getBoundingClientRect();
    m.style.left = Math.max(8, Math.min(r.right - m.offsetWidth, innerWidth - m.offsetWidth - 8)) + 'px';
    m.style.top = Math.min(r.bottom + 4, innerHeight - m.offsetHeight - 8) + 'px';
    return m;
  }
  trackMenu(id, anchor) {
    const lists = [...this.lists.values()].sort((a, b) => a.created - b.created);
    const inList = this.viewId !== ALL;
    const m = this.popAt(anchor, `
      <div class="mp-pop-h">加入清單</div>
      ${lists.map(l => `<button data-add="${l.id}">📃 ${esc(l.name)}${l.trackIds.includes(id) ? ' ✓' : ''}</button>`).join('')}
      <button data-a="newlist">＋ 新清單…</button>
      <hr>
      ${inList ? '<button data-a="remove">➖ 從這個清單拿掉</button>' : ''}
      <button data-a="rename">✏️ 修改歌名／歌手</button>
      <button data-a="delete" class="danger">🗑 從音樂庫刪除</button>`);
    m.addEventListener('click', async e => {
      const b = e.target.closest('button');
      if (!b) return;
      this.closePop();
      if (b.dataset.add) this.addToList(b.dataset.add, id);
      const a = b.dataset.a;
      if (a === 'newlist') { const l = await this.newList(id); if (l) this.toast(`已加入「${l.name}」`); }
      if (a === 'remove') this.removeFromList(this.viewId, id);
      if (a === 'rename') this.renameTrack(id);
      if (a === 'delete') this.deleteTrack(id);
    });
  }
  listMenu(anchor) {
    if (this.viewId === ALL) return;
    const m = this.popAt(anchor, '<button data-a="rename">✏️ 重新命名清單</button><button data-a="delete" class="danger">🗑 刪除這個清單</button>');
    m.addEventListener('click', e => {
      const a = e.target.closest('button')?.dataset.a;
      this.closePop();
      if (a === 'rename') this.renameList(this.viewId);
      if (a === 'delete') this.deleteList(this.viewId);
    });
  }
}
