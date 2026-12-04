// P5 匯出：這一頁存成圖片、註記整理成文件（網頁／Markdown）、整本 PDF 加上手寫
// 畫註記用 canvas 自己畫（drawLayer），不靠畫面截圖：沒在畫面上的頁也能匯出
import { db } from './db.js';
import { strokeD, arrowHead, TEXT_FONTS, NOTE, describeTag } from './annotate.js';
import { downloadBlob } from './backup.js';

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const safeName = s => String(s).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim().slice(0, 60) || '書';
const toBlob = (cv, type = 'image/png', q) => new Promise((res, rej) => cv.toBlob(b => (b ? res(b) : rej(new Error('圖片產生失敗'))), type, q));

/* ================= 畫註記 ================= */
function wrapLines(ctx, text, maxW) {
  const out = [];
  for (const para of String(text).split('\n')) {
    if (!para) { out.push(''); continue; }
    const toks = para.match(/[A-Za-z0-9’'\-_.,!?;:]+|\s+|./gu) || [];
    let line = '';
    for (let tok of toks) {
      if (ctx.measureText(line + tok).width <= maxW || !line) {
        if (!line && /^\s+$/.test(tok) && out.length) continue;
        // 單一個字串就超過一行（很長的英文）：拆成一個一個字
        if (!line && ctx.measureText(tok).width > maxW) {
          for (const ch of tok) {
            if (ctx.measureText(line + ch).width > maxW && line) { out.push(line); line = ''; }
            line += ch;
          }
          continue;
        }
        line += tok;
      } else {
        out.push(line.replace(/\s+$/, ''));
        line = /^\s+$/.test(tok) ? '' : tok;
      }
    }
    out.push(line);
  }
  return out;
}

/** 把一頁的註記畫到 ctx 上；s＝每個單位幾個像素（頁寬 1000 單位） */
export function drawLayer(ctx, items, s, { notes = true } = {}) {
  ctx.save();
  ctx.scale(s, s);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // 螢光筆：半透明、色彩相乘（和畫面一樣，字還看得到）
  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  ctx.globalAlpha = 0.5;
  for (const it of items) {
    if (it.t !== 'ink' || it.tool !== 'hl') continue;
    ctx.strokeStyle = it.c; ctx.lineWidth = it.w;
    ctx.stroke(new Path2D(strokeD(it.pts)));
  }
  ctx.restore();
  for (const it of items) {
    if (it.t === 'ink' && it.tool !== 'hl') {
      ctx.strokeStyle = it.c; ctx.lineWidth = it.w;
      ctx.stroke(new Path2D(strokeD(it.pts)));
    } else if (it.t === 'shape') {
      const { x1, y1, x2, y2 } = it;
      ctx.strokeStyle = it.c; ctx.lineWidth = it.w;
      ctx.beginPath();
      if (it.s === 'line') { ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); }
      else if (it.s === 'arrow') {
        const [h1, h2] = arrowHead(it);
        ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
        ctx.moveTo(h1[0], h1[1]); ctx.lineTo(x2, y2); ctx.lineTo(h2[0], h2[1]);
      } else if (it.s === 'rect') ctx.roundRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1), 3);
      else ctx.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  for (const it of items) {
    if (it.t !== 'text' || !it.text) continue;
    const f = (TEXT_FONTS[it.font] || TEXT_FONTS.sans).css;
    const size = it.size;
    ctx.font = `${size}px ${f}`;
    ctx.fillStyle = it.c;
    ctx.textBaseline = 'middle';
    const lines = wrapLines(ctx, it.text, Math.max(size, 1000 - it.x - size * 0.4));
    lines.forEach((ln, k) => ctx.fillText(ln, it.x + size * 0.2, it.y + size * 0.1 + size * 1.3 * (k + 0.5)));
  }
  if (notes) for (const it of items) {
    if (it.t !== 'note') continue;
    const x = it.x, y = it.y, w = NOTE;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 4; ctx.shadowOffsetX = 1; ctx.shadowOffsetY = 2;
    ctx.fillStyle = it.c;
    ctx.beginPath();
    ctx.roundRect(x, y, w, w, [2, 2, w * 0.3, 2]);
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = 'rgba(0,0,0,.28)';
    for (let k = 0; k < 3; k++) ctx.fillRect(x + w * 0.2, y + w * (0.3 + k * 0.13), w * 0.6, w * 0.045);
  }
  ctx.restore();
}

/* ================= 一頁 → 圖片 ================= */
async function toDataUrl(url) {
  const b = await (await fetch(url)).blob();
  return new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(b); });
}
let cssCache = null;
function pageCss() {
  if (cssCache) return cssCache;
  let css = '';
  for (const sh of document.styleSheets) { try { for (const r of sh.cssRules) css += r.cssText + '\n'; } catch {} }
  return (cssCache = css);
}

