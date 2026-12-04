// EPUB 2／3：讀 OPF（書名、作者、封面、spine 順序、翻頁方向）、nav.xhtml／toc.ncx 目錄，
// 把每個章節的 body 清乾淨（拿掉 script、事件、外部樣式），圖片換成 blob 網址
import { FlowBook } from './flow.js';

const XML = 'application/xml';

function dirOf(path) { const i = path.lastIndexOf('/'); return i < 0 ? '' : path.slice(0, i + 1); }

/** 把相對路徑接到 base 後面並整理 ../ 與 ./ */
function resolve(base, href) {
  href = href.split('#')[0];
  try { href = decodeURIComponent(href); } catch {}
  if (/^[a-z]+:/i.test(href)) return href;
  const parts = (href.startsWith('/') ? href.slice(1) : base + href).split('/');
  const out = [];
  for (const p of parts) {
    if (p === '..') out.pop();
    else if (p !== '.' && p !== '') out.push(p);
  }
  return out.join('/');
}

function fileOf(zip, path) {
  return zip.file(path) || zip.file(Object.keys(zip.files).find(n => n.toLowerCase() === path.toLowerCase()) || '\u0000');
}

const firstByTag = (doc, tag) => doc.getElementsByTagNameNS('*', tag)[0] || doc.getElementsByTagName(tag)[0] || null;
const allByTag = (doc, tag) => {
  const a = doc.getElementsByTagNameNS('*', tag);
  return [...(a.length ? a : doc.getElementsByTagName(tag))];
};

const DROP = 'script,style,link,meta,iframe,object,embed,form,input,button,select,textarea,audio,video,noscript';

function sanitize(body, base, urlOf) {
  body.querySelectorAll(DROP).forEach(e => e.remove());
  const ids = [];
  for (const el of body.querySelectorAll('*')) {
    for (const a of [...el.attributes]) {
      const n = a.name.toLowerCase();
      if (n.startsWith('on') || n === 'style' || n === 'class' || n === 'width' && el.tagName.toLowerCase() !== 'svg'
        || n === 'height' && el.tagName.toLowerCase() !== 'svg' || n === 'align') {
        // 只留 svg 的寬高，其他交給閱讀器排版
        if (!(el.closest('svg') && (n === 'width' || n === 'height'))) el.removeAttribute(a.name);
      }
    }
    const tag = el.tagName.toLowerCase();
    if (tag === 'img') {
      const src = el.getAttribute('src');
      if (src) el.setAttribute('src', urlOf(resolve(base, src)) || '');
      el.setAttribute('loading', 'eager');
      el.setAttribute('draggable', 'false');
    } else if (tag === 'image') {   // svg <image xlink:href>
      const href = el.getAttribute('xlink:href') || el.getAttribute('href');
      if (href) {
        const u = urlOf(resolve(base, href)) || '';
        el.setAttribute('href', u);
        el.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', u);
      }
    } else if (tag === 'a') {
      const href = el.getAttribute('href') || '';
      if (/^\s*javascript:/i.test(href)) el.removeAttribute('href');
      else if (href) { el.dataset.href = href; el.removeAttribute('href'); }
    }
    if (el.id) ids.push(el.id);
  }
  return ids;
}

