// What the phone remembers: pairing and site lists in localStorage, unsent records in IndexedDB.
export const get = (k, fallback = null) => {
  try { return JSON.parse(localStorage.getItem("kt." + k)) ?? fallback; } catch { return fallback; }
};
export const set = (k, v) => (v == null ? localStorage.removeItem("kt." + k) : localStorage.setItem("kt." + k, JSON.stringify(v)));

const open = () => new Promise((ok, no) => {
  const r = indexedDB.open("kilotrail", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("queue", { keyPath: "id" });
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});

async function run(mode, work) {
  const db = await open();
  return new Promise((ok, no) => {
    const t = db.transaction("queue", mode);
    const request = work(t.objectStore("queue"));
    t.oncomplete = () => { db.close(); ok(request.result); };
    t.onerror = t.onabort = () => { db.close(); no(t.error); };
  });
}

export const queued = async () => (await run("readonly", (s) => s.getAll())).sort((a, b) => a.at.localeCompare(b.at));
export const keep = (item) => run("readwrite", (s) => s.put(item));
export const drop = (id) => run("readwrite", (s) => s.delete(id));
