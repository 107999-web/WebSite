// 依格式打開書本。
// 固定版面（pdf、comic）：pageCount、ratio、renderToCanvas()
// 流動版面（epub、txt）：kind='flow'，paginate() 後才有 pageCount，fillPage() 放進頁面
// 共通：getMeta()、getToc()、rtl、destroy()
import { openPdf } from './pdf.js';
import { openComic } from './comic.js';
import { openEpub } from './epub.js';
import { openTxt } from './txt.js';

export async function openSource(format, blob, prefs = {}, name = '') {
  let src;
  switch (format) {
    case 'pdf': src = await openPdf(blob); break;
    case 'comic': src = await openComic(blob); break;
    case 'epub': return openEpub(blob, prefs);
    case 'txt': return openTxt(blob, prefs, name);
    default: throw new Error('目前還不支援這種格式：' + format);
  }
  src.rtl = !!prefs.rtl;
  src.defaultRtl = false;
  return src;
}
