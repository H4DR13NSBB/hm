// =============================================================================
// Routes: search public transport journeys with Transitous
// (https://transitous.org, a free community-run router over open timetables)
// and add the one you like to a trip's plan, as one entry or one per leg.
// Used twice: as a tab inside a trip, and as its own app in the dock.
//
// Times are shown and saved on each station's own clock, as the plan does.
// Transitous asks apps to stay light (~720 searches a day) and to credit it.
// =============================================================================

import { tr, locale } from "./i18n.js";

const API = "https://api.transitous.org/api";
const HERE_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;

const RAIL = new Set(["HIGHSPEED_RAIL", "LONG_DISTANCE", "NIGHT_RAIL", "REGIONAL_FAST_RAIL", "REGIONAL_RAIL", "SUBURBAN", "RAIL", "COMMUTER_RAIL"]);
const ON_FOOT = new Set(["WALK", "BIKE", "CAR", "RENTAL"]);
// Lower first in place suggestions: big stations before bus stops
const MODE_RANK = { HIGHSPEED_RAIL: 0, LONG_DISTANCE: 1, NIGHT_RAIL: 2, REGIONAL_FAST_RAIL: 3, REGIONAL_RAIL: 3, SUBURBAN: 3, RAIL: 3, AIRPLANE: 3, TRAM: 4, SUBWAY: 4, METRO: 4, BUS: 5, COACH: 5, FERRY: 6 };
const MODE_LABEL = {
  HIGHSPEED_RAIL: tr("High-speed train"), LONG_DISTANCE: tr("Train"), NIGHT_RAIL: tr("Night train"),
  REGIONAL_FAST_RAIL: tr("Regional train"), REGIONAL_RAIL: tr("Regional train"), SUBURBAN: tr("S-Bahn"), RAIL: tr("Train"),
  TRAM: tr("Tram"), SUBWAY: tr("Metro"), METRO: tr("Metro"), BUS: tr("Bus"), COACH: tr("Coach"), FERRY: tr("Ferry"),
  AIRPLANE: tr("Flight"), FUNICULAR: tr("Funicular"), AERIAL_LIFT: tr("Cable car"), CABLE_CAR: tr("Cable car"),
};
const MODE_HUE = {
  HIGHSPEED_RAIL: "#b71c1c", LONG_DISTANCE: "#e53935", NIGHT_RAIL: "#1a237e", REGIONAL_FAST_RAIL: "#1565c0",
  REGIONAL_RAIL: "#1976d2", SUBURBAN: "#2e7d32", RAIL: "#1976d2", TRAM: "#ef6c00", BUS: "#d84315", COACH: "#4e342e",
  SUBWAY: "#6a1b9a", METRO: "#6a1b9a", FERRY: "#00838f", AIRPLANE: "#37474f",
};
// The means you can filter on, as Transitous `transitModes`. All on = no filter.
const MEANS = [
  { id: "train", label: tr("🚂 Train"), modes: "HIGHSPEED_RAIL,LONG_DISTANCE,NIGHT_RAIL,REGIONAL_FAST_RAIL,REGIONAL_RAIL,SUBURBAN,RAIL" },
  { id: "bus", label: tr("🚌 Bus"), modes: "BUS,COACH" },
  { id: "city", label: tr("🚋 Tram & metro"), modes: "TRAM,SUBWAY,METRO,FUNICULAR,AERIAL_LIFT,CABLE_CAR" },
  { id: "ferry", label: tr("⛴️ Ferry"), modes: "FERRY" },
];
const MEANS_KEY = "duo-route-means";
// Pinned journeys, on this phone only: { [trip id | "app"]: [{ id, it }] }.
// A pin is dropped once its journey has arrived.
const PINS_KEY = "duo-route-pins";

// ---------- small helpers ----------
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function button(cls, text, onClick) {
  const b = el("button", cls, text);
  b.type = "button";
  if (onClick) b.addEventListener("click", onClick);
  return b;
}
const pad = (n) => String(n).padStart(2, "0");