/** 文字書的一頁：用 SVG foreignObject 把排好的頁面畫成圖（劃重點、頁首頁碼都在） */
async function flowPageCanvas(r, i, W, Hpx) {
  const src = r.src, g = src.g;
  const el = document.createElement('div');
  el.className = 'text-page';
  el.style.cssText = `position:relative;width:${g.w}px;height:${Math.ceil(g.h)}px;overflow:hidden;`;
  src.fillPage(i, el, 1);
  r.anno.applyHighlights(i, el);
  for (const img of el.querySelectorAll('img')) if (img.src && !img.src.startsWith('data:')) { try { img.src = await toDataUrl(img.src); } catch {} }
  for (const im of el.querySelectorAll('image')) {
    const h = im.getAttribute('href') || im.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
    if (h && !h.startsWith('data:')) { try { im.setAttribute('href', await toDataUrl(h)); } catch {} }
  }
  const root = getComputedStyle(document.documentElement);
  let vars = '';
  for (const p of root) if (p.startsWith('--')) vars += `${p}:${root.getPropertyValue(p)};`;
  const wrap = document.createElement('div');
  wrap.setAttribute('style', `${vars}width:${g.w}px;height:${g.h}px;transform:scale(${W / g.w});transform-origin:0 0;position:relative;overflow:hidden;background:var(--paper, #fbf6ec);`);
  const st = document.createElement('style');
  st.textContent = pageCss();
  wrap.append(st, el);
  const xml = new XMLSerializer().serializeToString(wrap);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${Hpx}"><foreignObject x="0" y="0" width="${W}" height="${Hpx}">${xml}</foreignObject></svg>`;
  const img = new Image();
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  await img.decode();
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = Hpx;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = root.getPropertyValue('--paper') || '#fbf6ec';
  ctx.fillRect(0, 0, W, Hpx);
  ctx.drawImage(img, 0, 0);
  return cv;
}

/** 第 i 頁（含註記）畫成寬 W 像素的 canvas */
export async function renderPageImage(r, i, W) {
  const H = r.anno.H();
  const Hpx = Math.round(W * H / 1000);
  const cv = r.isFlow ? await flowPageCanvas(r, i, W, Hpx) : await r.src.renderToCanvas(i, W, Hpx);
  const L = r.anno.layers.get(r.anno.keyFor(i));
  if (L && L.items.length) drawLayer(cv.getContext('2d'), L.items, W / 1000);
  return cv;
}

export async function savePageImage(r, pages, toast) {
  const W = r.isFlow ? 1200 : Math.min(2400, Math.max(1200, Math.round(r.pw * 2)));
  const cvs = [];
  for (const i of pages) cvs.push(await renderPageImage(r, i, W));
  let out = cvs[0];
  if (cvs.length > 1) {
    out = document.createElement('canvas');
    out.width = cvs.reduce((s, c) => s + c.width, 0);
    out.height = Math.max(...cvs.map(c => c.height));
    const ctx = out.getContext('2d');
    let x = 0;
    for (const c of cvs) { ctx.drawImage(c, x, 0); x += c.width; }
  }
  let blob;
  try { blob = await toBlob(out); }
  catch (err) { toast('這個瀏覽器不能把這種頁面存成圖片（建議用 Chrome 或 Edge）', true, 7000); return null; }
  const label = pages.length > 1 ? `第${pages[0] + 1}-${pages[pages.length - 1] + 1}頁` : `第${pages[0] + 1}頁`;
  const name = `${safeName(r.book.title)}_${label}.png`;
  downloadBlob(blob, name);
  toast(`🖼 已存成圖片：${name}`);
  return { name, w: out.width, h: out.height, size: blob.size };
}

