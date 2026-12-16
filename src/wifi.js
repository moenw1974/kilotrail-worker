// Android 10 and newer can join a Wi-Fi network for this app alone: other apps on the phone cannot use it.
// The office sets the name and password per site. If it is not in range, the phone's normal connection is
// used, so nothing waits forever. The native half is android/.../AppWifiPlugin.java.
import { Capacitor, registerPlugin } from "@capacitor/core";

const AppWifi = registerPlugin("AppWifi");
const RELEASE_AFTER = 5 * 60_000; // long enough to take a photo or answer a call
const RETRY_AFTER = 3 * 60_000; // Android shows its own window while it looks for the network, so do not ask again at once
const TICK = 10_000; // while the app is open and not joined, look again this often (a try is skipped while a failed one is recent)

export const state = { wanted: false, connected: false };
let network = null;
let changed = () => {};
let timer = null;
let joining = false;
let again = false;

// The time of the last failed try is kept on the phone, so closing the app or an update restarting it does not
// make Android show its window again straight away. It belongs to one name and password: a changed password is tried at once.
const KEY = "kt_wifi_failed";
const idOf = (n) => n.ssid + "\n" + n.password;
function failedRecently(n) {
  try {
    const f = JSON.parse(localStorage.getItem(KEY) || "null");
    return Boolean(f) && f.id === idOf(n) && Date.now() - f.at < RETRY_AFTER;
  } catch { return false; }
}
function remember(n, failed) {
  try { failed ? localStorage.setItem(KEY, JSON.stringify({ id: idOf(n), at: Date.now() })) : localStorage.removeItem(KEY); } catch { /* ignore */ }
}

async function join(force = false) {
  if (!state.wanted || document.hidden) return;
  if (joining) { if (force) again = true; return; } // the site details arrive several times while starting: ask Android once, then again only if they changed
  if (!force && failedRecently(network)) return;
  joining = true;
  const asked = network;
  remember(asked, true); // noted before asking: the app can be closed while Android is still looking
  try {
    const r = await AppWifi.connect(asked);
    state.connected = Boolean(r.connected);
    if (r.off) remember(asked, false); // the phone's Wi-Fi is off: nothing was asked of Android, so there is nothing to wait out
  } catch (e) {
    console.warn("work wifi", String(e));
    state.connected = false;
  }
  joining = false;
  if (state.connected) remember(asked, false);
  changed();
  if (again) { again = false; void join(true); }
}

/** Call whenever the site details arrive. `wifi` is {ssid, password} or null. */
export function use(wifi) {
  if (!Capacitor.isNativePlatform()) return;
  const before = network;
  const same = before?.ssid === wifi?.ssid && before?.password === wifi?.password;
  network = wifi;
  state.wanted = Boolean(wifi?.ssid);
  if (!state.wanted) {
    state.connected = false;
    void AppWifi.release().catch(() => {});
  } else if (!same || !state.connected) void join(Boolean(before?.ssid) && !same);
}

export function start(onChange) {
  if (!Capacitor.isNativePlatform()) return;
  changed = onChange;
  void AppWifi.addListener("lost", () => { state.connected = false; changed(); });
  // The app can sit open for hours. Without this a failed try (Wi-Fi was off, out of range) was never repeated until the app was closed and opened.
  setInterval(() => { if (state.wanted && !state.connected && !document.hidden) void join(); }, TICK);
  document.addEventListener("visibilitychange", () => {
    clearTimeout(timer);
    if (!document.hidden) void join();
    else timer = setTimeout(() => { state.connected = false; void AppWifi.release().catch(() => {}); }, RELEASE_AFTER);
  });
}
