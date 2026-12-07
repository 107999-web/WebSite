// 資料夾書（v0.13）：選一個主資料夾 A → A 底下每個子資料夾 B 是一章，B 裡的圖片一張一頁
// - A 裡直接放的圖片＝最前面的「（未分章）」；B 底下更深的資料夾照「B／C」的順序併在 B 這一章；沒有圖片的資料夾跳過
// - 打包成不壓縮的 ZIP（圖片本來就壓縮過）＋ ebook-folder.json（章節、頁序），當成漫畫書存進書櫃
// - 書的選單「重新讀取資料夾」：重新選同一個 A，用「圖片的路徑」對回原本的頁，註記、讀到哪、閱讀紀錄跟著搬
// - v0.14 🔗 不複製：記住資料夾的位置（FileSystemDirectoryHandle，只有 Edge／Chrome），每次打開直接讀原本的圖片
import { ZipWriter } from './zip.js';
import { isImageName, naturalSort } from './sources/comic.js';

export const MANIFEST = 'ebook-folder.json';
export const LOOSE = '（未分章）';
const SKIP = /(^|\/)(\.|__MACOSX\/|Thumbs\.db$|desktop\.ini$)/i;

/** 同一層裡：檔案排在資料夾前面，其他照檔名的自然順序（第 2 話 在 第 10 話 前面） */
function cmpPath(a, b) {
  const pa = a.split('/'), pb = b.split('/');
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    const fa = i === pa.length - 1, fb = i === pb.length - 1;
    if (fa !== fb) return fa ? -1 : 1;
    const c = naturalSort(pa[i], pb[i]);
    if (c) return c;
  }
  return pa.length - pb.length;
}

/**
 * 把 A 底下的檔案排成章節。entries：[{ path: 相對 A 的路徑, file }]
 * 回傳 { title, chapters: [{ title, loose?, files: [{ path, file }] }], pages, skipped }
 */
export function planFolder(title, entries) {
  const imgs = entries.filter(e => isImageName(e.path) && !SKIP.test(e.path));
  const skipped = entries.length - imgs.length;
  const loose = [], groups = new Map();
  for (const e of imgs.sort((a, b) => cmpPath(a.path, b.path))) {
    const parts = e.path.split('/');
    if (parts.length === 1) loose.push(e);
    else {
      if (!groups.has(parts[0])) groups.set(parts[0], []);
      groups.get(parts[0]).push(e);
    }
  }
  const chapters = [];
  if (loose.length) chapters.push({ title: LOOSE, loose: true, files: loose });
  for (const name of [...groups.keys()].sort(naturalSort)) chapters.push({ title: name, files: groups.get(name) });
  return { title, chapters, pages: imgs.length, skipped };
}

/** <input webkitdirectory> 選到的檔案 → [{ name: A, entries }] */
export function foldersFromInput(fileList) {
  const out = new Map();
  for (const f of fileList) {
    const rel = f.webkitRelativePath || f.name;
    const i = rel.indexOf('/');
    const top = i < 0 ? '' : rel.slice(0, i), path = i < 0 ? rel : rel.slice(i + 1);
    if (!out.has(top)) out.set(top, []);
    out.get(top).push({ path, file: f });
  }
  return [...out].map(([name, entries]) => ({ name: name || '圖片資料夾', entries }));
}

/** 這個瀏覽器能不能「直接讀資料夾、不複製」（Edge／Chrome 才有） */
export const canLink = () => typeof window.showDirectoryPicker === 'function';

/** 選資料夾（Edge／Chrome 的資料夾視窗）。按取消回傳 null */
export async function pickDir() {
  try { return await window.showDirectoryPicker({ id: 'ebook-folder', mode: 'read' }); }
  catch (err) { if (err.name === 'AbortError') return null; throw err; }
}

/** 資料夾位置 → { name, handle, entries: [{ path, fh, file? }] }。withFiles：順便拿 File（複製、算大小用） */
export async function scanHandle(dir, withFiles = false) {
  const entries = [];
  async function walk(d, prefix) {
    for await (const [name, h] of d.entries()) {
      const dirLike = h.kind === 'directory';
      if (SKIP.test(prefix + name + (dirLike ? '/' : ''))) continue;
      if (dirLike) await walk(h, prefix + name + '/');
      else if (isImageName(name)) entries.push({ path: prefix + name, fh: h, file: withFiles ? await h.getFile() : null });
    }
  }
  await walk(dir, '');
  return { name: dir.name, handle: dir, entries };
}