/* ================= 註記整理 ================= */
async function collect(r) {
  const a = r.anno, tag = a.tag();
  const tabs = [...a.tabs.values()].map(t => ({ page: a.tabPage(t), label: t.label, c: t.c })).sort((x, y) => x.page - y.page);
  let hls = [];
  if (r.isFlow && a.hls.size) {
    const arr = [...a.hls.values()].sort((x, y) => x.ch - y.ch || x.s - y.s);
    const pages = await r.src.pagesOfOffsets(arr.map(h => ({ ch: h.ch, off: h.s })));
    hls = arr.map((h, k) => ({ page: pages[k], text: h.text, note: h.note, c: h.c, ch: r.src.chapters[h.ch] ? r.src.chapters[h.ch].title : '' }));
  }
  const notes = [], texts = [], ink = [];
  const other = new Map();
  for (const L of [...a.layers.values()].sort((x, y) => x.page - y.page)) {
    if (!L.items.length) continue;
    if (L.tag !== tag) { if (L.tag !== 'fixed') other.set(L.tag, (other.get(L.tag) || 0) + 1); continue; }
    let drawn = 0;
    for (const it of L.items) {
      if (it.t === 'note') notes.push({ page: L.page, text: it.text, c: it.c });
      else if (it.t === 'text') { if (it.text) texts.push({ page: L.page, text: it.text }); drawn++; }
      else drawn++;
    }
    if (drawn) ink.push(L.page);
  }
  return { tabs, hls, notes, texts, ink, other };
}

const pg = p => `第 ${p + 1} 頁`;
function toMarkdown(book, d, when) {
  const L = [`# 《${book.title}》註記整理`, ''];
  if (book.author) L.push(`- 作者：${book.author}`);
  L.push(`- 匯出時間：${when}`, '');
  const quote = s => String(s).split('\n').map(x => '> ' + x).join('\n');
  if (d.tabs.length) { L.push('## 🔖 索引標籤', ''); for (const t of d.tabs) L.push(`- ${pg(t.page)}：${t.label}`); L.push(''); }
  if (d.hls.length) {
    L.push('## 🖍 劃重點', '');
    for (const h of d.hls) { L.push(quote(h.text), '', `　— ${pg(h.page)}${h.ch ? '・' + h.ch : ''}`); if (h.note) L.push('', `　📝 ${h.note}`); L.push(''); }
  }
  if (d.notes.length) { L.push('## 📝 便利貼', ''); for (const n of d.notes) L.push(`- ${pg(n.page)}：${(n.text || '（空白）').replace(/\n/g, ' ')}`); L.push(''); }
  if (d.texts.length) { L.push('## T 文字框', ''); for (const t of d.texts) L.push(`- ${pg(t.page)}：${t.text.replace(/\n/g, ' ')}`); L.push(''); }
  if (d.ink.length) { L.push('## ✏️ 有手寫的頁', '', d.ink.map(p => p + 1).join('、'), ''); }
  for (const [t, n] of d.other) L.push(`（另有 ${n} 頁手寫是在「${describeTag(t)}」的排版畫的，換到那個排版才看得到）`, '');
  L.push('---', '由「電子書櫃閱覽室」匯出');
  return L.join('\n');
}

