import { words } from "./words.js";
import { get, set, queued, keep, drop } from "./store.js";
import * as update from "./update.js";
import * as wifi from "./wifi.js";

const el = document.getElementById("app");
let lang = get("lang", "en");
let screen = "home";
let form = {};
let waiting = [];
let sending = false;
let sendAgain = false;
let asked = 0; // only the newest answer from the office is kept
let offline = false;

const t = (k) => words[lang][k];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
const kg = (n) => Number(n).toLocaleString("en-ZA", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + " kg";
const session = () => get("session");
const site = () => get("site", { streams: [], staff: [], today: [] });
// The site the person is at. Kept on the phone, so it works without signal.
const sites = () => site().sites ?? [];
const here = () => sites().find((s) => s.id === get("at")) ?? sites().find((s) => s.id === site().home_site_id) ?? sites()[0];
const metres = (a, b) => {
  const rad = (d) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return Math.round(12742000 * Math.asin(Math.sqrt(h)));
};
const far = (m) => (m >= 1000 ? (m / 1000).toLocaleString("en-ZA", { maximumFractionDigits: 1 }) + " km" : m + " m");
const sitePick = () => (sites().length > 1 ? `<label class="field">${t("site")}<select data-site>${sites().map((s) => `<option value="${s.id}" ${s.id === here()?.id ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select></label>` : "");
const day = (iso) => new Date(iso).toDateString();
const useWifi = () => wifi.use(session() && here()?.wifi_ssid ? { ssid: here().wifi_ssid, password: here().wifi_password } : null);

function toast(text, bad) {
  document.querySelector(".toast")?.remove();
  const box = document.createElement("div");
  box.className = "toast" + (bad ? " bad" : "");
  box.setAttribute("role", bad ? "alert" : "status");
  box.textContent = text;
  document.body.append(box);
  setTimeout(() => box.remove(), 4000);
}

async function api(path, options = {}) {
  const s = session();
  const res = await fetch(s.server + path, {
    ...options,
    headers: { "content-type": "application/json", authorization: "Bearer " + s.token },
    signal: AbortSignal.timeout(30000),
  });
  if (res.status === 401) { set("session", null); render(); }
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

async function refresh() {
  if (!session()) return;
  const mine = ++asked;
  try {
    const data = await api("/api/device/bootstrap?site=" + (get("at") ?? "") + "&me=" + get("sorter", ""));
    if (mine !== asked) return; // a newer request is on its way
    set("site", data);
    useWifi();
    offline = false;
  } catch { offline = true; }
  if (screen === "home") render();
}

/** Sends what is waiting, oldest first. Anything the office refuses stays visible so nothing is lost silently. */
async function send() {
  if (!session()) return;
  if (sending) { sendAgain = true; return; } // something was saved while sending: go round once more
  sending = true;
  try {
    const todo = (await queued()).filter((i) => !i.refused);
    for (let n = 0; n < todo.length; n += 5) {
      const { results } = await api("/api/device/sync", { method: "POST", body: JSON.stringify({ items: todo.slice(n, n + 5) }) });
      for (const r of results) {
        if (r.ok) await drop(r.id);
        else await keep({ ...todo.find((i) => i.id === r.id), refused: r.message });
      }
    }
    offline = false;
    if (todo.length) await refresh();
    if (screen === "messages" && todo.some((i) => i.type === "message")) queued().then((q) => { waiting = q; render(); });
  } catch { offline = true; }
  sending = false;
  if (sendAgain) { sendAgain = false; return send(); }
  waiting = await queued();
  if (screen === "home") render();
}

async function record(item) {
  await keep({ ...item, site_id: here()?.id });
  waiting = await queued();
  void send();
}

// ---------- screens ----------

const header = (title) => `<header>
  <div><b>${esc(title)}</b><span>${esc(session() ? site().company ?? "" : "")}</span></div>
  <button class="lang" data-do="lang">${lang === "en" ? "Afrikaans" : "English"}</button></header>`;
const back = () => `<button class="quiet" data-do="home">${t("back")}</button>`;
const people = (label) => `<label class="field">${label}
  <select data-field="staff_id"><option value=""></option>
  ${site().staff.map((p) => `<option value="${p.id}" ${String(form.staff_id) === String(p.id) ? "selected" : ""}>${esc(p.name)}</option>`).join("")}
  </select></label>`;
const camera = (label, facing) => `<label class="btn outline file">${form.photo ? t("retake") : label}
  <input type="file" accept="image/*" capture="${facing}" data-field="photo"></label>
  ${form.photo ? `<img class="shot" alt="" src="data:image/jpeg;base64,${form.photo}">` : ""}`;

function pairScreen() {
  return `${header("KiloTrail")}<main>
    <img class="logo" src="logo.png" alt="KiloTrail"><h1>${t("pairTitle")}</h1><p>${t("pairHelp")}</p>
    ${update.native ? `<label class="field">${t("server")}<input data-field="server" type="url" inputmode="url" autocapitalize="off" placeholder="https://" value="${esc(form.server ?? get("server", ""))}"></label>` : ""}
    <label class="field">${t("code")}<input data-field="code" inputmode="numeric" maxlength="8" value="${esc(form.code ?? "")}"></label>
    <button class="btn" data-do="pair">${t("pair")}</button>
    <p class="small">${t("version")} ${update.VERSION}</p></main>`;
}

function homeScreen() {
  const s = site();
  const sent = new Set(s.today.map((b) => b.id));
  const bags = [...s.today, ...waiting.filter((i) => i.type === "bag" && !sent.has(i.id) && !i.refused)]
    .filter((b) => day(b.weighed_at ?? b.at) === new Date().toDateString() && (!b.site_id || b.site_id === here()?.id));
  const pending = waiting.filter((i) => !i.refused);
  return `${header(here()?.name ?? "KiloTrail")}<main>
    ${sitePick()}
    ${update.state.ready ? `<div class="note">${t("ready")} <button data-do="restart">${t("restart")}</button></div>` : ""}
    ${update.state.needsApp ? `<div class="note">${t("bigger")}</div>` : ""}
    <section class="total"><span>${t("today")}</span><b>${kg(bags.reduce((a, b) => a + Number(b.weight_kg), 0))}</b><span>${bags.length} ${t(countWord(bags.length))}</span></section>
    <div class="sync">${pending.length
      ? `<span>${pending.length} ${t("waiting")}</span><button data-do="send">${t("send")}</button>`
      : `<span>${t("allSent")}</span>`}</div>
    ${wifi.state.wanted ? `<p class="small">${t(wifi.state.connected ? "wifiOn" : "wifiOff")}</p>` : ""}
    ${offline ? `<p class="small">${t("noSignal")}</p>` : ""}
    ${waiting.filter((i) => i.refused).map((i) => `<div class="note bad">${t("notSent")}: ${esc(i.tag ?? t(i.kind ?? { area: "area", message: "messages", face: "register", report: "daily" }[i.type] ?? "receipt"))}. ${esc(i.refused)} <button data-do="dismiss" data-id="${i.id}">${t("dismiss")}</button></div>`).join("")}
    <div class="bottom">
      <button class="btn big" data-do="weigh">${weighWord()}</button>
      <button class="btn big outline" data-do="receipt">${t("receipt")}</button>
      <button class="btn big outline" data-do="clock">${t("clock")}</button>
      <button class="btn big outline" data-do="area">${t("area")}</button>
      ${(site().report_fields ?? []).length ? `<button class="btn big outline" data-do="daily">${t("daily")}</button>` : ""}
      <button class="btn big outline" data-do="messages">${t("messages")}</button>
      <p class="small">${t("version")} ${update.VERSION}
        ${update.native ? `<button class="link" data-do="check">${t("check")}</button>` : ""}
        <button class="link" data-do="unpair">${t("unpair")}</button></p>
    </div></main>`;
}

/** What this site weighs: just bags, just bins, or both (then the person chooses). */
const weighs = () => here()?.weighs ?? "both";
const single = () => (weighs() === "both" ? null : weighs());
const container = () => single() ?? (form.container === "bin" ? "bin" : "bag");
const countWord = (n) => (weighs() === "bin" ? "bin" : weighs() === "bag" ? "bag" : "item") + (n === 1 ? "" : "s");
const weighWord = () => t(weighs() === "bin" ? "weighBin" : weighs() === "bag" ? "weighBag" : "weigh");

function weighScreen() {
  return `${header(weighWord())}<main>
    ${sitePick()}
    ${people(t("who"))}
    ${single() ? "" : `<p class="label">${t("container")}</p>
    <div class="tiles">${["bag", "bin"].map((c) => `<button class="tile ${container() === c ? "on" : ""}" data-do="container" data-id="${c}" aria-pressed="${container() === c}">${t(c === "bin" ? "cBin" : "cBag")}</button>`).join("")}</div>`}
    <p class="label">${t(container() === "bin" ? "whatBin" : "what")}</p>
    <div class="tiles">${site().streams.map((s) => `<button class="tile ${String(form.stream_id) === String(s.id) ? "on" : ""}" data-do="stream" data-id="${s.id}" aria-pressed="${String(form.stream_id) === String(s.id)}">${esc(s.name)}</button>`).join("")}</div>
    <label class="field">${t(container() === "bin" ? "tagBin" : "tag")}<input data-field="tag" autocapitalize="characters" maxlength="40" value="${esc(form.tag ?? "")}"></label>
    <label class="field">${t("weight")}<input data-field="weight_kg" class="huge" inputmode="decimal" maxlength="6" value="${esc(form.weight_kg ?? "")}"></label>
    ${camera(`${t("photo")} (${t("optional")})`, "environment")}
    <button class="btn big" data-do="saveBag">${t("save")}</button>${back()}</main>`;
}

const counter = (k, label) => `<div class="count"><span>${t(label)}</span>
  <button data-do="step" data-id="${k}:-1" aria-label="${t(label)} ${t("less")}">−</button>
  <input data-field="${k}" inputmode="numeric" maxlength="3" aria-label="${t(label)}" value="${esc(form[k] ?? 0)}">
  <button data-do="step" data-id="${k}:1" aria-label="${t(label)} ${t("more")}">+</button></div>`;
const skipOnly = () => Number(form.skips) > 0 && !Number(form.bins) && !Number(form.bags) && !Number(form.litres);

/** The waste types the chosen company is set up to collect; all of them when none are set up. */
function vendorStreams() {
  const own = (site().carriers ?? []).find((c) => String(c.id) === String(form.carrier_id))?.streams ?? [];
  return own.length ? site().streams.filter((s) => own.includes(s.id)) : site().streams;
}

function receiptScreen() {
  const carriers = site().carriers ?? [];
  return `${header(t("receipt"))}<main>
    ${sitePick()}
    ${people(t("whoClock"))}
    <p class="label">${t("carrier")}</p>
    ${carriers.length ? `<div class="tiles">${carriers.map((c) => `<button class="tile ${String(form.carrier_id) === String(c.id) ? "on" : ""}" data-do="carrier" data-id="${c.id}" aria-pressed="${String(form.carrier_id) === String(c.id)}">${esc(c.name)}</button>`).join("")}</div>` : `<p class="small">${t("noCarriers")}</p>`}
    <p class="label">${t("howMany")}</p>
    ${counter("bins", "bins")}${counter("bags", "bagsN")}
    <button class="tile tick ${Number(form.skips) > 0 ? "on" : ""}" data-do="skip" aria-pressed="${Number(form.skips) > 0}">${Number(form.skips) > 0 ? "✓ " : ""}${t("skipTick")}</button>
    ${Number(form.skips) > 0 ? `${counter("skips", "skips")}<p class="small">${t("skipNote")}</p>` : ""}
    <label class="field">${t("litres")}<input data-field="litres" inputmode="numeric" maxlength="7" value="${esc(form.litres ?? "")}"></label>
    <label class="field">${t("kind")}<select data-field="stream_id"><option value="">${t("mixed")}</option>
      ${vendorStreams().map((s) => `<option value="${s.id}" ${String(form.stream_id) === String(s.id) ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select></label>
    ${(site().areas ?? []).some((a) => a.site_id === here()?.id) ? `<label class="field">${t("whichArea")} (${t("optional")})<select data-field="area_id"><option value=""></option>
      ${site().areas.filter((a) => a.site_id === here().id).map((a) => `<option value="${a.id}" ${String(form.area_id) === String(a.id) ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select></label>` : ""}
    <label class="field">${t("slip")} (${t("optional")})<input data-field="slip_number" maxlength="40" value="${esc(form.slip_number ?? "")}"></label>
    ${camera(skipOnly() ? `${t("receiptPhoto")} (${t("optional")})` : t("receiptPhoto"), "environment")}
    <button class="btn big" data-do="saveReceipt">${t("saveReceipt")}</button>${back()}</main>`;
}

function areaScreen() {
  const areas = (site().areas ?? []).filter((a) => a.site_id === here()?.id);
  const pick = (action, field, id, label) => `<button class="tile ${String(form[field]) === String(id) ? "on" : ""}" data-do="${action}" data-id="${id}" aria-pressed="${String(form[field]) === String(id)}">${label}</button>`;
  return `${header(t("area"))}<main>
    ${sitePick()}
    ${people(t("whoClock"))}
    <p class="label">${t("whichArea")}</p>
    ${areas.length ? `<div class="tiles">${areas.map((a) => pick("pickArea", "area_id", a.id, esc(a.name))).join("")}</div>` : `<p class="small">${t("noAreas")}</p>`}
    <p class="label">${t("when")}</p>
    <div class="tiles">${["morning", "afternoon", "problem"].map((p) => pick("period", "period", p, t(p))).join("")}</div>
    <label class="field">${t("areaNote")} (${t("optional")})<input data-field="note" maxlength="300" value="${esc(form.note ?? "")}"></label>
    ${camera(t("areaPhoto"), "environment")}
    <button class="btn big" data-do="saveArea">${t("saveArea")}</button>${back()}</main>`;
}

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const dayAgo = (n) => ymd(new Date(Date.now() - n * 86400000));

/** The answers already given for the chosen day: from the office, plus anything still waiting to be sent from this phone. */
function loadReport() {
  const sent = (site().reports ?? []).find((r) => r.day === form.day)?.answers ?? {};
  const mine = waiting.filter((i) => i.type === "report" && i.day === form.day && i.site_id === here()?.id && !i.refused).reduce((all, i) => ({ ...all, ...i.values }), {});
  form.r = { ...sent, ...mine };
  // Pictures taken earlier and still waiting to be sent show again, like the typed answers.
  form.rp = waiting.filter((i) => i.type === "report" && i.day === form.day && i.site_id === here()?.id && !i.refused).reduce((all, i) => ({ ...all, ...(i.photos ?? {}) }), {});
}

/** One question, drawn the way it is answered: count buttons, one tap for percent and yes or no, or a note. */
function question(f) {
  const v = form.r?.[f.id] ?? "";
  const pick = (value, label, wide) => `<button class="tile ${String(v) === String(value) ? "on" : ""}" data-do="rset" data-id="${f.id}:${value}" aria-pressed="${String(v) === String(value)}">${label}</button>`;
  if (f.kind === "yesno") return `<div class="rq"><p class="label">${esc(f.label)}</p><div class="two">${pick("yes", t("yes"))}${pick("no", t("no"))}</div></div>`;
  if (f.kind === "percent") return `<div class="rq"><p class="label">${esc(f.label)}</p><div class="pct">${[0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100].map((n) => pick(n, n + "%")).join("")}</div></div>`;
  if (f.kind === "photo") {
    const shot = form.rp?.[f.id];
    return `<div class="rq"><p class="label">${esc(f.label)}</p>
      ${shot ? `<img class="shot" alt="" src="data:image/jpeg;base64,${shot}">` : v ? `<p class="small">${t("photoSent")}</p>` : ""}
      <label class="btn outline file">${shot || v ? t("retake") : t("takePhoto")}<input type="file" accept="image/*" capture="environment" data-rphoto="${f.id}"></label></div>`;
  }
  if (f.kind === "text") return `<label class="field rq">${esc(f.label)}<textarea data-rf="${f.id}" rows="3" maxlength="500">${esc(v)}</textarea></label>`;
  return `<div class="count"><span>${esc(f.label)}</span>
    <button data-do="rstep" data-id="${f.id}:-1" aria-label="${esc(f.label)} ${t("less")}">−</button>
    <input data-rf="${f.id}" inputmode="decimal" maxlength="9" placeholder="0" aria-label="${esc(f.label)}" value="${esc(v)}">
    <button data-do="rstep" data-id="${f.id}:1" aria-label="${esc(f.label)} ${t("more")}">+</button></div>`;
}

function dailyScreen() {
  const sections = [];
  for (const f of site().report_fields ?? []) {
    const own = sections.find((s) => s[0] === f.section);
    if (own) own[1].push(f); else sections.push([f.section, [f]]);
  }
  return `${header(t("daily"))}<main>
    ${sitePick()}
    ${people(t("whoClock"))}
    <div class="two">${[["t", dayAgo(0), "dayToday"], ["y", dayAgo(1), "dayYesterday"]].map(([k, d, w]) => `<button class="tile ${form.day === d ? "on" : ""}" data-do="rday" data-id="${k}" aria-pressed="${form.day === d}">${t(w)}</button>`).join("")}</div>
    ${sections.length ? `<p class="small">${t("dailyHelp")}</p>` : `<p class="small">${t("noReport")}</p>`}
    ${sections.map(([name, list]) => `<h2 class="rsec">${esc(name)}</h2>${list.map(question).join("")}`).join("")}
    ${sections.length ? `<button class="btn big" data-do="saveDaily">${t("saveDaily")}</button>` : ""}${back()}</main>`;
}

function messagesScreen() {
  const got = site().messages ?? [];
  const known = new Set(got.map((m) => m.id));
  const me = String(form.staff_id ?? "");
  const to = (form.to ??= "all");
  const cleared = get(`cleared.${me}.${to}`, 0);
  const inChat = (m) => (to === "all" ? !m.private && m.site_id === here()?.id
    : m.private && (to === "office" ? String(m.staff_id) === me && m.peer_id == null
      : (String(m.staff_id) === me && String(m.peer_id) === to) || (String(m.staff_id) === to && String(m.peer_id) === me)));
  const waitingHere = waiting.filter((i) => i.type === "message" && !known.has(i.id) && !i.refused)
    .map((i) => ({ ...i, private: i.to !== "all", peer_id: Number(i.to) || null }));
  const list = [...got, ...waitingHere].filter((m) => inChat(m) && Date.parse(m.at) > cleared);
  const who = (m) => m.author ?? site().staff.find((p) => String(p.id) === String(m.staff_id))?.name ?? "";
  const stamp = (m) => new Date(m.at).toLocaleString("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
  return `${header(t("messages"))}<main>
    ${sitePick()}
    ${people(t("whoClock"))}
    <label class="field">${t("chatWith")}<select data-field="to"><option value="all" ${to === "all" ? "selected" : ""}>${t("everyone")}</option>
      ${me ? `<option value="office" ${to === "office" ? "selected" : ""}>${t("officeOnly")}</option>
      ${site().staff.filter((p) => String(p.id) !== me).map((p) => `<option value="${p.id}" ${to === String(p.id) ? "selected" : ""}>${esc(p.name)}</option>`).join("")}` : ""}</select></label>
    ${list.length ? `<ol class="thread">${list.map((m) => `<li class="${m.from_phone === false ? "office" : "ours"}"><p>${esc(m.body)}</p><small>${esc(who(m))}${m.from_phone === false ? ` (${t("office")})` : ""}, ${m.author ? stamp(m) : t("sending")}</small></li>`).join("")}</ol>` : `<p class="small">${t("noMessages")}</p>`}
    <label class="field">${t("write")}<input data-field="body" maxlength="1000" value="${esc(form.body ?? "")}"></label>
    <button class="btn big" data-do="saveMessage">${t("sendMsg")}</button>
    ${list.length ? `<button class="quiet" data-do="clearChat">${t("clearChat")}</button>` : ""}${back()}</main>`;
}

function clockScreen() {
  const at = here();
  const distance = form.gps && at?.lat != null ? metres(at, form.gps) : null;
  const who = site().staff.find((p) => String(p.id) === String(form.staff_id));
  return `${header(t(form.colleague ? "colleague" : "clock"))}<main>
    ${form.colleague ? `<p>${t("colleagueHelp")}</p>
    <label class="field">${t("yourName")}<select data-field="helper_id"><option value=""></option>
      ${site().staff.map((p) => `<option value="${p.id}" ${String(form.helper_id) === String(p.id) ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label>` : ""}
    ${sitePick()}
    ${form.moved ? `<p class="small">${t("nearest")}</p>` : ""}
    ${distance === null ? "" : `<div class="note ${distance > at.radius_m ? "warn" : "good"}"><b>${far(distance)} ${t("away")} ${esc(at.name)}</b><br>${t(distance > at.radius_m ? "outside" : "inside")}</div>`}
    ${people(t(form.colleague ? "colleagueName" : "whoClock"))}
    ${who && !who.has_face ? `<p class="small">${t("noFaceYet")}</p>` : ""}
    <div class="two">${["in", "out"].map((k) => `<button class="tile ${form.kind === k ? "on" : ""}" data-do="kind" data-id="${k}" aria-pressed="${form.kind === k}">${t(k)}</button>`).join("")}</div>
    <label class="field">${t("pin")}<input data-field="pin" type="password" inputmode="numeric" maxlength="4" autocomplete="off" value="${esc(form.pin ?? "")}"></label>
    ${camera(t(form.colleague ? "colleaguePhoto" : "selfie"), form.colleague ? "environment" : "user")}
    <p class="small">${form.gps === undefined ? t("finding") : form.gps === null ? t("noGps") : ""}</p>
    <button class="btn big" data-do="saveClock" ${form.kind ? "" : "disabled"}>${t("confirm")}</button>
    ${form.colleague ? "" : `<button class="btn outline" data-do="colleague">${t("colleague")}</button>
    <button class="btn outline" data-do="face">${t("register")}</button>`}${back()}</main>`;
}

const ANGLES = ["front", "left", "right"];
function faceScreen() {
  const taken = form.photos ?? {};
  return `${header(t("register"))}<main>
    ${people(t("whoClock"))}
    <p>${t("registerHelp")}</p>
    ${ANGLES.map((a) => `<label class="btn outline file">${t(a)}${taken[a] ? " ✓" : ""}<input type="file" accept="image/*" capture="user" data-field="photo" data-angle="${a}"></label>
      ${taken[a] ? `<img class="shot" alt="" src="data:image/jpeg;base64,${taken[a]}">` : ""}`).join("")}
    <button class="tile tick ${form.consent ? "on" : ""}" data-do="consent" aria-pressed="${Boolean(form.consent)}">${form.consent ? "✓ " : ""}${t("consent")}</button>
    <button class="btn big" data-do="saveFace">${t("save")}</button>${back()}</main>`;
}

function render() {
  if (!session()) screen = "pair";
  else if (screen === "pair") screen = "home";
  el.innerHTML = { pair: pairScreen, home: homeScreen, weigh: weighScreen, clock: clockScreen, receipt: receiptScreen, area: areaScreen, messages: messagesScreen, face: faceScreen, daily: dailyScreen }[screen]();
}

function go(name) {
  screen = name;
  document.querySelector(".toast.bad")?.remove();
  form = ["weigh", "receipt", "area", "messages", "face", "daily"].includes(name) ? { staff_id: get("sorter", ""), stream_id: "", container: get("container", "bag") } : {};
  if (name === "clock") {
    const mine = form;
    navigator.geolocation?.getCurrentPosition(
      (p) => {
        mine.gps = { lat: p.coords.latitude, lng: p.coords.longitude };
        // Standing inside another site's circle: choose that one, unless the person already chose.
        const inside = (s) => s.lat != null && metres(s, mine.gps) <= s.radius_m;
        // A site the person picked themselves in the last half hour stays picked.
        if (form === mine && !mine.chose && Date.now() - get("picked", 0) > 30 * 60000 && !(here() && inside(here()))) {
          const near = sites().filter(inside).sort((a, b) => metres(a, mine.gps) - metres(b, mine.gps))[0];
          if (near) { mine.moved = true; choose(near.id); }
        }
        if (form === mine) render();
      },
      () => { mine.gps = null; if (form === mine) render(); },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
    if (!navigator.geolocation) mine.gps = null;
  }
  render();
  window.scrollTo(0, 0);
}

/** Photos are shrunk on the phone so they send quickly on a weak signal. */
async function shrink(file) {
  const img = await createImageBitmap(file);
  const scale = Math.min(1, 1000 / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * scale);
  c.height = Math.round(img.height * scale);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.72).split(",")[1];
}

/** The person is at this site now: its Wi-Fi, areas, messages and totals. */
function choose(id) {
  set("at", id);
  useWifi();
  void refresh().then(() => screen !== "home" && !["INPUT"].includes(document.activeElement?.tagName) && render());
}

const actions = {
  face() { go("face"); },
  colleague() { go("clock"); form.colleague = true; form.helper_id = get("sorter", ""); render(); window.scrollTo(0, 0); },
  consent() { form.consent = !form.consent; render(); },
  async saveFace() {
    const taken = form.photos ?? {};
    const problem = !form.staff_id ? "needPick" : !ANGLES.every((a) => taken[a]) ? "needThree" : !form.consent ? "needConsent" : null;
    if (problem) return toast(t(problem), true);
    await record({ type: "face", id: crypto.randomUUID(), at: new Date().toISOString(), staff_id: form.staff_id, photos: ANGLES.map((a) => taken[a]), consent: true });
    toast(t("faceSent"));
    go("home");
  },
  lang() { lang = lang === "en" ? "af" : "en"; set("lang", lang); render(); },
  home() { go("home"); },
  weigh() { go("weigh"); },
  clock() { go("clock"); },
  receipt() { go("receipt"); void refresh().then(() => screen === "receipt" && render()); },
  carrier(b) {
    form.carrier_id = b.dataset.id;
    const only = vendorStreams();
    form.stream_id = only.length === 1 ? String(only[0].id) : "";
    render();
  },
  daily() {
    go("daily");
    form.day = dayAgo(0);
    loadReport();
    render();
    const before = JSON.stringify((site().report_fields ?? []).map((f) => [f.id, f.label, f.kind]));
    void refresh().then(() => {
      if (screen !== "daily") return;
      if (!form.touched) { loadReport(); render(); }
      // The office added, renamed or removed a question: show it, keeping the answers already given.
      else if (JSON.stringify((site().report_fields ?? []).map((f) => [f.id, f.label, f.kind])) !== before) render();
    });
  },
  rday(b) { form.day = dayAgo(b.dataset.id === "y" ? 1 : 0); form.touched = false; loadReport(); render(); },
  rstep(b) {
    const [k, by] = b.dataset.id.split(":");
    form.r[k] = Math.min(1000000, Math.max(0, (Number(String(form.r[k] ?? "").replace(",", ".")) || 0) + Number(by)));
    form.touched = true;
    render();
  },
  rset(b) {
    const [k, v] = b.dataset.id.split(":");
    form.r[k] = String(form.r[k]) === v ? "" : v; // a second tap clears the answer
    form.touched = true;
    render();
  },
  async saveDaily() {
    const asked = site().report_fields ?? [];
    const ids = new Set(asked.filter((f) => f.kind !== "photo").map((f) => String(f.id)));
    const values = Object.fromEntries(Object.entries(form.r ?? {}).filter(([k, v]) => ids.has(k) && String(v).trim() !== ""));
    const photoIds = new Set(asked.filter((f) => f.kind === "photo").map((f) => String(f.id)));
    const photos = Object.fromEntries(Object.entries(form.rp ?? {}).filter(([k, v]) => photoIds.has(k) && v));
    const problem = !form.staff_id ? "needPick" : !Object.keys(values).length && !Object.keys(photos).length ? "needAnything" : null;
    if (problem) return toast(t(problem), true);
    set("sorter", form.staff_id);
    await record({ type: "report", id: crypto.randomUUID(), at: new Date().toISOString(), staff_id: form.staff_id, day: form.day, values, photos });
    toast(t("dailySaved"));
    go("home");
  },
  area() { go("area"); void refresh().then(() => screen === "area" && render()); },
  messages() { go("messages"); void refresh().then(() => screen === "messages" && render()); },
  pickArea(b) { form.area_id = b.dataset.id; render(); },
  period(b) { form.period = b.dataset.id; render(); },
  async saveArea() {
    const problem = !form.staff_id ? "needPick" : !form.area_id ? "needArea" : !form.period ? "needWhen" : !form.photo ? "needPhoto" : null;
    if (problem) return toast(t(problem), true);
    set("sorter", form.staff_id);
    await record({ type: "area", id: crypto.randomUUID(), at: new Date().toISOString(), staff_id: form.staff_id, area_id: form.area_id, period: form.period, note: form.note ?? "", photo: form.photo, taken: form.taken });
    toast(t("areaSaved"));
    go("home");
  },
  async saveMessage() {
    const problem = !form.staff_id ? "needPick" : !form.body?.trim() ? "needMessage" : null;
    if (problem) return toast(t(problem), true);
    set("sorter", form.staff_id);
    await record({ type: "message", id: crypto.randomUUID(), at: new Date().toISOString(), staff_id: form.staff_id, to: form.to ?? "all", body: form.body.trim() });
    form.body = "";
    render();
  },
  clearChat() { set(`cleared.${form.staff_id ?? ""}.${form.to ?? "all"}`, Date.now()); render(); },
  skip() { form.skips = Number(form.skips) > 0 ? 0 : 1; render(); },
  step(b) {
    const [k, by] = b.dataset.id.split(":");
    form[k] = Math.min(999, Math.max(0, (Number(form[k]) || 0) + Number(by)));
    render();
  },
  async saveReceipt() {
    const [bins, bags, skips] = ["bins", "bags", "skips"].map((k) => Number(form[k] || 0));
    const whole = [bins, bags, skips].every((n) => Number.isInteger(n) && n >= 0 && n <= 999);
    const litres = Number(String(form.litres ?? "").trim() || 0);
    const liquidOk = Number.isInteger(litres) && litres >= 0 && litres <= 1000000;
    const problem = !form.staff_id ? "needPick" : !form.carrier_id ? "needCarrier" : !whole || !liquidOk || bins + bags + skips + litres === 0 ? "needCount" : !form.photo && !skipOnly() ? "needReceipt" : null;
    if (problem) return toast(t(problem), true);
    set("sorter", form.staff_id);
    await record({ type: "receipt", id: crypto.randomUUID(), at: new Date().toISOString(), staff_id: form.staff_id, carrier_id: form.carrier_id,
      stream_id: form.stream_id, area_id: form.area_id, bins, bags, skips, litres, slip_number: form.slip_number ?? "", photo: form.photo });
    toast(t("receiptSaved"));
    go("home");
  },
  stream(b) { form.stream_id = b.dataset.id; render(); },
  container(b) { form.container = b.dataset.id; set("container", b.dataset.id); render(); },
  kind(b) { form.kind = b.dataset.id; render(); },
  async send() { await send(); },
  async restart() { screen = "home"; await update.apply(); },
  async check() {
    toast(t("checking"));
    const result = await update.check();
    if (result === "latest") toast(t("latest"));
    else if (result === "offline") toast(t("noSignal"), true);
  },
  async dismiss(b) { await drop(b.dataset.id); waiting = await queued(); render(); },
  async unpair() {
    if ((await queued()).length) return toast(t("unpairBlocked"), true);
    // Two questions, so a stray tap cannot unpair a phone that staff then cannot pair again without the office.
    if (!confirm(t("unpairAsk"))) return;
    if (!confirm(t("unpairAsk2"))) return;
    set("session", null);
    set("site", null);
    useWifi();
    render();
  },
  async pair(b) {
    const server = update.native ? String(form.server ?? get("server", "")).trim().replace(/\/+$/, "") : location.origin;
    b.disabled = true;
    try {
      const res = await fetch(server + "/api/device/pair", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: form.code ?? "" }), signal: AbortSignal.timeout(20000),
      });
      const body = await res.json();
      if (!res.ok) return toast(body.error, true);
      set("server", server);
      set("session", { server, token: body.token });
      form = {};
      screen = "home";
      document.querySelector(".toast")?.remove();
      await refresh();
      render();
    } catch { toast(t("badServer"), true); } finally { b.disabled = false; }
  },
  async saveBag() {
    const weight = Number(String(form.weight_kg ?? "").replace(",", "."));
    const problem = !form.staff_id ? "needPick" : !form.stream_id ? "needType" : !form.tag?.trim() ? "needTag" : !(weight > 0 && weight < 2000) ? "needWeight" : null;
    if (problem) return toast(t(problem), true);
    const now = new Date().toISOString();
    set("sorter", form.staff_id);
    await record({ type: "bag", id: crypto.randomUUID(), at: now, staff_id: form.staff_id, stream_id: form.stream_id, tag: form.tag.trim(), weight_kg: weight, container: container(), photo: form.photo });
    toast(`${t("saved")}: ${kg(weight)}`);
    go("weigh"); // ready for the next bag
  },
  async saveClock() {
    const problem = form.colleague && !form.helper_id ? "needYou" : !form.staff_id ? "needPick" : form.colleague && String(form.staff_id) === String(form.helper_id) ? "needOther"
      : !/^\d{4}$/.test(form.pin ?? "") ? "needPin" : !form.photo ? "needPhoto" : null;
    if (problem) return toast(t(problem), true);
    await record({ type: "clock", id: crypto.randomUUID(), at: new Date().toISOString(), staff_id: form.staff_id, kind: form.kind, pin: form.pin, photo: form.photo, ...(form.colleague ? { helper_id: form.helper_id } : {}), ...(form.gps ?? {}) });
    const who = site().staff.find((p) => String(p.id) === String(form.staff_id));
    const at = here();
    const distance = form.gps && at?.lat != null ? metres(at, form.gps) : null;
    toast(`${t("clocked")}: ${who?.name}, ${t(form.kind).toLowerCase()}${distance === null ? "" : `. ${far(distance)} ${t("away")} ${at.name}`}`);
    go("home");
  },
};

el.addEventListener("click", (e) => {
  const b = e.target.closest("[data-do]");
  if (b && !b.disabled) void actions[b.dataset.do](b);
});
el.addEventListener("input", (e) => {
  const name = e.target.dataset.field;
  if (name && e.target.type !== "file") form[name] = e.target.value;
  if (e.target.dataset.rf) { form.r[e.target.dataset.rf] = e.target.value; form.touched = true; }
});
el.addEventListener("change", async (e) => {
  if (e.target.matches("[data-site]")) {
    form.chose = true;
    set("picked", Date.now());
    form.moved = false;
    form.area_id = undefined;
    choose(Number(e.target.value));
    return render();
  }
  const field = e.target.dataset.field;
  if (screen === "messages" && (field === "staff_id" || field === "to")) {
    form[field] = e.target.value;
    if (field === "staff_id") {
      set("sorter", e.target.value);
      form.to = "all";
      void refresh().then(() => screen === "messages" && render());
    }
    return render();
  }
  if (screen === "receipt" && field === "area_id") {
    const usual = (site().areas ?? []).find((a) => String(a.id) === e.target.value)?.stream_id;
    form.area_id = e.target.value;
    if (usual && !form.stream_id) form.stream_id = String(usual);
    return render();
  }
  if (e.target.dataset.rphoto && e.target.files[0]) {
    const own = form;
    const shot = await shrink(e.target.files[0]);
    own.rp = { ...own.rp, [e.target.dataset.rphoto]: shot };
    own.touched = true;
    if (form === own) render();
    return;
  }
  if (e.target.type !== "file" || !e.target.files[0]) return;
  const mine = form;
  const angle = e.target.dataset.angle;
  const takenAt = e.target.files[0].lastModified;
  const picture = await shrink(e.target.files[0]);
  if (angle) mine.photos = { ...mine.photos, [angle]: picture };
  else { mine.photo = picture; mine.taken = new Date(takenAt).toISOString(); }
  if (form === mine) render();
});

addEventListener("online", () => void send());
setInterval(() => void send(), 30000);
// New messages from the office, while the person is looking at them and not busy typing.
setInterval(() => screen === "messages" && !document.hidden && document.activeElement?.tagName !== "INPUT" && void refresh().then(() => screen === "messages" && render()), 20000);

// Android applies the phone's font size setting to the whole app. Follow it up to 115%; above that the screens break up.
const probe = document.body.appendChild(document.createElement("div"));
probe.textContent = "x";
probe.style.cssText = "position:absolute;visibility:hidden;font-size:20px;line-height:1";
const zoom = probe.offsetHeight / 20;
probe.remove();
if (zoom > 1.15) document.documentElement.style.fontSize = `${(16 * 1.15) / zoom}px`;

waiting = await queued();
render();
// Busy = the person is on a task screen or typing a pairing code: no reload then.
void update.start({ busy: () => ["weigh", "clock", "receipt", "area", "face", "daily"].includes(screen) || Boolean(form.code) || Boolean(form.body), changed: () => screen === "home" && render() });
wifi.start(() => { if (screen === "home") render(); if (wifi.state.connected) void send(); });
useWifi();
void refresh().then(send);
