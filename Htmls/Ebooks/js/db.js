// IndexedDB：books（書的資料、封面、進度）＋ files（原始書檔）＋ notes（註記：每頁圖層、劃重點、索引標籤）
const DB_NAME = 'ebook-reading-room';
const DB_VER = 3;   // v2 加 notes、v3 加音樂庫（tracks、audio、playlists）
let dbPromise = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('books')) d.createObjectStore('books', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('files')) d.createObjectStore('files', { keyPath: 'id' });
        for (const st of ['tracks', 'audio', 'playlists']) if (!d.objectStoreNames.contains(st)) d.createObjectStore(st, { keyPath: 'id' });
        if (!d.objectStoreNames.contains('notes')) d.createObjectStore('notes', { keyPath: 'id' }).createIndex('bookId', 'bookId');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function run(stores, mode, fn) {
  const d = await openDb();
  return new Promise((resolve, reject) => {
    const t = d.transaction(stores, mode);
    let result;
    const req = fn(t);
    if (req) req.onsuccess = () => { result = req.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('交易中止（可能是儲存空間不足）'));
  });
}

export const db = {
  allBooks: () => run('books', 'readonly', t => t.objectStore('books').getAll()),
  getBook: id => run('books', 'readonly', t => t.objectStore('books').get(id)),
  putBook: book => run('books', 'readwrite', t => t.objectStore('books').put(book)),
  async getFile(id) {
    const rec = await run('files', 'readonly', t => t.objectStore('files').get(id));
    return rec ? rec.blob : null;
  },
  addBookWithFile: (book, blob) => run(['books', 'files'], 'readwrite', t => {
    t.objectStore('files').put({ id: book.id, blob });
    t.objectStore('books').put(book);
  }),
  deleteBook: id => run(['books', 'files', 'notes'], 'readwrite', t => {
    t.objectStore('books').delete(id);
    t.objectStore('files').delete(id);
    const req = t.objectStore('notes').index('bookId').openKeyCursor(IDBKeyRange.only(id));
    req.onsuccess = () => { const c = req.result; if (c) { t.objectStore('notes').delete(c.primaryKey); c.continue(); } };
  }),
  notesOf: bookId => run('notes', 'readonly', t => t.objectStore('notes').index('bookId').getAll(bookId)),
  allNotes: () => run('notes', 'readonly', t => t.objectStore('notes').getAll()),
  putNote: rec => run('notes', 'readwrite', t => t.objectStore('notes').put(rec)),
  deleteNote: id => run('notes', 'readwrite', t => t.objectStore('notes').delete(id)),

  // 音樂庫
  allTracks: () => run('tracks', 'readonly', t => t.objectStore('tracks').getAll()),
  putTrack: tr => run('tracks', 'readwrite', t => t.objectStore('tracks').put(tr)),
  addTrackWithAudio: (tr, blob) => run(['tracks', 'audio'], 'readwrite', t => {
    t.objectStore('audio').put({ id: tr.id, blob });
    t.objectStore('tracks').put(tr);
  }),
  async getAudio(id) {
    const rec = await run('audio', 'readonly', t => t.objectStore('audio').get(id));
    return rec ? rec.blob : null;
  },
  deleteTrack: id => run(['tracks', 'audio'], 'readwrite', t => {
    t.objectStore('tracks').delete(id);
    t.objectStore('audio').delete(id);
  }),
  allPlaylists: () => run('playlists', 'readonly', t => t.objectStore('playlists').getAll()),
  putPlaylist: pl => run('playlists', 'readwrite', t => t.objectStore('playlists').put(pl)),
  deletePlaylist: id => run('playlists', 'readwrite', t => t.objectStore('playlists').delete(id)),
  async updateBook(id, patch) {
    const b = await this.getBook(id);
    if (!b) return;
    Object.assign(b, patch);
    await this.putBook(b);
    return b;
  },
};