function toHtml(book, d, when, thumbs) {
  const sec = (id, title, n, body) => n ? `<section id="${id}"><h2>${title}<small>${n}</small></h2>${body}</section>` : '';
  const dot = c => `<i class="dot" style="background:${esc(c)}"></i>`;
  const body = [
    sec('tabs', '🔖 索引標籤', d.tabs.length, `<ul class="list">${d.tabs.map(t => `<li>${dot(t.c)}<b>${esc(t.label)}</b><span class="pg">${pg(t.page)}</span></li>`).join('')}</ul>`),
    sec('hls', '🖍 劃重點', d.hls.length, d.hls.map(h => `<blockquote style="--c:${esc(h.c)}"><p>${esc(h.text)}</p><footer>${pg(h.page)}${h.ch ? '・' + esc(h.ch) : ''}</footer>${h.note ? `<div class="note">📝 ${esc(h.note)}</div>` : ''}</blockquote>`).join('')),
    sec('notes', '📝 便利貼', d.notes.length, `<ul class="list">${d.notes.map(n => `<li>${dot(n.c)}<span class="txt">${esc(n.text || '（空白）')}</span><span class="pg">${pg(n.page)}</span></li>`).join('')}</ul>`),
    sec('texts', 'T 文字框', d.texts.length, `<ul class="list">${d.texts.map(t => `<li><span class="txt">${esc(t.text)}</span><span class="pg">${pg(t.page)}</span></li>`).join('')}</ul>`),
    sec('ink', '✏️ 有手寫的頁', d.ink.length, thumbs.length
      ? `<div class="thumbs">${thumbs.map(t => `<figure><img src="${t.src}" alt=""><figcaption>${pg(t.page)}</figcaption></figure>`).join('')}</div>${d.ink.length > thumbs.length ? `<p class="hint">（只放前 ${thumbs.length} 頁的縮圖；共 ${d.ink.length} 頁：${d.ink.map(p => p + 1).join('、')}）</p>` : ''}`
      : `<p>${d.ink.map(p => p + 1).join('、')}</p>`),
    [...d.other].map(([t, n]) => `<p class="hint">另有 ${n} 頁手寫是在「${esc(describeTag(t))}」的排版畫的，換到那個排版才看得到。</p>`).join(''),
  ].join('');
  const empty = !d.tabs.length && !d.hls.length && !d.notes.length && !d.texts.length && !d.ink.length;
  return `<!DOCTYPE html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>《${esc(book.title)}》註記整理</title>
<style>
body { font-family: "Microsoft JhengHei", "PingFang TC", "Noto Sans TC", sans-serif; color: #2b2520; background: #f4efe6; margin: 0; line-height: 1.7; }
main { max-width: 820px; margin: 0 auto; padding: 36px 28px 60px; background: #fffdf8; min-height: 100vh; box-shadow: 0 0 30px rgba(0,0,0,.08); }
h1 { font-family: "Noto Serif TC", "PMingLiU", serif; font-size: 28px; margin: 0 0 6px; }
.meta { color: #8a7a66; font-size: 14px; margin-bottom: 26px; }
.tools { float: right; } .tools button { font: inherit; font-size: 14px; padding: 6px 14px; border-radius: 8px; border: 1px solid #c9b79c; background: #fff; cursor: pointer; }
h2 { font-size: 19px; border-bottom: 2px solid #e8dcc8; padding-bottom: 4px; margin: 30px 0 12px; }
h2 small { font-size: 13px; color: #9b8d7a; margin-left: 8px; font-weight: normal; }
.list { list-style: none; padding: 0; margin: 0; }
.list li { display: flex; gap: 10px; align-items: baseline; padding: 6px 2px; border-bottom: 1px dashed #eadfcd; }
.list .txt { flex: 1; white-space: pre-wrap; } .list b { flex: 1; }
.pg { color: #9b8d7a; font-size: 13px; white-space: nowrap; margin-left: auto; }
.dot { width: 11px; height: 11px; border-radius: 50%; flex: none; display: inline-block; transform: translateY(1px); }
blockquote { margin: 0 0 14px; padding: 10px 14px; border-left: 6px solid var(--c); background: color-mix(in srgb, var(--c) 18%, #fff); border-radius: 0 8px 8px 0; break-inside: avoid; }
blockquote p { margin: 0; font-family: "Noto Serif TC", "PMingLiU", serif; white-space: pre-wrap; }
blockquote footer { color: #8a7a66; font-size: 13px; margin-top: 4px; }
.note { margin-top: 6px; padding: 6px 10px; background: #fff8d6; border-radius: 6px; font-size: 14.5px; white-space: pre-wrap; }
.thumbs { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 16px; }
figure { margin: 0; break-inside: avoid; } figure img { width: 100%; border: 1px solid #e0d4c0; box-shadow: 0 2px 8px rgba(0,0,0,.12); }
figcaption { text-align: center; font-size: 13px; color: #8a7a66; }
.hint { color: #9b8d7a; font-size: 13.5px; }
.empty { text-align: center; color: #9b8d7a; padding: 60px 0; }
footer.end { margin-top: 40px; text-align: center; color: #b3a48f; font-size: 12px; }
@media print { body { background: #fff; } main { box-shadow: none; padding: 0; max-width: none; } .tools { display: none; } h2 { break-after: avoid; } }
</style></head><body><main>
<div class="tools"><button onclick="print()">🖨 列印／存成 PDF</button></div>
<h1>《${esc(book.title)}》註記整理</h1>
<div class="meta">${book.author ? esc(book.author) + '　・　' : ''}匯出時間：${esc(when)}</div>
${empty ? '<p class="empty">這本書還沒有註記。</p>' : body}
<footer class="end">由「電子書櫃閱覽室」匯出</footer>
</main></body></html>`;
}

