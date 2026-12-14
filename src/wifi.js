// Android 10 and newer can join a Wi-Fi network for this app alone: other apps on the phone cannot use it.
// The office sets the name and password per site. If it is not in range, the phone's normal connection is
// used, so nothing waits forever. The native half is android/.../AppWifiPlugin.java.
import { Capacitor, registerPlugin } from "@capacitor/core";

const AppWifi = registerPlugin("AppWifi");
const RELEASE_AFTER = 5 * 60_000; // long enough to take a photo or answer a call

export const state = { wanted: false, connected: false };
let network = null;
let changed = () => {};
let timer = null;

async function join() {
  if (!state.wanted || document.hidden) return;
  try {
    ({ connected: state.connected } = await AppWifi.connect(network));
  } catch (e) {
    console.warn("work wifi", String(e));
    state.connected = false;
  }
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
  } else if (!same || !state.connected) void join();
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
