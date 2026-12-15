// Android 10 and newer can join a Wi-Fi network for this app alone: other apps on the phone cannot use it.
// The office sets the name and password per site. If it is not in range, the phone's normal connection is
// used, so nothing waits forever. The native half is android/.../AppWifiPlugin.java.
import { Capacitor, registerPlugin } from "@capacitor/core";

const AppWifi = registerPlugin("AppWifi");
const RELEASE_AFTER = 5 * 60_000; // long enough to take a photo or answer a call
const RETRY_AFTER = 10 * 60_000; // Android shows its own window while it looks for the network, so do not ask again at once

export const state = { wanted: false, connected: false };
let network = null;
let changed = () => {};
let timer = null;
let failedAt = 0;

async function join(force = false) {
  if (!state.wanted || document.hidden) return;
  if (!force && Date.now() - failedAt < RETRY_AFTER) return;
  try {
    ({ connected: state.connected } = await AppWifi.connect(network));
  } catch (e) {
    console.warn("work wifi", String(e));
    state.connected = false;
  }
  failedAt = state.connected ? 0 : Date.now();
  changed();
}

/** Call whenever the site details arrive. `wifi` is {ssid, password} or null. */
export function use(wifi) {
  if (!Capacitor.isNativePlatform()) return;
  const same = network?.ssid === wifi?.ssid && network?.password === wifi?.password;
  network = wifi;
  state.wanted = Boolean(wifi?.ssid);
  if (!state.wanted) {
    state.connected = false;
    void AppWifi.release().catch(() => {});
  } else if (!same || !state.connected) void join(!same);
}

export function start(onChange) {
  if (!Capacitor.isNativePlatform()) return;
  changed = onChange;
  void AppWifi.addListener("lost", () => { state.connected = false; changed(); });
  document.addEventListener("visibilitychange", () => {
    clearTimeout(timer);
    if (!document.hidden) void join();
    else timer = setTimeout(() => { state.connected = false; void AppWifi.release().catch(() => {}); }, RELEASE_AFTER);
  });
}