export async function exportNotes(r, { format = 'html', thumbs = true } = {}, toast, busy) {
  const b = busy ? busy('正在整理註記…') : null;
  try {
    const d = await collect(r);
    const when = new Date().toLocaleString('zh-TW');
    let blob, name;
    if (format === 'md') {
      blob = new Blob(['﻿' + toMarkdown(r.book, d, when)], { type: 'text/markdown;charset=utf-8' });
      name = `${safeName(r.book.title)}_註記.md`;
    } else {
      const pics = [];
      if (thumbs) {
        for (const p of d.ink.slice(0, 60)) {
          b && b.set(`正在畫手寫頁縮圖（${pics.length + 1}/${Math.min(60, d.ink.length)}）…`);
          try { pics.push({ page: p, src: (await renderPageImage(r, p, 520)).toDataURL('image/jpeg', 0.84) }); }
          catch (err) { console.warn('縮圖失敗', p + 1, err); }
        }
      }
      blob = new Blob([toHtml(r.book, d, when, pics)], { type: 'text/html;charset=utf-8' });
      name = `${safeName(r.book.title)}_註記.html`;
    }
    downloadBlob(blob, name);
    toast(`📄 已匯出註記：${name}`);
    return { name, size: blob.size, counts: { tabs: d.tabs.length, hls: d.hls.length, notes: d.notes.length, texts: d.texts.length, ink: d.ink.length } };
  } finally {
    b && b.done();
  }
}

/* ================= 整本 PDF 加上手寫 ================= */
function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res; s.onerror = () => rej(new Error('載入 ' + src + ' 失敗'));
    document.head.appendChild(s);
  });
}
function rgb(hex) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex || '') || [0, 'ff', 'e0', '66'];
  return [1, 2, 3].map(k => parseInt(m[k], 16) / 255);
}
/** 把畫面方向的圖轉回 PDF 頁面原本的方向（頁面有 /Rotate 時） */
function unrotate(cv, rot) {
  rot = ((rot % 360) + 360) % 360;
  if (!rot) return cv;
  const u = document.createElement('canvas');
  const side = rot === 90 || rot === 270;
  u.width = side ? cv.height : cv.width;
  u.height = side ? cv.width : cv.height;
  const c = u.getContext('2d');
  if (rot === 90) { c.translate(0, cv.width); c.rotate(-Math.PI / 2); }
  else if (rot === 180) { c.translate(cv.width, cv.height); c.rotate(Math.PI); }
  else { c.translate(cv.height, 0); c.rotate(Math.PI / 2); }
  c.drawImage(cv, 0, 0);
  return u;
}