export async function openEpub(blob, prefs = {}) {
  const zip = await window.JSZip.loadAsync(blob);
  const containerFile = fileOf(zip, 'META-INF/container.xml');
  if (!containerFile) throw new Error('不是有效的 EPUB（找不到 container.xml）');
  const container = new DOMParser().parseFromString(await containerFile.async('text'), XML);
  const rootfile = firstByTag(container, 'rootfile');
  const opfPath = rootfile && rootfile.getAttribute('full-path');
  if (!opfPath || !fileOf(zip, opfPath)) throw new Error('EPUB 裡找不到書本資訊（OPF）');
  const opf = new DOMParser().parseFromString(await fileOf(zip, opfPath).async('text'), XML);
  const base = dirOf(opfPath);

  // ---- 書名、作者 ----
  const title = (firstByTag(opf, 'title')?.textContent || '').trim();
  const author = (firstByTag(opf, 'creator')?.textContent || '').trim();

  // ---- manifest ----
  const items = new Map();   // id → {href(完整路徑), type, props}
  const byPath = new Map();
  for (const it of allByTag(opf, 'item')) {
    const rec = {
      id: it.getAttribute('id'),
      path: resolve(base, it.getAttribute('href') || ''),
      type: it.getAttribute('media-type') || '',
      props: it.getAttribute('properties') || '',
    };
    items.set(rec.id, rec);
    byPath.set(rec.path, rec);
  }

  // ---- 資源（圖片等）→ blob 網址 ----
  const urls = new Map();
  for (const rec of items.values()) {
    if (/^image\//.test(rec.type) || /\.(jpe?g|png|gif|webp|svg|bmp)$/i.test(rec.path)) {
      const f = fileOf(zip, rec.path);
      if (!f) continue;
      const data = await f.async('blob');
      urls.set(rec.path, URL.createObjectURL(new Blob([data], { type: rec.type || 'image/jpeg' })));
    }
  }
  const urlOf = p => urls.get(p) || '';

  // ---- 封面 ----
  let coverPath = null;
  for (const rec of items.values()) if (/\bcover-image\b/.test(rec.props)) coverPath = rec.path;
  if (!coverPath) {
    const m = allByTag(opf, 'meta').find(m => m.getAttribute('name') === 'cover');
    const it = m && items.get(m.getAttribute('content'));
    if (it && /^image\//.test(it.type)) coverPath = it.path;
  }
  if (!coverPath) {
    const it = [...items.values()].find(r => /^image\//.test(r.type) && /cover/i.test(r.id + r.path));
    if (it) coverPath = it.path;
  }

  // ---- spine 與翻頁方向 ----
  const spineEl = firstByTag(opf, 'spine');
  const ppd = spineEl && spineEl.getAttribute('page-progression-direction');
  const spine = allByTag(opf, 'itemref')
    .filter(r => r.getAttribute('linear') !== 'no')
    .map(r => items.get(r.getAttribute('idref')))
    .filter(r => r && /html|xml/.test(r.type));
  if (!spine.length) throw new Error('EPUB 沒有可閱讀的章節');

  // ---- 直排偵測：書的 CSS 有 vertical-rl ----
  let cssVertical = false;
  for (const rec of items.values()) {
    if (rec.type === 'text/css') {
      const f = fileOf(zip, rec.path);
      if (f && /writing-mode\s*:\s*(vertical-rl|tb-rl)/i.test(await f.async('text'))) { cssVertical = true; break; }
    }
  }

  // ---- 章節 ----
  const chapters = [];
  const pathToCh = new Map();
  for (const rec of spine) {
    const f = fileOf(zip, rec.path);
    if (!f) continue;
    const text = await f.async('text');
    if (!cssVertical && /writing-mode\s*:\s*(vertical-rl|tb-rl)/i.test(text)) cssVertical = true;
    let doc = new DOMParser().parseFromString(text, 'application/xhtml+xml');
    if (doc.getElementsByTagName('parsererror').length) doc = new DOMParser().parseFromString(text, 'text/html');
    const body = doc.body || firstByTag(doc, 'body');
    if (!body) continue;
    sanitize(body, dirOf(rec.path), urlOf);
    const heading = body.querySelector('h1,h2,h3');
    pathToCh.set(rec.path, chapters.length);
    chapters.push({
      title: (heading ? heading.textContent : (firstByTag(doc, 'title')?.textContent || '')).trim().slice(0, 60),
      html: new XMLSerializer().serializeToString(body).replace(/^<body[^>]*>|<\/body>$/g, '')
        .replace(/ xmlns(:\w+)?="[^"]*"/g, ''),
    });
  }

  // ---- 目錄：EPUB3 nav 優先，否則 EPUB2 ncx ----
  const toc = [];
  const navItem = [...items.values()].find(r => /\bnav\b/.test(r.props));
  const addEntry = (label, href, baseDir, level) => {
    if (!href) return;
    const path = resolve(baseDir, href);
    const frag = href.includes('#') ? href.split('#')[1] : '';
    const ch = pathToCh.get(path);
    if (ch == null) return;
    toc.push({ title: label.trim().replace(/\s+/g, ' ').slice(0, 80) || `第 ${ch + 1} 章`, ch, frag, level });
  };
  if (navItem && fileOf(zip, navItem.path)) {
    const nav = new DOMParser().parseFromString(await fileOf(zip, navItem.path).async('text'), 'application/xhtml+xml');
    const tocNav = allByTag(nav, 'nav').find(n => /toc/.test(n.getAttribute('epub:type') || n.getAttributeNS('http://www.idpf.org/2007/ops', 'type') || '')) || allByTag(nav, 'nav')[0];
    const walk = (ol, level) => {
      for (const li of [...ol.children].filter(c => c.localName === 'li')) {
        const a = [...li.children].find(c => c.localName === 'a' || c.localName === 'span');
        if (a) addEntry(a.textContent, a.getAttribute('href'), dirOf(navItem.path), level);
        const sub = [...li.children].find(c => c.localName === 'ol');
        if (sub) walk(sub, level + 1);
      }
    };
    const ol = tocNav && [...tocNav.getElementsByTagNameNS('*', 'ol')][0];
    if (ol) walk(ol, 0);
  }
  if (!toc.length) {
    const ncxId = spineEl && spineEl.getAttribute('toc');
    const ncxItem = (ncxId && items.get(ncxId)) || [...items.values()].find(r => r.type === 'application/x-dtbncx+xml');
    if (ncxItem && fileOf(zip, ncxItem.path)) {
      const ncx = new DOMParser().parseFromString(await fileOf(zip, ncxItem.path).async('text'), XML);
      const walk = (parent, level) => {
        for (const np of [...parent.children].filter(c => c.localName === 'navPoint')) {
          const label = [...np.children].find(c => c.localName === 'navLabel');
          const content = [...np.children].find(c => c.localName === 'content');
          addEntry(label ? label.textContent : '', content && content.getAttribute('src'), dirOf(ncxItem.path), level);
          walk(np, level + 1);
        }
      };
      const navMap = firstByTag(ncx, 'navMap');
      if (navMap) walk(navMap, 0);
    }
  }
  if (!toc.length) chapters.forEach((c, i) => { if (c.title) toc.push({ title: c.title, ch: i, level: 0 }); });

  const vertical = prefs.vertical != null ? prefs.vertical : cssVertical;
  const rtl = prefs.rtl != null ? prefs.rtl : (ppd === 'rtl' || vertical);

  const book = new FlowBook({
    chapters, toc, vertical, rtl, title, author,
    onDestroy: () => { urls.forEach(u => URL.revokeObjectURL(u)); urls.clear(); },
  });
  book.defaultVertical = cssVertical;
  book.defaultRtl = ppd === 'rtl' || cssVertical;
  if (coverPath && urls.get(coverPath)) book.coverUrl = urls.get(coverPath);
  return book;
}