/** Wall-clock date and time of an instant in a time zone: { day: "YYYY-MM-DD", time: "HH:MM" }. */
function wall(iso, tz) {
  const p = {};
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz || HERE_TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  for (const { type, value } of f.formatToParts(new Date(iso))) p[type] = value;
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
/** Minutes a time zone is ahead of UTC at an instant. */
function offsetMin(ms, tz) {
  const w = wall(ms, tz);
  return Math.round((Date.parse(`${w.day}T${w.time}:00Z`) - Math.floor(ms / 60000) * 60000) / 60000);
}
/** The instant when the clock in `tz` shows `day` `time`. */
function zonedToIso(day, time, tz) {
  const guess = Date.parse(`${day}T${time}:00Z`);
  let ms = guess - offsetMin(guess, tz) * 60000;
  ms = guess - offsetMin(ms, tz) * 60000; // second pass settles a DST change in between
  return new Date(ms).toISOString();
}
function fmtDur(min) {
  const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
  return [d ? `${d} d` : "", h ? `${h} h` : "", m || (!d && !h) ? `${m} min` : ""].filter(Boolean).join(" ");
}
const fmtDayShort = (day) => new Date(day + "T12:00:00Z").toLocaleDateString(locale, { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });

// Leg times: real-time if known, else the timetable
const depOf = (leg) => leg.from.departure || leg.startTime;
const arrOf = (leg) => leg.to.arrival || leg.endTime;
const isRide = (leg) => !ON_FOOT.has(leg.mode);
const lineName = (leg) => leg.displayName || leg.routeShortName || leg.tripShortName || MODE_LABEL[leg.mode] || leg.mode;
const kindOf = (mode) => (mode === "AIRPLANE" ? "flight" : RAIL.has(mode) ? "train" : "transport");
const kindOfJourney = (rides) => rides.some((l) => l.mode === "AIRPLANE") ? "flight" : rides.some((l) => RAIL.has(l.mode)) ? "train" : "transport";
const journeyId = (it) => `${it.startTime}|${it.endTime}|${it.legs.map(lineName).join("/")}`;
/** When the last vehicle arrives (ms), or 0 for a malformed itinerary. */
function arrivalMs(it) {
  const last = it?.legs?.filter?.(isRide).at(-1);
  return last ? Date.parse(arrOf(last)) || 0 : 0;
}

function loadPins() {
  try {
    const v = JSON.parse(localStorage.getItem(PINS_KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}
function storePins(all) {
  try { localStorage.setItem(PINS_KEY, JSON.stringify(all)); } catch {}
}
/** All pins with the arrived ones dropped (and saved that way). */
function livePins() {
  const all = loadPins(), now = Date.now();
  let changed = false;
  for (const k of Object.keys(all)) {
    const was = Array.isArray(all[k]) ? all[k] : [];
    const keep = was.filter((p) => p?.id && arrivalMs(p.it) > now);
    if (keep.length !== all[k]?.length) changed = true;
    if (keep.length) all[k] = keep; else delete all[k];
  }
  if (changed) storePins(all);
  return all;
}

// Through the duo-photos Worker when there is one (`setProxy`): browsers can be
// refused by Transitous (CORS), and an error then only shows as "NetworkError".
// Straight from the browser otherwise, or if the Worker isn't updated yet.
let proxy = null;
async function getJson(path, params) {
  const qs = new URLSearchParams(params).toString();
  let proxyErr = null;
  if (proxy) {
    try { return await proxy(path, qs); } catch (err) { proxyErr = err; }
  }
  let r;
  try { r = await fetch(`${API}${path}?${qs}`); }
  catch { throw proxyErr ?? new Error(tr("Transitous can't be reached (blocked, offline, or it refused the request).")); }
  if (!r.ok) throw new Error(tr("Transitous answered {status}", { status: r.status }));
  return r.json();
}

/** Places matching `text`, stations first. */
async function geocode(text) {
  const hits = await getJson("/v1/geocode", { text, numResults: 20 });
  const rank = (m) => (m.modes?.length ? Math.min(...m.modes.map((x) => MODE_RANK[x] ?? 8)) : 99);
  return hits.sort((a, b) => rank(a) - rank(b) || (b.importance ?? 0) - (a.importance ?? 0)).slice(0, 6);
}
/**
 * Station / place suggestions under `input` as it's typed (2+ letters), from Transitous.
 * Wraps the input in a positioned box. `onPick(match)` runs when one is tapped, after
 * the input gets its name. `when()` false = stay quiet. `search()` looks up right away.
 */
export function placeSuggest(input, { onPick = () => {}, when = () => true } = {}) {
  const wrap = el("div", "rt-ac");
  input.replaceWith(wrap);
  input.autocomplete = "off";
  const list = el("ul", "rt-sugg");
  list.hidden = true;
  wrap.append(input, list);
  let timer = null, gen = 0;
  async function search(force = false) {
    const mine = ++gen;
    const q = input.value.trim();
    if (q.length < 2) { list.hidden = true; return []; }
    let hits = [];
    try { hits = await geocode(q); } catch { return []; }
    if (mine !== gen || (!force && document.activeElement !== input)) return hits;
    list.replaceChildren(...hits.map((m) => {
      const li = el("li");
      const b = button("rt-sugg-item");
      b.type = "button";
      b.tabIndex = -1;
      b.append(el("span", "rt-sugg-icon", m.type === "STOP" ? "🚉" : m.type === "ADDRESS" ? "🏠" : "📍"));
      const txt = el("span", "rt-sugg-text");
      txt.append(el("b", null, m.name), el("small", "muted", areaOf(m)));
      b.append(txt);
      // Keep the focus in the input, so its blur doesn't hide the list before the tap lands
      b.addEventListener("mousedown", (ev) => ev.preventDefault());
      b.addEventListener("click", () => {
        input.value = m.name;
        list.hidden = true;
        gen++;
        onPick(m);
      });
      li.append(b);
      return li;
    }));
    list.hidden = !hits.length;
    return hits;
  }
  input.addEventListener("input", () => {
    clearTimeout(timer);
    gen++;
    if (!when() || input.value.trim().length < 2) { list.hidden = true; return; }
    timer = setTimeout(search, 250);
  });
  input.addEventListener("blur", () => setTimeout(() => { list.hidden = true; }, 150));
  input.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && !list.hidden) { ev.preventDefault(); list.hidden = true; } });
  return { search: () => search(true), close: () => { gen++; list.hidden = true; } };
}

const areaOf = (m) => m.areas?.find((a) => a.adminLevel === 8 && !a.matched)?.name
  || m.areas?.find((a) => (a.adminLevel === 4 || a.adminLevel === 6) && !a.matched)?.name || m.country || "";

// =============================================================================
/**
 * `save(rows)` adds trip entries (without trip_id / created_by) to a trip, maybe
 * after asking which one. It returns (or resolves to) null when nothing was added,
 * else { outside, name }: whether some fall outside the trip's dates, and the
 * trip's name when it's worth saying (the dock app).
 * `view(trip)` returns the element; it's the same element every time, so a
 * re-render doesn't lose what's typed or found. `view(null)` is the dock app.
 */
export function createRoutes({ toast, save, transitFetch }) {
  if (transitFetch) proxy = transitFetch;
  let tripId = null;
  let picked = { from: null, to: null };     // geocode matches
  let results = [], cursors = {}, lastParams = null, searchGen = 0;
  let openIdx = null, openPin = null;
  const added = new Set();                    // "itinerary id/leg" already saved, to show ✓
  let means = new Set(MEANS.map((m) => m.id));
  try {
    const kept = JSON.parse(localStorage.getItem(MEANS_KEY) ?? "null");
    if (Array.isArray(kept) && kept.some((id) => means.has(id))) means = new Set(kept.filter((id) => means.has(id)));
  } catch {}

  // ----- form -----
  const root = el("div", "rt");
  const form = el("form", "rt-form");
  form.noValidate = true;

  function placeInput(key, label) {
    const input = el("input");
    input.type = "text";
    input.enterKeyHint = "next";
    input.placeholder = label;
    input.setAttribute("aria-label", label);
    const holder = el("div");
    holder.append(input);
    placeSuggest(input, {
      onPick: (m) => {
        picked[key] = m;
        if (key === "from") toInput.input.focus();
        else input.blur();
      },
    });
    input.addEventListener("input", () => { picked[key] = null; });
    return { wrap: holder.firstElementChild, input };
  }

  const fromInput = placeInput("from", tr("From"));
  const toInput = placeInput("to", tr("To"));
  const swap = button("icon-btn small rt-swap", "⇅", () => {
    [fromInput.input.value, toInput.input.value] = [toInput.input.value, fromInput.input.value];
    picked = { from: picked.to, to: picked.from };
  });
  swap.setAttribute("aria-label", tr("Swap"));
  const places = el("div", "rt-places");
  places.append(fromInput.wrap, toInput.wrap, swap);

  const dateIn = el("input");
  dateIn.type = "date";
  dateIn.setAttribute("aria-label", tr("Date"));
  const timeIn = el("input");
  timeIn.type = "time";
  timeIn.setAttribute("aria-label", tr("Time"));
  const whenSel = el("select");
  whenSel.append(new Option(tr("Depart at"), "dep"), new Option(tr("Arrive by"), "arr"));
  whenSel.setAttribute("aria-label", tr("Depart or arrive"));
  const when = el("div", "rt-when");
  when.append(whenSel, dateIn, timeIn);

  // Means: from "all", the first tap keeps only that one; then taps add or remove,
  // and removing the last one goes back to all.
  const meansRow = el("div", "chips rt-means");
  meansRow.setAttribute("role", "group");
  meansRow.setAttribute("aria-label", tr("Means of transport"));
  const meansBtns = MEANS.map((m) => {
    const b = button("chip", m.label, () => {
      if (means.size === MEANS.length) means = new Set([m.id]);
      else if (means.has(m.id)) means.delete(m.id);
      else means.add(m.id);
      if (!means.size) means = new Set(MEANS.map((x) => x.id));
      try { localStorage.setItem(MEANS_KEY, JSON.stringify([...means])); } catch {}
      paintMeans();
      if (lastParams) search(); // already searched: search again with the new means
    });
    meansRow.append(b);
    return [m.id, b];
  });
  function paintMeans() {
    const all = means.size === MEANS.length;
    for (const [id, b] of meansBtns) {
      const on = !all && means.has(id);
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", String(on));
    }
  }
  paintMeans();
  const meansParam = () => (means.size === MEANS.length ? null
    : MEANS.filter((m) => means.has(m.id)).map((m) => m.modes).join(","));

  const go = el("button", "primary rt-go", tr("Search"));
  go.type = "submit";
  form.append(places, when, meansRow, go);

  const pinBox = el("div", "rt-pins");
  pinBox.hidden = true;
  const status = el("p", "muted center rt-status");
  status.setAttribute("aria-live", "polite");
  const list = el("div", "rt-results");
  const credit = el("p", "muted small-note rt-credit");
  const a = el("a", null, "Transitous");
  a.href = "https://transitous.org/sources/";
  a.target = "_blank";
  a.rel = "noopener";
  credit.append(tr("Routes by "), a, tr(", from open timetable data. Check with the operator before you travel."));
  root.append(pinBox, form, status, list, credit);

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    search();
  });

  // ----- searching -----
  /** A typed place nobody picked from the list: take the best match. */
  async function resolve(key, input) {
    if (picked[key]) return picked[key];
    const q = input.value.trim();
    if (!q) return null;
    const [m] = await geocode(q);
    if (m) { picked[key] = m; input.value = m.name; }
    return m ?? null;
  }
  const placeParam = (m) => `${m.lat},${m.lon}`;

  async function search(cursor, dir) {
    if (!navigator.onLine) return showStatus(tr("Searching routes needs a connection."));
    const gen = ++searchGen;
    go.disabled = true;
    if (!cursor) { list.replaceChildren(); openIdx = null; }
    showStatus(tr("Searching…"));
    try {
      let params;
      if (cursor) params = { ...lastParams, pageCursor: cursor };
      else {
        const [from, to] = await Promise.all([resolve("from", fromInput.input), resolve("to", toInput.input)])
          .catch((err) => { throw new Error(tr("looking up the places: {x}", { x: err.message })); });
        if (!from || !to) return showStatus(!fromInput.input.value.trim() || !toInput.input.value.trim()
          ? tr("Type where from and where to.") : tr("Couldn't find {x}.", { x: !from ? fromInput.input.value : toInput.input.value }));
        if (!dateIn.value || !timeIn.value) return showStatus(tr("Pick a date and a time."));
        // The time typed is on the clock of the place it's about
        const tz = (whenSel.value === "arr" ? to.tz : from.tz) || HERE_TZ;
        params = {
          fromPlace: placeParam(from), toPlace: placeParam(to),
          time: zonedToIso(dateIn.value, timeIn.value, tz),
          arriveBy: String(whenSel.value === "arr"),
          numItineraries: "5",
        };
        const modes = meansParam();
        if (modes) params.transitModes = modes;
        lastParams = params;
      }
      const data = await getJson("/v6/plan", params)
        .catch((err) => { throw new Error(tr("searching connections: {x}", { x: err.message })); });
      if (gen !== searchGen) return;
      const found = (data.itineraries ?? []).filter((it) => it.legs?.some(isRide));
      if (dir === "prev") { cursors.prev = data.previousPageCursor; results = [...found, ...results]; openIdx = openIdx == null ? null : openIdx + found.length; }
      else if (dir === "next") { cursors.next = data.nextPageCursor; results = [...results, ...found]; }
      else { cursors = { prev: data.previousPageCursor, next: data.nextPageCursor }; results = found; }
      showStatus(results.length ? "" : tr("No connections found. Try another time, or a nearby station."));
      renderResults();
    } catch (err) {
      if (gen === searchGen) showStatus(tr("Couldn't search: {x}", { x: err.message }));
    } finally {
      if (gen === searchGen) go.disabled = false;
    }
  }
  function showStatus(text) {
    status.textContent = text;
    status.hidden = !text;
  }

  // ----- results -----
  const startName = () => picked.from?.name ?? tr("Start");
  const endName = () => picked.to?.name ?? tr("Destination");
  const stopName = (p) => (p.name === "START" ? startName() : p.name === "END" ? endName() : p.name);
  const legKey = (it, i) => `${it.startTime}|${it.endTime}|${it.legs.map(lineName).join("/")}|${i}`;

  function renderResults() {
    if (!results.length) return list.replaceChildren();
    const out = [];
    if (cursors.prev) out.push(button("small rt-more", tr("↑ Earlier"), () => search(cursors.prev, "prev")));
    results.forEach((it, i) => out.push(card(it, {
      open: openIdx === i,
      toggle: () => { openIdx = openIdx === i ? null : i; renderResults(); },
    })));
    if (cursors.next) out.push(button("small rt-more", tr("↓ Later"), () => search(cursors.next, "next")));
    list.replaceChildren(...out);
  }

  // ----- pins -----
  const pinsHere = () => (livePins()[tripId] ?? []).sort((a, b) => Date.parse(a.it.startTime) - Date.parse(b.it.startTime));
  const isPinned = (it) => pinsHere().some((p) => p.id === journeyId(it));
  function togglePin(it) {
    const all = livePins(), id = journeyId(it);
    const mine = all[tripId] ?? [];
    if (mine.some((p) => p.id === id)) {
      all[tripId] = mine.filter((p) => p.id !== id);
      if (openPin === id) openPin = null;
    } else {
      // Keep the place names: "START"/"END" only make sense next to this search
      const copy = structuredClone(it);
      for (const leg of copy.legs) for (const p of [leg.from, leg.to]) p.name = stopName(p);
      all[tripId] = [...mine, { id, it: copy }];
      toast(tr("Pinned 📌 It stays here until the journey is over."));
    }
    if (!all[tripId].length) delete all[tripId];
    storePins(all);
    renderPins();
    renderResults();
  }
  function renderPins() {
    const mine = pinsHere();
    pinBox.hidden = !mine.length;
    if (!mine.length) return pinBox.replaceChildren();
    pinBox.replaceChildren(el("h3", "rt-pins-title muted", tr("📌 Pinned")), ...mine.map((p) => card(p.it, {
      open: openPin === p.id,
      toggle: () => { openPin = openPin === p.id ? null : p.id; renderPins(); },
      pinned: true,
    })));
  }

  function pill(leg) {
    const p = el("span", "rt-pill", lineName(leg));
    p.style.background = leg.routeColor ? `#${leg.routeColor}` : MODE_HUE[leg.mode] ?? "#546e7a";
    p.style.color = leg.routeTextColor ? `#${leg.routeTextColor}` : "#fff";
    return p;
  }

  /** "08:12" on the station's clock, with "+1" when it's another day than the search date. */
  function timeAt(iso, tz, refDay) {
    const w = wall(iso, tz);
    const s = el("span", "rt-t", w.time);
    if (refDay && w.day !== refDay) s.append(el("sup", null, w.day > refDay ? "+1" : "−1"));
    return s;
  }

  /** A journey: { open, toggle, pinned } — pinned ones always say their day. */
  function card(it, { open, toggle, pinned }) {
    const rides = it.legs.filter(isRide);
    const first = rides[0], last = rides.at(-1);
    const depTz = first.from.tz, arrTz = last.to.tz;
    const refDay = wall(depOf(first), depTz).day;
    const c = el("section", "rt-card" + (open ? " open" : "") + (pinned ? " pinned" : ""));
    const head = button("rt-card-head");
    head.setAttribute("aria-expanded", String(open));
    const times = el("div", "rt-times");
    const late = (leg, k) => (k === "dep" ? leg.from.departure && leg.from.scheduledDeparture && leg.from.departure !== leg.from.scheduledDeparture
      : leg.to.arrival && leg.to.scheduledArrival && leg.to.arrival !== leg.to.scheduledArrival);
    const t1 = timeAt(depOf(first), depTz), t2 = timeAt(arrOf(last), arrTz, refDay);
    if (late(first, "dep")) t1.classList.add("late");
    if (late(last, "arr")) t2.classList.add("late");
    times.append(t1, el("span", "muted", " → "), t2);
    const dayNote = pinned || refDay !== dateIn.value ? fmtDayShort(refDay) : null;
    const meta = el("div", "rt-meta muted", [
      dayNote,
      fmtDur(Math.round(it.duration / 60)),
      it.transfers ? tr(it.transfers > 1 ? "{n} changes" : "1 change", { n: it.transfers }) : tr("Direct"),
    ].filter(Boolean).join(" · "));
    const pills = el("div", "rt-pills");
    pills.append(...rides.map(pill));
    // The stations you get on and off at: they can differ from what was typed
    const where = el("div", "rt-where", `${stopName(first.from)} → ${stopName(last.to)}`);
    head.append(times, meta, where, pills);
    head.addEventListener("click", toggle);
    c.append(head);
    if (open) c.append(detail(it, refDay));
    return c;
  }

  function detail(it, refDay) {
    const box = el("div", "rt-detail");
    const legs = it.legs;
    const rides = legs.filter(isRide);
    legs.forEach((leg, i) => {
      if (!isRide(leg)) {
        // Walks to the first and from the last vehicle; changes are shown as the wait
        const min = Math.round(leg.duration / 60);
        if ((i === 0 || i === legs.length - 1) && min >= 2) box.append(el("div", "rt-walk muted", tr("🚶 {n} min walk", { n: min })));
        return;
      }
      const row = el("div", "rt-leg");
      row.style.setProperty("--line", MODE_HUE[leg.mode] ?? "#546e7a");
      const body = el("div", "rt-leg-body");
      const stop = (p, iso, cls) => {
        const s = el("div", "rt-stop " + cls);
        s.append(timeAt(iso, p.tz, refDay), el("b", null, stopName(p)));
        if (p.track) s.append(el("span", "muted", tr(" · Pl. {x}", { x: p.track })));
        return s;
      };
      const line = el("div", "rt-line");
      line.append(pill(leg));
      const info = [leg.headsign ? tr("to {x}", { x: leg.headsign }) : null, leg.agencyName].filter(Boolean).join(" · ");
      if (info) line.append(el("span", "muted", info));
      body.append(stop(leg.from, depOf(leg), "dep"), line, stop(leg.to, arrOf(leg), "arr"));
      const key = legKey(it, i);
      const add = button("icon-btn small add-btn rt-add", added.has(key) ? "✓" : "+", async () => {
        if (!(await saved([legEntry(leg)]))) return;
        added.add(key);
        add.textContent = "✓";
      });
      add.setAttribute("aria-label", tr("Add this leg to the plan"));
      row.append(body, add);
      box.append(row);
      // The wait before the next vehicle
      const next = legs.slice(i + 1).find(isRide);
      if (next) {
        const wait = Math.round((Date.parse(depOf(next)) - Date.parse(arrOf(leg))) / 60000);
        const txt = next.interlineWithPreviousLeg ? tr("Stay on board in {x}", { x: stopName(leg.to) })
          : tr("⏳ {d} to change in {x}", { d: fmtDur(Math.max(wait, 0)), x: stopName(leg.to) });
        box.append(el("div", "rt-change muted", txt));
      }
    });
    const acts = el("div", "rt-actions");
    const pin = button("small rt-pin", isPinned(it) ? tr("Unpin") : tr("📌 Pin"), () => togglePin(it));
    acts.append(pin);
    const allKey = legKey(it, "all");
    const one = button("small", added.has(allKey) ? tr("Added ✓") : tr("Add as one entry"), async () => {
      if (!(await saved([journeyEntry(it)]))) return;
      added.add(allKey);
      one.textContent = tr("Added ✓");
    });
    acts.append(one);
    if (rides.length > 1) {
      const eachKey = legKey(it, "each");
      const each = button("primary small", added.has(eachKey) ? tr("Added ✓") : tr("Add {n} legs", { n: rides.length }), async () => {
        if (!(await saved(rides.map(legEntry)))) return;
        added.add(eachKey);
        each.textContent = tr("Added ✓");
      });
      acts.append(each);
    }
    box.append(acts);
    return box;
  }

  // ----- what gets saved -----
  async function saved(rows) {
    const res = await save(rows);
    if (!res) return false;
    if (res.name) toast(res.outside ? tr("Added to {name}, outside its dates: it's at the bottom of Plan.", { name: res.name }) : tr("Added to {name} ✓", { name: res.name }));
    else if (res.outside) toast(tr("Added outside the trip dates: it's at the bottom of Plan."));
    else toast(rows.length > 1 ? tr("{n} legs added to the plan", { n: rows.length }) : tr("Added to the plan"));
    return true;
  }
  /** Departure → arrival as a plan entry's day, times and time-zone shift. */
  function timing(depIso, depTz, arrIso, arrTz) {
    const d = wall(depIso, depTz), a = wall(arrIso, arrTz);
    const shift = offsetMin(Date.parse(arrIso), arrTz) - offsetMin(Date.parse(depIso), depTz);
    return {
      day: d.day, time: d.time, end_time: a.time,
      tz_shift_min: shift,
      duration_min: Math.max(1, Math.round((Date.parse(arrIso) - Date.parse(depIso)) / 60000)),
    };
  }
  const pl = (p) => (p.track ? tr("Pl. {x}", { x: p.track }) : null);

  function legEntry(leg) {
    const from = stopName(leg.from), to = stopName(leg.to);
    const notes = [
      [leg.headsign ? tr("to {x}", { x: leg.headsign }) : null, leg.agencyName].filter(Boolean).join(" · "),
      pl(leg.from) && pl(leg.to) ? `${pl(leg.from)} → ${pl(leg.to)}` : pl(leg.from) ?? pl(leg.to),
    ].filter(Boolean).join("\n");
    return {
      kind: kindOf(leg.mode),
      title: `${lineName(leg)} ${from} → ${to}`.slice(0, 200),
      ...timing(depOf(leg), leg.from.tz, arrOf(leg), leg.to.tz),
      place: from.slice(0, 300),
      ...(kindOf(leg.mode) === "train" ? { place_to: to.slice(0, 300) } : {}),
      lat: leg.from.lat ?? null, lng: leg.from.lon ?? null,
      notes: notes || null,
    };
  }

  function journeyEntry(it) {
    const rides = it.legs.filter(isRide);
    const first = rides[0], last = rides.at(-1);
    const from = stopName(first.from), to = stopName(last.to);
    // One line per vehicle: "08:12 IC 1 Lausanne → Bern (Pl. 7)"
    const lines = rides.map((l) => {
      const t = wall(depOf(l), l.from.tz).time;
      const p = pl(l.from);
      return `${t} ${lineName(l)} ${stopName(l.from)} → ${stopName(l.to)}${p ? ` (${p})` : ""}`;
    });
    return {
      kind: kindOfJourney(rides),
      title: `${from} → ${to}`.slice(0, 200),
      ...timing(depOf(first), first.from.tz, arrOf(last), last.to.tz),
      place: from.slice(0, 300),
      ...(kindOfJourney(rides) === "train" ? { place_to: to.slice(0, 300) } : {}),
      lat: first.from.lat ?? null, lng: first.from.lon ?? null,
      notes: lines.join("\n").slice(0, 4000) || null,
    };
  }

  // ----- showing the tab -----
  function view(t) {
    const key = t?.id ?? "app";
    if (key !== tripId) {
      // Another trip: start over, on its first day (or today, during the trip)
      t ??= {};
      tripId = key;
      picked = { from: null, to: null };
      results = []; cursors = {}; openIdx = null; lastParams = null;
      searchGen++;
      fromInput.input.value = "";
      toInput.input.value = "";
      const today = new Date().toLocaleDateString("en-CA");
      const inTrip = t.start_date && t.start_date <= today && today <= t.end_date;
      dateIn.value = !t.start_date || inTrip || t.start_date < today ? today : t.start_date;
      const now = new Date();
      timeIn.value = dateIn.value === today ? `${pad(now.getHours())}:${pad(now.getMinutes())}` : "08:00";
      whenSel.value = "dep";
      showStatus("");
      list.replaceChildren();
      openPin = null;
    }
    renderPins(); // also drops the journeys that have arrived since
    return root;
  }

  return { view };
}