export async function exportPdfWithInk(r, toast, busy) {
  if (r.book.format !== 'pdf') return null;
  const b = busy('正在準備 PDF…');
  try {
    if (!window.PDFLib) await loadScript(new URL('../vendor/pdf-lib/pdf-lib.min.js', import.meta.url).href);
    const { PDFDocument, PDFName, PDFHexString, PDFNumber } = window.PDFLib;
    const bytes = await (await db.getFile(r.book.id)).arrayBuffer();
    let doc;
    try { doc = await PDFDocument.load(bytes, { updateMetadata: false }); }
    catch (err) {
      if (/encrypt/i.test(err.message)) { toast('這個 PDF 有加密保護，不能加上手寫', true, 7000); return null; }
      throw err;
    }
    const a = r.anno;
    const H = a.H(), ratio = 1000 / H;
    const pages = doc.getPages();
    const layers = [...a.layers.values()].filter(L => L.tag === 'fixed' && L.items.length && L.page < pages.length).sort((x, y) => x.page - y.page);
    let nInk = 0, nNotes = 0;
    for (const L of layers) {
      b.set(`正在把手寫加進第 ${L.page + 1} 頁…`);
      const info = await r.src.pageInfo(L.page);
      const { vw, vh } = info;
      // 閱讀器的頁面框（書的比例）裡，這一頁置中放：算出頁面在框裡的位置
      let bw, ox = 0, oy = 0;
      if (vw / vh > ratio) { bw = vw; oy = (vw / ratio - vh) / 2; } else { bw = vh * ratio; ox = (bw - vw) / 2; }
      const u = bw / 1000;   // 1 單位＝幾點
      const page = pages[L.page];
      const drawn = L.items.filter(it => it.t !== 'note');
      if (drawn.length) {
        const k = Math.min(2.5, 3000 / Math.max(vw, vh));
        const cv = document.createElement('canvas');
        cv.width = Math.round(vw * k); cv.height = Math.round(vh * k);
        const ctx = cv.getContext('2d');
        ctx.translate(-ox * k, -oy * k);
        drawLayer(ctx, drawn, u * k, { notes: false });
        const png = await doc.embedPng(new Uint8Array(await (await toBlob(unrotate(cv, info.rotate))).arrayBuffer()));
        const cs = [info.toPdf(0, 0), info.toPdf(vw, 0), info.toPdf(0, vh), info.toPdf(vw, vh)];
        const xs = cs.map(c => c[0]), ys = cs.map(c => c[1]);
        page.drawImage(png, { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) });
        nInk++;
      }
      // 便利貼 → PDF 註解（Acrobat、Edge 點一下就能看內容）
      for (const it of L.items) {
        if (it.t !== 'note') continue;
        const [X, Y] = info.toPdf(it.x * u - ox, it.y * u - oy);
        const s = Math.max(14, NOTE * u * 0.75);
        const annot = doc.context.obj({
          Type: 'Annot', Subtype: 'Text', Rect: [X, Y - s, X + s, Y], F: 4, Name: 'Comment', Open: false,
          Contents: PDFHexString.fromText(it.text || ''), T: PDFHexString.fromText('電子書櫃閱覽室'), C: rgb(it.c),
        });
        page.node.addAnnot(doc.context.register(annot));
        nNotes++;
      }
    }
    // 索引標籤 → PDF 書籤
    const tabs = [...a.tabs.values()].map(t => ({ ...t, p: a.tabPage(t) })).filter(t => t.p < pages.length).sort((x, y) => x.p - y.p);
    if (tabs.length) {
      const ctx = doc.context;
      const top = ctx.nextRef();
      const refs = tabs.map(() => ctx.nextRef());
      tabs.forEach((t, k) => {
        const o = { Title: PDFHexString.fromText(t.label), Parent: top, Dest: [pages[t.p].ref, 'XYZ', null, null, null] };
        if (k) o.Prev = refs[k - 1];
        if (k < tabs.length - 1) o.Next = refs[k + 1];
        ctx.assign(refs[k], ctx.obj(o));
      });
      const topObj = { Title: PDFHexString.fromText('🔖 我的索引標籤'), First: refs[0], Last: refs[refs.length - 1], Count: tabs.length };
      const outlines = doc.catalog.lookup(PDFName.of('Outlines'));
      if (outlines && outlines.get(PDFName.of('First'))) {
        const lastRef = outlines.get(PDFName.of('Last'));
        topObj.Parent = doc.catalog.get(PDFName.of('Outlines'));
        topObj.Prev = lastRef;
        doc.context.lookup(lastRef).set(PDFName.of('Next'), top);
        outlines.set(PDFName.of('Last'), top);
        const cnt = outlines.get(PDFName.of('Count'));
        outlines.set(PDFName.of('Count'), PDFNumber.of((cnt ? Math.abs(cnt.asNumber()) : 0) + 1));
      } else {
        const oRef = ctx.nextRef();
        ctx.assign(oRef, ctx.obj({ Type: 'Outlines', First: top, Last: top, Count: 1 }));
        doc.catalog.set(PDFName.of('Outlines'), oRef);
        topObj.Parent = oRef;
      }
      ctx.assign(top, ctx.obj(topObj));
    }
    if (!nInk && !nNotes && !tabs.length) { toast('這本 PDF 還沒有手寫、便利貼或索引標籤', true); return null; }
    b.set('正在存檔…');
    const out = await doc.save();
    const name = `${safeName(r.book.title)}_含註記.pdf`;
    downloadBlob(new Blob([out], { type: 'application/pdf' }), name);
    toast(`📕 已匯出：${name}（手寫 ${nInk} 頁、便利貼 ${nNotes} 張、書籤 ${tabs.length} 個）`, false, 7000);
    return { name, size: out.length, ink: nInk, notes: nNotes, tabs: tabs.length };
  } catch (err) {
    console.error(err);
    toast('匯出 PDF 失敗：' + (err.message || err), true, 8000);
    return null;
  } finally {
    b.done();
  }
}

