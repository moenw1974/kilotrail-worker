// Over-the-air updates. When the app opens it reads version.json from the newest GitHub release and
// downloads anything newer. The new version starts when the person leaves the app, next opens it, or taps
// "Restart now"; never in the middle of a task. A version that fails to start is rolled back by the updater.
import { Capacitor, CapacitorHttp } from "@capacitor/core";
import { CapacitorUpdater } from "@capgo/capacitor-updater";

export const VERSION = __APP_VERSION__;
export const native = Capacitor.isNativePlatform();
export const state = { ready: false, needsApp: false };

let pending = null; // {id, version} downloaded and waiting to start
let lastCheck = 0;
let checking = false;
let busy = () => false;
let changed = () => {};

const newer = (a, b) => a.localeCompare(b, undefined, { numeric: true }) > 0;

export async function apply() {
  if (!pending || busy()) return;
  const { id, version } = pending;
  pending = null;
  localStorage.removeItem("kt.update");
  // Noted first: if this version does not start and is rolled back, it is never fetched again.
  localStorage.setItem("kt.tried", version);
  await CapacitorUpdater.set({ id }).catch(() => {});
}

let lastResult = "latest";
export const check = async () => (lastResult = await runCheck());

async function runCheck() {
  if (!native || checking) return "latest";
  checking = true;
  lastCheck = Date.now();
  try {
    const res = await CapacitorHttp.get({ url: `${__FEED__}?t=${Date.now()}`, connectTimeout: 15000, readTimeout: 15000 });
    if (res.status !== 200) return "offline";
    const remote = typeof res.data === "string" ? JSON.parse(res.data) : res.data;
    if (!newer(remote.version, VERSION) || remote.version === localStorage.getItem("kt.tried")) return "latest";
    const installed = (await CapacitorUpdater.current()).native;
    if (newer(remote.minNative, installed)) {
      state.needsApp = true;
      changed();
      return "needsApp";
    }
    const { bundles } = await CapacitorUpdater.list();
    const bundle = bundles.find((b) => b.version === remote.version && b.status !== "error" && b.status !== "downloading")
      ?? await CapacitorUpdater.download({ url: remote.url, version: remote.version, checksum: remote.checksum });
    pending = { id: bundle.id, version: remote.version };
    localStorage.setItem("kt.update", JSON.stringify(pending));
    state.ready = true;
    changed();
    return "ready";
  } catch (e) {
    console.warn("update check failed", String(e));
    return "offline";
  } finally {
    checking = false;
  }
}

/** Call once the first screen is on show. */
export async function start(options) {
  busy = options.busy;
  changed = options.changed;
  if (!native) {
    // Browser version: the service worker always asks the server first, so opening it gets the newest files.
    navigator.serviceWorker?.register("./sw.js").catch(() => {});
    return;
  }
  await CapacitorUpdater.notifyAppReady().catch(() => {}); // this version started fine
  try { pending = JSON.parse(localStorage.getItem("kt.update")); } catch { pending = null; }
  await apply(); // downloaded last time but not started yet
  void check();
  // Opening the app also joins the work Wi-Fi, which can cut the first check off. Try again until one gets through.
  setInterval(() => { if (lastResult === "offline" && !document.hidden) void check(); }, 30_000);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) void apply();
    else if (Date.now() - lastCheck > 10 * 60_000) void check();
  });
}