/** 能不能讀這個資料夾：true／false；ask＝沒權限就問使用者，要點一下才能問的時候回傳 null */
export async function canRead(handle, ask = false) {
  const o = { mode: 'read' };
  if ((await handle.queryPermission(o)) === 'granted') return true;
  if (!ask) return false;
  try { return (await handle.requestPermission(o)) === 'granted'; } catch { return null; }
}

/** 不複製：直接從資料夾讀圖片，給 openComic 的 { names, get, manifest } */
export function folderZip(plan) {
  const map = new Map();
  for (const ch of plan.chapters) for (const e of ch.files) map.set(e.path, e);
  return {
    names: [...map.keys()],
    get: async n => { const e = map.get(n); return e.file || e.fh.getFile(); },
    manifest: manifestOf(plan),
  };
}

/** 拖進來的東西：資料夾 → [{ name, entries, handle? }]，其他檔案照舊 */
export async function readDrop(dt) {
  const items = [...(dt.items || [])].filter(it => it.kind === 'file');
  // 一定要在 drop 當下（還沒 await）就拿：Edge／Chrome 給得到「資料夾位置」才能選「直接讀、不複製」
  const handleP = items.map(it => (it.getAsFileSystemHandle ? it.getAsFileSystemHandle().catch(() => null) : null));
  const entries = items.map(it => (it.webkitGetAsEntry ? it.webkitGetAsEntry() : null));
  const handles = await Promise.all(handleP);
  if (!entries.some(e => e && e.isDirectory) && !handles.some(h => h && h.kind === 'directory')) return { folders: [], files: [...dt.files] };
  const folders = [], files = [];
  const fileOf = en => new Promise((ok, bad) => en.file(ok, bad));
  async function walk(dir, prefix, out) {
    const reader = dir.createReader();
    for (;;) {
      const batch = await new Promise((ok, bad) => reader.readEntries(ok, bad));   // 一次最多給 100 個，要一直讀到空
      if (!batch.length) break;
      for (const en of batch) {
        if (en.isDirectory) await walk(en, prefix + en.name + '/', out);
        else out.push({ path: prefix + en.name, file: await fileOf(en) });
      }
    }
  }
  for (let i = 0; i < items.length; i++) {
    const h = handles[i], en = entries[i];
    if (h && h.kind === 'directory') folders.push(await scanHandle(h, true));
    else if (h && h.kind === 'file') files.push(await h.getFile());
    else if (en && en.isDirectory) { const list = []; await walk(en, '', list); folders.push({ name: en.name, entries: list }); }
    else if (en) files.push(await fileOf(en));
  }
  return { folders, files };
}

/** 章節、頁序（存在 ZIP 裡的 ebook-folder.json；直接讀資料夾時也用同一份） */
export function manifestOf(plan) {
  return { v: 1, title: plan.title, titlePages: true, chapters: plan.chapters.map(ch => ({ title: ch.title, loose: !!ch.loose, files: ch.files.map(e => e.path) })) };
}

/** 全部圖片加起來多大（要有 file） */
export const bytesOf = entries => entries.reduce((a, e) => a + (e.file ? e.file.size : 0), 0);

/** 打包：回傳 Blob（不壓縮的 ZIP）。onStep(已處理張數, 全部張數) */
export async function packFolder(plan, onStep = () => {}) {
  const zw = new ZipWriter();
  let n = 0;
  for (const ch of plan.chapters) {
    for (const e of ch.files) {
      await zw.add(e.path, e.file || await e.fh.getFile());
      if (++n % 10 === 0 || n === plan.pages) onStep(n, plan.pages);
    }
  }
  await zw.add(MANIFEST, JSON.stringify(manifestOf(plan)));
  return zw.finish();
}

/** 兩份頁序（source.pageKeys）對照：舊的第 i 頁 → 新的第幾頁（-1＝不見了） */
export function pageMap(oldKeys, newKeys) {
  const at = new Map(newKeys.map((k, i) => [k, i]));
  return oldKeys.map(k => (at.has(k) ? at.get(k) : -1));
}