/* ================= 匯出選單 ================= */
export function openExportMenu(r, anchor, { toast, dialog, busy }) {
  document.querySelectorAll('.menu').forEach(m => m.remove());
  const vis = r.visiblePages();
  const m = document.createElement('div');
  m.className = 'menu export-menu';
  const pageBtns = vis.length > 1
    ? vis.map(p => `<button data-img="${p}">🖼 第 ${p + 1} 頁存成圖片</button>`).join('') + `<button data-img="${vis.join(',')}">🖼 這兩頁合成一張圖片</button>`
    : `<button data-img="${vis[0]}">🖼 這一頁存成圖片</button>`;
  const isPdf = r.book.format === 'pdf';
  m.innerHTML = `${pageBtns}<hr><button data-a="notes">📄 註記整理成文件…</button>
    <button data-a="pdf"${isPdf ? '' : ' disabled title="只有 PDF 書可以用"'}>📕 整本 PDF 加上手寫${isPdf ? '' : '（只限 PDF）'}</button>`;
  document.body.appendChild(m);
  const rc = anchor.getBoundingClientRect();
  m.style.left = Math.max(8, Math.min(rc.left, innerWidth - m.offsetWidth - 8)) + 'px';
  m.style.top = rc.bottom + 4 + 'px';
  m.addEventListener('click', async e => {
    const bt = e.target.closest('button');
    if (!bt || bt.disabled) return;
    m.remove();
    if (bt.dataset.img) {
      const bz = busy('正在存成圖片…');
      try { await savePageImage(r, bt.dataset.img.split(',').map(Number), toast); }
      catch (err) { console.error(err); toast('存圖片失敗：' + err.message, true); }
      finally { bz.done(); }
    }
    if (bt.dataset.a === 'pdf') exportPdfWithInk(r, toast, busy);
    if (bt.dataset.a === 'notes') {
      const ok = await dialog({
        title: '📄 註記整理成文件',
        okText: '匯出',
        html: `<div class="bk-dlg">
          <label class="bk-opt"><input type="radio" name="exFmt" value="html" checked><span><b>網頁（.html）</b><small>用瀏覽器打開，可以「列印／存成 PDF」。有顏色、手寫頁縮圖。</small></span></label>
          <label class="bk-sub"><input type="checkbox" id="exThumbs" checked> 放入有手寫的頁面縮圖</label>
          <label class="bk-opt"><input type="radio" name="exFmt" value="md"><span><b>純文字（Markdown .md）</b><small>只有文字：索引標籤、劃重點、筆記、便利貼。適合貼到筆記軟體、Notion、區網筆記本。</small></span></label></div>`,
        init: body => body.addEventListener('change', () => { body.querySelector('#exThumbs').disabled = body.querySelector('[name=exFmt]:checked').value !== 'html'; }),
      });
      if (!ok) return;
      const format = document.querySelector('[name=exFmt]:checked').value;
      exportNotes(r, { format, thumbs: document.getElementById('exThumbs').checked }, toast, busy).catch(err => { console.error(err); toast('匯出失敗：' + err.message, true); });
    }
  });
}
