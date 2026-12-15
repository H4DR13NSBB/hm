// =============================================================================
// Trips tab: trip cards -> Plan (day-by-day), Ideas, Map, Packing, Money.
// Both people can edit everything; changes sync live.
// =============================================================================

import { tr, locale } from "./i18n.js";
import { remapRows } from "./offline.js";
import { createRoutes, placeSuggest } from "./routes.js";

const $ = (id) => document.getElementById(id);

export const KINDS = {
  flight:    { icon: "✈️", label: tr("Flight") },
  stay:      { icon: "🛏️", label: tr("Stay") },
  activity:  { icon: "🎟️", label: tr("Activity") },
  food:      { icon: "🍽️", label: tr("Food") },
  train:     { icon: "🚂", label: tr("Train") },
  transport: { icon: "🚌", label: tr("Transport") },
  place:     { icon: "📍", label: tr("Place") },
  other:     { icon: "📝", label: tr("Other") },
};
// Ticket status of an entry, and for trains also the seat reservation: "need" (still to
// book), "got" (booked) or "none" (not needed); null = not said yet.
// The card's right edge shows the worst of them: red need, orange not said, green done.
// Stays (hotels...) have no ticket: "na", no edge colour.
const TICKETS = ["need", "got", "none"];
function bookingState(e) {
  if (e.kind === "stay") return "na";
  const vals = [e.ticket, ...(e.kind === "train" ? [e.seat] : [])];
  if (vals.includes("need")) return "need";
  if (vals.some((v) => !TICKETS.includes(v))) return "unset";
  return "done";
}
// These have a departure and an arrival; everything else just a duration
const TRAVEL = new Set(["flight", "train", "transport"]);
const CURRENCIES = ["USD", "CHF"];
const SEGMENTS = ["plan", "day", "ideas", "routes", "map", "packing", "money"];
// Timetable: pixels per hour
const HOUR_PX = 56;
// Card gradients to pick from, as hues: rose, coral, amber, lime, green, teal, blue, purple
const HUES = [345, 15, 35, 75, 130, 175, 215, 270];
// Older trips without a picked colour keep the one derived from their id
export const hueOf = (t) => t.hue ?? (t.id * 67) % 360;
const LEAFLET_JS = "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js";
const LEAFLET_CSS = "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css";

// ---------- small helpers ----------
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
const localToday = () => new Date().toLocaleDateString("en-CA"); // YYYY-MM-DD
function addDays(day, n) {
  const d = new Date(day + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const fmt = (day, opts) => new Date(day + "T12:00:00Z").toLocaleDateString(locale, { timeZone: "UTC", ...opts });
const fmtDay = (day) => fmt(day, { weekday: "short", day: "numeric", month: "short" });
function fmtRange(a, b) {
  const sameYear = a.slice(0, 4) === b.slice(0, 4);
  return `${fmt(a, { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) })} – ${fmt(b, { day: "numeric", month: "short", year: "numeric" })}`;
}
const tripDates = (t) => (t.start_date ? fmtRange(t.start_date, t.end_date) : "");
function tripDays(t) {
  if (!t.start_date) return []; // trip idea, no dates yet
  const n = Math.min(daysBetween(t.start_date, t.end_date), 90);
  return Array.from({ length: n + 1 }, (_, i) => addDays(t.start_date, i));
}
function countdown(t) {
  const today = localToday();
  if (t.start_date > today) {
    const n = daysBetween(today, t.start_date);
    return n === 1 ? tr("Tomorrow") : tr("In {n} days", { n });
  }
  if (t.end_date >= today) return tr("Now ✈️");
  return "";
}
const money = (cents, cur) =>
  new Intl.NumberFormat(locale, { style: "currency", currency: cur }).format(Math.round(cents) / 100);
const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const clock = (min) => {
  const m = ((min % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};
function fmtDur(min) {
  const h = Math.floor(min / 60), m = min % 60;
  return h ? `${h} h${m ? " " + String(m).padStart(2, "0") : ""}` : `${m} min`;
}
/** Departure to arrival, allowing for overnight trips and a time zone change. */
function travelMinutes(dep, arr, shift) {
  if (!dep || !arr) return null;
  let d = toMin(arr) - toMin(dep) - (shift ?? 0);
  while (d <= 0) d += 1440;
  return d;
}
/** When an entry starts and ends, in minutes on the local clock (null if it has no day or time). */
function spanOf(e) {
  if (!e.day || !e.time) return null;
  const start = daysBetween("1970-01-01", e.day) * 1440 + toMin(e.time);
  return { start, end: start + (e.duration_min ?? 0) };
}
function nowMinutes() {
  const d = new Date();
  return daysBetween("1970-01-01", localToday()) * 1440 + d.getHours() * 60 + d.getMinutes();
}
/** A stay's nights (check-in to check-out), 0 if it's not a stay over several days. */
const nightsOf = (e) => (e.kind === "stay" && e.day && e.end_day > e.day ? daysBetween(e.day, e.end_day) : 0);
const fmtNights = (n) => (n === 1 ? tr("1 night") : tr("{n} nights", { n }));
const byTime = (a, b) => (a.time ?? "99").localeCompare(b.time ?? "99") || a.created_at.localeCompare(b.created_at);
function normalizeUrl(s) {
  s = (s ?? "").trim();
  if (!s) return null;
  return /^https?:\/\//i.test(s) ? s : "https://" + s;
}

// ---------- Google Maps links & geocoding ----------
function coordsFromUrl(url) {
  const m = url.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/) // exact place position
    || url.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/)                    // map centre
    || url.match(/\/search\/(-?\d+\.\d+),\+?\s*(-?\d+\.\d+)/);     // dropped pin
  return m ? { lat: +m[1], lng: +m[2] } : null;
}
/** What can be read from a full Google Maps URL: name, coordinates, search text. */
export function infoFromMapsUrl(url) {
  const out = {};
  try {
    const u = new URL(url);
    const m = u.pathname.match(/\/maps\/place\/([^/]+)/);
    if (m) out.title = decodeURIComponent(m[1].replace(/\+/g, " "));
    Object.assign(out, coordsFromUrl(url) ?? {});
    const q = u.searchParams.get("q") || u.searchParams.get("query");
    if (q) {
      const qc = q.match(/^\s*(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)\s*$/);
      if (qc && out.lat == null) { out.lat = +qc[1]; out.lng = +qc[2]; }
      else if (!qc) out.query = q;
    }
  } catch {}
  return out;
}
/** Split pasted share text ("Name\nAddress\nhttps://...") into its parts. */
export function parseSharedText(text) {
  const url = text.match(/https?:\/\/\S+/)?.[0].replace(/[)\]>,.]+$/, "") ?? null;
  const lines = (url ? text.replace(url, "") : text).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return { url, title: lines[0] ?? null, place: lines[1] ?? null };
}

// OpenStreetMap's free geocoder allows ~1 request/second: queue them.
let geoQueue = Promise.resolve();
function geocode(query, near) {
  const run = async () => {
    const tryQ = async (q) => {
      const r = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(q)}`,
        { headers: { "Accept-Language": "en" } });
      if (!r.ok) return null;
      const [hit] = await r.json();
      return hit ? { lat: +hit.lat, lng: +hit.lon, label: hit.display_name } : null;
    };
    let hit = near ? await tryQ(`${query}, ${near}`) : null;
    if (!hit) {
      if (near) await new Promise((r) => setTimeout(r, 1100));
      hit = await tryQ(query);
    }
    return hit;
  };
  const p = geoQueue.then(run, run);
  geoQueue = p.catch(() => {}).then(() => new Promise((r) => setTimeout(r, 1100)));
  return p.catch(() => null);
}
/** Street address at a point ("84 Rua de Belém, Lisbon"), or null. */
export function reverseGeocode(lat, lng) {
  const run = async () => {
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&lat=${lat}&lon=${lng}`,
      { headers: { "Accept-Language": "en" } });
    if (!r.ok) return null;
    const { address: a } = await r.json();
    if (!a) return null;
    const street = [a.house_number, a.road].filter(Boolean).join(" ");
    const town = a.city || a.town || a.village || a.suburb;
    return [street, town].filter(Boolean).join(", ") || null;
  };
  const p = geoQueue.then(run, run);
  geoQueue = p.catch(() => {}).then(() => new Promise((r) => setTimeout(r, 1100)));
  return p.catch(() => null);
}

// Leaflet (the map library) is loaded the first time a map is shown. Also used by stickers.js.
let leafletPromise = null;
export function loadLeaflet() {
  if (window.L) return Promise.resolve();
  leafletPromise ??= new Promise((resolve, reject) => {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = LEAFLET_CSS;
    document.head.append(css);
    const s = document.createElement("script");
    s.src = LEAFLET_JS;
    s.onload = resolve;
    s.onerror = () => { leafletPromise = null; reject(new Error(tr("Couldn't load the map"))); };
    document.head.append(s);
  });
  return leafletPromise;
}

// =============================================================================
// `offline` (offline.js) keeps a copy on the phone and an outbox, so trips work offline.
export function createTrips({ sb, getMe, getMembers, colorOf, toast, resolveMapsLink, offline, transitFetch }) {
  const trips = new Map();
  const entries = new Map();
  const expenses = new Map();
  const packLists = new Map();  // trip id -> list row
  const packItems = new Map();  // list_items row id -> row
  let currentId = null;
  let segment = "plan";
  let channel = null, clockTimer = null;
  let map = null, mapLayer = null, mapFittedFor = null;
  let ttDay = null; // day shown in the timetable

  let savedSeg = null;
  try { savedSeg = localStorage.getItem("duo-trip-seg"); } catch {}
  if (SEGMENTS.includes(savedSeg)) segment = savedSeg;

  // Routes tab: a journey found there is added to the open trip's plan
  const routes = createRoutes({
    toast, transitFetch,
    save: (rows) => (trips.has(currentId) ? { outside: addEntries(currentId, rows) } : null),
  });
  /** Adds plan entries to a trip; true if some fall outside its dates. */
  function addEntries(tid, rows) {
    for (const row of rows) {
      const data = offline.insert("trip_entries", { ...row, trip_id: tid, created_by: getMe().id });
      entries.set(data.id, data);
    }
    render();
    const days = tripDays(trips.get(tid));
    return rows.some((r) => !days.includes(r.day));
  }

  // ---------- lifecycle ----------
  async function start() {
    await load();
    let savedTrip = null;
    try { savedTrip = Number(localStorage.getItem("duo-trip")); } catch {}
    if (trips.has(savedTrip)) { currentId = savedTrip; render(); }
    const on = (table, fn) => ["postgres_changes", { event: "*", schema: "public", table }, fn];
    channel = sb.channel("trips")
      .on(...on("trips", (p) => applyRow(trips, p)))
      .on(...on("trip_entries", (p) => applyRow(entries, p)))
      .on(...on("trip_expenses", (p) => applyRow(expenses, p)))
      .on(...on("lists", (p) => {
        if (p.eventType === "DELETE") {
          for (const [tid, l] of packLists) if (l.id === p.old.id) packLists.delete(tid);
        } else if (p.new.trip_id != null) packLists.set(p.new.trip_id, p.new);
        else return;
        render();
      }))
      .on(...on("list_items", (p) => {
        if (p.eventType === "DELETE") { if (!packItems.delete(p.old.id)) return; }
        else if (isPackList(p.new.list_id)) packItems.set(p.new.id, p.new);
        else return;
        render();
      }))
      .subscribe();
    // Keep "Happening now / Next up" on the trips list current
    clearInterval(clockTimer);
    clockTimer = setInterval(() => {
      if (!trips.has(currentId)) renderHome();
      else if (segment === "day") render(); // move the "now" line
    }, 60_000);
  }

  function stop() {
    if (channel) sb.removeChannel(channel);
    channel = null;
    clearInterval(clockTimer);
    for (const m of [trips, entries, expenses, packLists, packItems]) m.clear();
    currentId = null;
    mapFittedFor = null;
    render();
  }

  async function load() {
    const res = await Promise.all(["trips", "trip_entries", "trip_expenses", "lists", "list_items"].map(offline.select));
    const bad = res.find((r) => r.error);
    if (bad) return toast(tr("Couldn't load trips: ") + bad.error.message);
    const [t, e, x, l, li] = res.map((r) => r.data);
    for (const m of [trips, entries, expenses, packLists, packItems]) m.clear();
    t.forEach((r) => trips.set(r.id, r));
    e.forEach((r) => entries.set(r.id, r));
    x.forEach((r) => expenses.set(r.id, r));
    l.filter((r) => r.trip_id != null).forEach((r) => packLists.set(r.trip_id, r));
    li.filter((r) => isPackList(r.list_id)).forEach((r) => packItems.set(r.id, r));
    render();
  }

  // Something made offline reached the server: switch to its real id
  offline.on("inserted", (temp, row) => {
    for (const m of [trips, entries, expenses, packItems]) remapRows(m, temp, row);
    // packing lists are keyed by trip id
    for (const [tid, l] of [...packLists]) {
      if (l.id === temp) packLists.set(tid, { ...row, ...l, id: row.id });
      if (tid === temp) { packLists.delete(tid); packLists.set(row.id, { ...l, trip_id: row.id }); }
    }
    if (currentId === temp) {
      currentId = row.id;
      try { localStorage.setItem("duo-trip", String(row.id)); } catch {}
    }
    if (mapFittedFor === temp) mapFittedFor = row.id;
    render();
  });

  function applyRow(m, p) {
    if (p.eventType === "DELETE") m.delete(p.old.id);
    else m.set(p.new.id, p.new);
    render();
  }

  const isPackList = (listId) => [...packLists.values()].some((l) => l.id === listId);
  const entriesOf = (tid) => [...entries.values()].filter((e) => e.trip_id === tid);
  const memberName = (id) => getMembers().find((m) => m.user_id === id)?.display_name ?? tr("Someone");

  /** Called when the Trips tab becomes visible (the map needs a resize nudge). */
  function onShow() {
    if (map && segment === "map") setTimeout(() => map.invalidateSize(), 0);
  }

  // ---------- rendering ----------
  function render() {
    const t = trips.get(currentId);
    $("trips-home").hidden = !!t;
    $("trip-detail").hidden = !t;
    if (t) renderDetail(t);
    else renderHome();
  }

  function renderHome() {
    currentId = null;
    const today = localToday();
    const all = [...trips.values()];
    const upcoming = all.filter((t) => t.end_date && t.end_date >= today).sort((a, b) => a.start_date.localeCompare(b.start_date));
    const past = all.filter((t) => t.end_date && t.end_date < today).sort((a, b) => b.start_date.localeCompare(a.start_date));
    const ideas = all.filter((t) => !t.start_date).sort((a, b) => a.created_at.localeCompare(b.created_at));
    const out = upcoming.map((t) => card(t));
    if (ideas.length) out.push(el("h3", "trips-subhead", tr("Trip ideas")), ...ideas.map((t) => card(t)));
    if (past.length) out.push(el("h3", "trips-subhead", tr("Past trips")), ...past.map((t) => card(t)));
    $("trip-cards").replaceChildren(...out);
    $("trips-empty").hidden = all.length > 0;
    const now = nowCard(all.filter((t) => t.start_date && t.start_date <= today && t.end_date >= today));
    $("trip-now").replaceChildren(...(now ? [now] : []));
  }

  /** During a trip: what's happening right now, or else the next thing coming up. */
  function nowCard(ongoing) {
    const now = nowMinutes();
    let active = null, next = null, nextKey = Infinity;
    for (const t of ongoing) {
      for (const e of entriesOf(t.id)) {
        if (!e.day) continue;
        const s = spanOf(e);
        if (s && s.start <= now && now < s.end && (!active || s.start > spanOf(active).start)) active = e;
        // Untimed entries count from the end of their day, as in the plan, and only from tomorrow on
        const key = s ? s.start : daysBetween("1970-01-01", e.day) * 1440 + 1439.5;
        if (key > now && (s || e.day > localToday()) && key < nextKey) { next = e; nextKey = key; }
      }
    }
    const e = active ?? next;
    if (!e) return null;
    const s = spanOf(e);
    let when;
    if (active) when = tr("Until {t}", { t: TRAVEL.has(e.kind) && e.end_time ? e.end_time.slice(0, 5) : clock(s.end) });
    else if (e.day === localToday()) when = tr("In {d}", { d: fmtDur(s.start - now) });
    else if (e.day === addDays(localToday(), 1)) when = tr("Tomorrow");
    else when = fmtDay(e.day);
    const box = el("section", "trip-now");
    const head = el("div", "trip-now-head");
    head.append(el("span", "trip-now-label", active ? tr("Happening now") : tr("Next up")));
    const more = [ongoing.length > 1 ? trips.get(e.trip_id)?.name : null, when].filter(Boolean).join(" · ");
    head.append(el("span", "muted", more));
    box.style.setProperty("--hue", hueOf(trips.get(e.trip_id)));
    const c = entryCard(e, false, () => { openTrip(e.trip_id); openEntry(e); });
    // Fill the card as far as we are through it
    if (active) {
      c.classList.add("live");
      c.style.setProperty("--progress", `${Math.round(((now - s.start) / (s.end - s.start)) * 100)}%`);
    }
    box.append(head, c);
    return box;
  }

  function card(t, onClick = () => openTrip(t.id)) {
    const b = el("button", "trip-card");
    b.type = "button";
    b.style.setProperty("--hue", hueOf(t));
    const badge = countdown(t);
    const top = el("div", "trip-card-top");
    top.append(el("span", "trip-card-name", t.name));
    if (badge) top.append(el("span", "trip-badge", badge));
    b.append(top, el("div", "trip-card-sub", [t.destination, tripDates(t)].filter(Boolean).join(" · ")));
    b.addEventListener("click", onClick);
    return b;
  }

  function openTrip(id) {
    currentId = id;
    try { localStorage.setItem("duo-trip", String(id)); } catch {}
    render();
    $("trip-body").scrollTop = 0;
  }

  function renderDetail(t) {
    $("trip-name").textContent = t.name;
    $("trip-sub").textContent = [t.destination, tripDates(t), countdown(t)].filter(Boolean).join(" · ");
    for (const b of $("trip-segments").querySelectorAll("[data-seg]")) {
      b.setAttribute("aria-selected", String(b.dataset.seg === segment));
    }
    $("trip-body").hidden = segment === "map";
    $("trip-map-wrap").hidden = segment !== "map";
    $("pack-add").hidden = segment !== "packing";
    $("idea-paste").hidden = segment !== "ideas";

    const body = $("trip-body");
    if (segment === "plan") body.replaceChildren(...renderPlan(t));
    else if (segment === "day") {
      const top = body.scrollTop;
      body.replaceChildren(...renderTimetable(t));
      body.scrollTop = top;
    }
    else if (segment === "ideas") body.replaceChildren(...renderIdeas(t));
    else if (segment === "routes") {
      // Same element every time: leave it in place so typing and results survive live updates
      const v = routes.view(t);
      if (body.firstElementChild !== v || body.childElementCount !== 1) body.replaceChildren(v);
    }
    else if (segment === "packing") body.replaceChildren(...renderPacking(t));
    else if (segment === "money") body.replaceChildren(...renderMoney(t));
    else if (segment === "map") renderMap(t);
  }

  // ----- Plan -----
  function renderPlan(t) {
    const days = tripDays(t);
    const mine = entriesOf(t.id);
    const out = days.map((d, i) => {
      const sec = el("section", "plan-day");
      const head = el("div", "plan-day-head");
      head.append(el("h3", null, tr("Day {n}", { n: i + 1 })), el("span", "muted", fmtDay(d)), addButton(tr("Add to this day"), () => openEntry({ trip_id: t.id, day: d, kind: "activity" })));
      sec.append(head);
      // Stays over several nights: the morning you leave at the top of the day,
      // every night you sleep there at the bottom
      const leaving = mine.filter((e) => nightsOf(e) && e.end_day === d);
      const sleeping = mine.filter((e) => nightsOf(e) && e.day <= d && d < e.end_day);
      const list = mine.filter((e) => e.day === d && !nightsOf(e)).sort(byTime);
      if (!list.length && !leaving.length && !sleeping.length) sec.append(el("p", "plan-empty muted", tr("Nothing planned yet")));
      leaving.forEach((e) => sec.append(entryCard(e, false, null, "out")));
      list.forEach((e) => sec.append(entryCard(e)));
      sleeping.forEach((e) => sec.append(entryCard(e, false, null, daysBetween(e.day, d) + 1)));
      return sec;
    });
    if (!days.length) out.push(el("p", "muted center pad", tr("No dates yet. Edit the trip to set them, or collect ideas in the meantime.")));
    const outside = mine.filter((e) => e.day && !days.includes(e.day)).sort((a, b) => a.day.localeCompare(b.day) || byTime(a, b));
    if (outside.length) {
      const sec = el("section", "plan-day");
      sec.append(el("h3", "plan-outside", tr("Outside the trip dates")), ...outside.map((e) => entryCard(e, true)));
      out.push(sec);
    }
    return out;
  }

  // ----- Timetable (one day on an hour grid) -----
  function renderTimetable(t) {
    const days = tripDays(t);
    if (!days.length) return [el("p", "muted center pad", tr("No dates yet. Edit the trip to set them, or collect ideas in the meantime."))];
    if (!days.includes(ttDay)) ttDay = days.includes(localToday()) ? localToday() : days[0];
    const day = ttDay;
    const out = [];

    // Day picker
    const strip = el("nav", "tt-days");
    days.forEach((d, i) => {
      const b = el("button", "tt-day" + (d === localToday() ? " today" : ""));
      b.type = "button";
      b.setAttribute("aria-selected", String(d === day));
      b.append(el("b", null, tr("Day {n}", { n: i + 1 })), el("span", null, fmt(d, { weekday: "short", day: "numeric" })));
      b.addEventListener("click", () => { ttDay = d; render(); });
      strip.append(b);
    });
    out.push(strip);
    // Keep the picked day in view once the strip is on the page
    requestAnimationFrame(() => {
      const b = strip.querySelector('[aria-selected="true"]');
      if (b) strip.scrollLeft = b.offsetLeft - (strip.clientWidth - b.offsetWidth) / 2;
    });

    const head = el("div", "tt-head");
    head.append(el("h3", null, fmtDay(day)));
    const ics = el("button", "small", tr("📅 Export to calendar"));
    ics.type = "button";
    ics.addEventListener("click", () => exportCalendar(t));
    head.append(ics, addButton(tr("Add to this day"), () => openEntry({ trip_id: t.id, day, kind: "activity" })));
    out.push(head);

    const mine = entriesOf(t.id);
    // Things with a day but no time
    const loose = mine.filter((e) => (e.day === day && !e.time) || (nightsOf(e) && e.day < day && day < e.end_day)).sort(byTime);
    if (loose.length) {
      const box = el("div", "tt-anytime");
      box.append(el("span", "tt-anytime-label muted", tr("Any time")));
      for (const e of loose) {
        const chip = el("button", "tt-chip", `${KINDS[e.kind]?.icon ?? "📝"} ${e.title}`);
        chip.type = "button";
        chip.addEventListener("click", () => openEntry(e));
        box.append(chip);
      }
      out.push(box);
    }

    // Timed things on this day, plus anything running over from the day before
    const dayStart = daysBetween("1970-01-01", day) * 1440;
    const blocks = [];
    for (const e of mine) {
      if (e.day !== day && e.day !== addDays(day, -1)) continue;
      const s = spanOf(e);
      if (!s) continue;
      let end = s.end > s.start ? s.end : s.start + 60; // no duration: show an hour
      // A flight ends at its arrival time on the arrival clock
      if (TRAVEL.has(e.kind) && e.tz_shift_min) end = Math.max(end + e.tz_shift_min, s.start + 30);
      if (e.day !== day && end <= dayStart) continue;
      const a = Math.max(s.start, dayStart), b = Math.min(end, dayStart + 1440);
      if (b <= a) continue;
      blocks.push({ e, a: a - dayStart, b: b - dayStart, cont: s.start < dayStart, open: s.end === s.start });
    }
    blocks.sort((x, y) => x.a - y.a || y.b - x.b);
    // Side by side when they overlap: each group of overlapping blocks shares the width
    let group = [], groupEnd = -1;
    const flush = () => { const n = Math.max(...group.map((g) => g.lane)) + 1; group.forEach((g) => (g.lanes = n)); group = []; };
    for (const bl of blocks) {
      if (bl.a >= groupEnd && group.length) flush();
      const used = new Set(group.filter((g) => g.b > bl.a).map((g) => g.lane));
      bl.lane = 0;
      while (used.has(bl.lane)) bl.lane++;
      group.push(bl);
      groupEnd = Math.max(groupEnd, bl.b);
    }
    if (group.length) flush();

    const isToday = day === localToday();
    const nowMin = isToday ? nowMinutes() - dayStart : null;
    const first = Math.min(8 * 60, ...blocks.map((b) => b.a), ...(isToday ? [nowMin] : []));
    const last = Math.max(22 * 60, ...blocks.map((b) => b.b), ...(isToday ? [nowMin + 30] : []));
    const h0 = Math.floor(first / 60), h1 = Math.min(24, Math.ceil(last / 60));
    const y = (min) => ((min - h0 * 60) / 60) * HOUR_PX;

    const grid = el("div", "tt-grid");
    grid.style.height = `${(h1 - h0) * HOUR_PX}px`;
    for (let h = h0; h <= h1; h++) {
      const line = el("div", "tt-hour");
      line.style.top = `${y(h * 60)}px`;
      line.append(el("span", null, h < 24 ? clock(h * 60) : ""));
      grid.append(line);
    }
    const lanes = el("div", "tt-lanes");
    // Tapping an empty slot adds something at that half hour
    lanes.addEventListener("click", (ev) => {
      if (ev.target !== lanes) return;
      const min = h0 * 60 + Math.floor((ev.offsetY / HOUR_PX) * 2) * 30;
      openEntry({ trip_id: t.id, day, kind: "activity", time: clock(Math.min(min, 1410)) });
    });
    for (const bl of blocks) {
      const { e } = bl;
      const c = el("div", "tt-block" + (bl.open ? " open" : "") + (bl.cont ? " cont" : ""));
      c.tabIndex = 0;
      c.setAttribute("role", "button");
      c.style.top = `${y(bl.a) + 1}px`;
      c.style.height = `${Math.max(y(bl.b) - y(bl.a) - 2, 24)}px`;
      c.style.left = `${(bl.lane / bl.lanes) * 100}%`;
      c.style.width = `calc(${100 / bl.lanes}% - 4px)`;
      c.style.setProperty("--hue", hueOf(t));
      if (isToday && bl.a <= nowMin && nowMin < bl.b) c.classList.add("live");
      const travel = TRAVEL.has(e.kind);
      let time = bl.cont ? "…" : e.time.slice(0, 5);
      if (travel && e.end_time) time += ` → ${e.end_time.slice(0, 5)}`;
      else if (!bl.open) time += `–${clock(toMin(e.time) + e.duration_min)}`;
      const title = el("div", "tt-title");
      title.append(el("span", "tt-icon", KINDS[e.kind]?.icon ?? "📝"), document.createTextNode(headline(e)));
      c.append(title, el("div", "tt-time", [time, subline(e)].filter(Boolean).join(" · ")));
      c.addEventListener("click", () => openEntry(e));
      c.addEventListener("keydown", (ev) => { if (ev.key === "Enter") openEntry(e); });
      lanes.append(c);
    }
    grid.append(lanes);
    if (isToday && nowMin >= h0 * 60 && nowMin <= h1 * 60) {
      const now = el("div", "tt-now");
      now.style.top = `${y(nowMin)}px`;
      grid.append(now);
    }
    out.push(grid);
    if (!blocks.length && !loose.length) out.push(el("p", "muted center small-note", tr("Nothing planned yet. Tap an hour to add something.")));
    return out;
  }

  // ----- Calendar export (.ics) -----
  function exportCalendar(t) {
    const list = entriesOf(t.id).filter((e) => e.day).sort((a, b) => a.day.localeCompare(b.day) || byTime(a, b));
    const esc = (s) => String(s).replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/([,;])/g, "\\$1");
    const ymd = (d) => d.replaceAll("-", "");
    // Times are "floating": they stay on the local clock wherever the phone is,
    // which is how the plan is written (local times at each place).
    const at = (minutes) => `${ymd(addDays("1970-01-01", Math.floor(minutes / 1440)))}T${clock(minutes).replace(":", "")}00`;
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
    const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Duo//Trips//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", `X-WR-CALNAME:${esc(t.name)}`];
    const event = (uid, props) => lines.push("BEGIN:VEVENT", `UID:${uid}`, `DTSTAMP:${stamp}`, ...props, "END:VEVENT");
    event(`duo-trip-${t.id}@duo`, [
      `DTSTART;VALUE=DATE:${ymd(t.start_date)}`, `DTEND;VALUE=DATE:${ymd(addDays(t.end_date, 1))}`,
      `SUMMARY:${esc(`${t.name}${t.destination ? " · " + t.destination : ""}`)}`, "TRANSP:TRANSPARENT",
    ]);
    for (const e of list) {
      const props = [];
      const s = spanOf(e);
      if (nightsOf(e)) {
        props.push(`DTSTART;VALUE=DATE:${ymd(e.day)}`, `DTEND;VALUE=DATE:${ymd(e.end_day)}`, "TRANSP:TRANSPARENT");
      } else if (!s) {
        props.push(`DTSTART;VALUE=DATE:${ymd(e.day)}`, `DTEND;VALUE=DATE:${ymd(addDays(e.day, 1))}`, "TRANSP:TRANSPARENT");
      } else {
        let end = s.end > s.start ? s.end : s.start + 60;
        // A flight's arrival is on the arrival clock
        if (TRAVEL.has(e.kind) && e.tz_shift_min) end += e.tz_shift_min;
        if (end <= s.start) end = s.start + 30;
        props.push(`DTSTART:${at(s.start)}`, `DTEND:${at(end)}`);
      }
      props.push(`SUMMARY:${esc(`${KINDS[e.kind]?.icon ?? ""} ${e.title}`.trim())}`);
      if (e.place) props.push(`LOCATION:${esc(e.place)}`);
      const desc = [e.confirmation ? tr("Ref {x}", { x: e.confirmation }) : null, e.notes, e.url].filter(Boolean).join("\n");
      if (desc) props.push(`DESCRIPTION:${esc(desc)}`);
      if (e.url) props.push(`URL:${e.url}`);
      if (e.lat != null && e.lng != null) props.push(`GEO:${e.lat};${e.lng}`);
      event(`duo-entry-${e.id}@duo`, props);
    }
    lines.push("END:VCALENDAR");
    const text = lines.map(fold).join("\r\n") + "\r\n";
    const name = `${t.name.replace(/[^\p{L}\p{N} _-]+/gu, "").trim() || "trip"}.ics`;
    const url = URL.createObjectURL(new Blob([text], { type: "text/calendar" }));
    const a = el("a");
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    toast(tr("{n} events exported. Open the file to add them to your calendar.", { n: list.length + 1 }));
  }
  /** iCalendar lines are at most 75 bytes; longer ones go on in the next line after a space. */
  function fold(line) {
    const enc = new TextEncoder();
    if (enc.encode(line).length <= 75) return line;
    const parts = [];
    let cur = "", size = 0;
    for (const ch of line) {
      const n = enc.encode(ch).length;
      if (size + n > (parts.length ? 74 : 75)) { parts.push(cur); cur = ""; size = 0; }
      cur += ch;
      size += n;
    }
    parts.push(cur);
    return parts.join("\r\n ");
  }

  // ----- Ideas -----
  function renderIdeas(t) {
    const ideas = entriesOf(t.id).filter((e) => !e.day).sort((a, b) => a.created_at.localeCompare(b.created_at));
    const head = el("div", "seg-head");
    head.append(el("p", "muted", tr("Places and things you might do. Open one and pick a day to move it into the plan.")));
    const add = el("button", "primary small", tr("+ Add idea"));
    add.type = "button";
    add.addEventListener("click", () => openEntry({ trip_id: t.id, day: null, kind: "place" }));
    head.append(add);
    const out = [head];
    if (!ideas.length) out.push(el("p", "muted center pad", tr("No ideas yet. Paste a Google Maps link above, or add one by hand.")));
    ideas.forEach((e) => out.push(entryCard(e)));
    return out;
  }

  // A train with both stations reads "From → To" as its headline, with its title under it
  const isRoute = (e) => e.kind === "train" && !!e.place_to;
  const headline = (e) => (isRoute(e) ? `${e.place || "?"} → ${e.place_to}` : e.title);
  const subline = (e) => (isRoute(e) ? e.title : e.place);

  /** `night`: for a stay over several nights, which night this card is (1 = the first), or "out" on the check-out morning. */
  function entryCard(e, showDay = false, onOpen = null, night = 0) {
    const c = el("div", "entry-card");
    c.tabIndex = 0;
    c.setAttribute("role", "button");
    c.dataset.ticket = bookingState(e);
    c.append(el("span", "entry-icon", KINDS[e.kind]?.icon ?? "📝"));
    const main = el("div", "entry-main");
    const title = el("div", "entry-title");
    const travel = TRAVEL.has(e.kind);
    const n = nightsOf(e);
    let time = e.time?.slice(0, 5) ?? "";
    if (night === "out") time = tr("Check-out");
    else if (night && n > 1) time = tr("Night {i} of {n}", { i: night, n });
    else if (night) time = ""; // a single night needs no count
    else if (travel && e.end_time) time = `${time || "?"} → ${e.end_time.slice(0, 5)}`;
    else if (time && e.duration_min && !n) time += `–${clock(toMin(time) + e.duration_min)}`;
    if (night === "out" || night > 1) c.classList.add("entry-night"); // repeats of the stay, shown lighter
    if (time) title.append(el("span", "entry-time", time));
    title.append(document.createTextNode(headline(e)));
    main.append(title);
    const stayDates = n ? `${fmtDay(e.day)} → ${fmtDay(e.end_day)} · ${fmtNights(n)}` : null;
    const sub = [showDay && e.day && !n ? fmtDay(e.day) : null, stayDates, !n && e.duration_min ? "⏱ " + fmtDur(e.duration_min) : null, subline(e), e.confirmation ? tr("Ref {x}", { x: e.confirmation }) : null].filter(Boolean);
    if (sub.length) main.append(el("div", "entry-sub", sub.join(" · ")));
    if (e.notes) main.append(el("div", "entry-notes", e.notes));
    if (e.lat == null) main.append(el("div", "entry-nopin", tr("Not on the map")));
    c.append(main);
    if (e.url) {
      const a = el("a", "entry-link", "↗");
      a.href = e.url;
      a.target = "_blank";
      a.rel = "noopener";
      a.setAttribute("aria-label", tr("Open link"));
      a.addEventListener("click", (ev) => ev.stopPropagation());
      c.append(a);
    }
    const open = onOpen ?? (() => openEntry(e));
    c.addEventListener("click", open);
    c.addEventListener("keydown", (ev) => { if (ev.key === "Enter") open(); });
    return c;
  }

  function addButton(label, onClick) {
    const b = el("button", "icon-btn small add-btn", "+");
    b.type = "button";
    b.setAttribute("aria-label", label);
    b.addEventListener("click", onClick);
    return b;
  }

  // ----- Map -----
  async function renderMap(t) {
    const pinned = entriesOf(t.id).filter((e) => e.lat != null && e.lng != null);
    const missing = entriesOf(t.id).length - pinned.length;
    $("trip-map-note").textContent = !pinned.length
      ? tr("Nothing on the map yet. Add places in Plan or Ideas.")
      : missing ? tr(missing > 1 ? "{n} items without a location" : "1 item without a location", { n: missing }) : "";
    $("trip-map-note").hidden = !$("trip-map-note").textContent;

    try { await loadLeaflet(); } catch (err) { return toast(err.message); }
    if (currentId !== t.id || segment !== "map") return;
    const L = window.L;
    if (!map) {
      map = L.map("trip-map", { zoomControl: true, attributionControl: true });
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      }).addTo(map);
      mapLayer = L.layerGroup().addTo(map);
    }
    map.invalidateSize();
    mapLayer.clearLayers();
    const days = tripDays(t);
    for (const e of pinned) {
      const dayIdx = e.day ? days.indexOf(e.day) : -1;
      const icon = L.divIcon({
        className: "pin" + (e.day ? "" : " idea"),
        html: `<span>${KINDS[e.kind]?.icon ?? "📍"}</span>${dayIdx >= 0 ? `<b>${dayIdx + 1}</b>` : ""}`,
        iconSize: [36, 36],
        iconAnchor: [18, 18],
      });
      const popup = el("div", "pin-popup");
      popup.append(el("strong", null, e.title), el("div", "muted", e.day ? `${tr("Day {n}", { n: dayIdx + 1 })} · ${fmtDay(e.day)}${e.time ? " · " + e.time.slice(0, 5) : ""}` : tr("Idea")));
      const edit = el("button", "ghost small", tr("Open"));
      edit.type = "button";
      edit.addEventListener("click", () => openEntry(e));
      popup.append(edit);
      L.marker([e.lat, e.lng], { icon, title: e.title }).bindPopup(popup).addTo(mapLayer);
    }
    if (mapFittedFor !== t.id) {
      mapFittedFor = t.id;
      if (pinned.length) map.fitBounds(L.latLngBounds(pinned.map((e) => [e.lat, e.lng])), { padding: [40, 40], maxZoom: 15 });
      else map.setView([30, 0], 2);
    }
  }

  // ----- Packing -----
  function renderPacking(t) {
    const list = packLists.get(t.id);
    const items = list ? [...packItems.values()].filter((i) => i.list_id === list.id) : [];
    const open = items.filter((i) => !i.done).sort((a, b) => a.created_at.localeCompare(b.created_at));
    const done = items.filter((i) => i.done).sort((a, b) => a.created_at.localeCompare(b.created_at));
    if (!items.length) return [el("p", "muted center pad", tr("Nothing on the packing list yet. Add things below."))];
    const ul = el("ul", "entries");
    ul.append(...open.map(packRow), ...done.map(packRow));
    const out = [ul];
    if (done.length) out.push(el("p", "muted small-note", tr("{n} of {total} packed", { n: done.length, total: items.length })));
    return out;
  }

  function packRow(it) {
    const li = el("li", "entry" + (it.done ? " done" : ""));
    li.style.setProperty("--c", colorOf.get(it.added_by) ?? "var(--muted)");
    const check = el("button", "check");
    check.type = "button";
    check.setAttribute("aria-label", it.done ? tr("Mark as not packed") : tr("Mark as packed"));
    check.innerHTML = "<span>✓</span>";
    check.addEventListener("click", () => {
      const done = !it.done;
      Object.assign(it, { done, done_at: done ? new Date().toISOString() : null });
      render();
      offline.update("list_items", { id: it.id }, { done: it.done, done_at: it.done_at });
    });
    const text = el("span", "entry-text static", it.body);
    const del = el("button", "entry-del");
    del.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    del.type = "button";
    del.setAttribute("aria-label", tr("Delete"));
    del.addEventListener("click", () => {
      packItems.delete(it.id);
      render();
      offline.remove("list_items", { id: it.id });
    });
    li.append(check, text, del);
    return li;
  }

  $("pack-add").addEventListener("submit", (e) => {
    e.preventDefault();
    const t = trips.get(currentId);
    const input = $("pack-add-input");
    const body = input.value.trim();
    if (!t || !body) return;
    input.value = "";
    let list = packLists.get(t.id);
    if (!list) {
      list = offline.insert("lists", { name: tr("Packing: {name}", { name: t.name }).slice(0, 60), trip_id: t.id, created_by: getMe().id });
      packLists.set(t.id, list);
    }
    const item = offline.insert("list_items", { list_id: list.id, body, added_by: getMe().id }, { done: false, done_at: null });
    packItems.set(item.id, item);
    render();
  });

  // ----- Money -----
  function balances(t) {
    const [a, b] = getMembers();
    const rows = [...expenses.values()].filter((x) => x.trip_id === t.id);
    return CURRENCIES.map((cur) => {
      let owedToA = 0, total = 0, count = 0;
      for (const x of rows.filter((r) => r.currency === cur)) {
        count++;
        const sign = x.paid_by === a?.user_id ? 1 : -1;
        if (x.kind === "settlement") owedToA += sign * x.amount_cents;
        else { owedToA += (sign * x.amount_cents) / 2; total += x.amount_cents; }
      }
      return { cur, owedToA, total, count, a, b };
    }).filter((r) => r.count > 0);
  }

  function renderMoney(t) {
    const out = [];
    const sums = balances(t);
    const box = el("div", "money-summary");
    if (!sums.length) box.append(el("p", "muted", tr("No expenses yet. Everything is split 50/50.")));
    for (const s of sums) {
      const row = el("div", "money-line");
      const left = el("div");
      const square = Math.abs(s.owedToA) < 1;
      const [debtor, creditor] = s.owedToA > 0 ? [s.b, s.a] : [s.a, s.b];
      left.append(
        el("div", "money-balance", square ? tr("{cur}: all square ✓", { cur: s.cur }) : tr("{a} owes {b} {amount}", { a: debtor?.display_name ?? "?", b: creditor?.display_name ?? "?", amount: money(Math.abs(s.owedToA), s.cur) })),
        el("div", "muted", tr("Total spent {amount}", { amount: money(s.total, s.cur) })),
      );
      row.append(left);
      if (!square && debtor && creditor) {
        const settle = el("button", "small", tr("Settle up"));
        settle.type = "button";
        settle.addEventListener("click", () => openExpense({
          trip_id: t.id, kind: "settlement", paid_by: debtor.user_id,
          amount_cents: Math.round(Math.abs(s.owedToA)), currency: s.cur, note: null,
        }));
        row.append(settle);
      }
      box.append(row);
    }
    out.push(box);

    const add = el("button", "primary small add-expense", tr("+ Add expense"));
    add.type = "button";
    add.addEventListener("click", () => openExpense({ trip_id: t.id }));
    out.push(add);

    const rows = [...expenses.values()].filter((x) => x.trip_id === t.id)
      .sort((x, y) => y.spent_on.localeCompare(x.spent_on) || y.created_at.localeCompare(x.created_at));
    for (const x of rows) {
      const r = el("div", "expense-row");
      r.tabIndex = 0;
      r.setAttribute("role", "button");
      r.style.setProperty("--c", colorOf.get(x.paid_by) ?? "var(--muted)");
      const left = el("div", "expense-main");
      const settle = x.kind === "settlement";
      left.append(
        el("div", "expense-title", settle ? tr("💸 {name} paid back", { name: memberName(x.paid_by) }) : (x.note || tr("Expense"))),
        el("div", "muted", `${settle ? "" : tr("{name} paid", { name: memberName(x.paid_by) }) + " · "}${fmtDay(x.spent_on)}`),
      );
      r.append(left, el("div", "expense-amount", money(x.amount_cents, x.currency)));
      r.addEventListener("click", () => openExpense(x));
      out.push(r);
    }
    return out;
  }

  // ---------- segment switching / header buttons ----------
  $("trip-segments").addEventListener("click", (e) => {
    const s = e.target.closest("[data-seg]")?.dataset.seg;
    if (!s) return;
    segment = s;
    try { localStorage.setItem("duo-trip-seg", s); } catch {}
    render();
    $("trip-body").scrollTop = 0;
  });
  $("trip-back").addEventListener("click", () => {
    currentId = null;
    try { localStorage.removeItem("duo-trip"); } catch {}
    render();
  });
  $("trip-new").addEventListener("click", () => openTripDialog(null));
  $("trip-edit").addEventListener("click", () => openTripDialog(trips.get(currentId)));

  // ---------- trip dialog ----------
  let editingTrip = null;
  let pickedHue = HUES[0];
  $("trip-hues").replaceChildren(...HUES.map((h) => {
    const b = el("button");
    b.type = "button";
    b.dataset.hue = h;
    b.setAttribute("role", "radio");
    b.setAttribute("aria-label", `Hue ${h}`);
    b.style.setProperty("--hue", h);
    b.addEventListener("click", () => markHue(h));
    return b;
  }));
  function markHue(h) {
    pickedHue = h;
    for (const b of $("trip-hues").children) b.setAttribute("aria-checked", String(Number(b.dataset.hue) === h));
  }
  function openTripDialog(t) {
    editingTrip = t;
    // A new trip gets the next colour along, so two in a row don't match
    markHue(t ? hueOf(t) : HUES[trips.size % HUES.length]);
    const f = $("trip-form").elements;
    f.tname.value = t?.name ?? "";
    f.tdest.value = t?.destination ?? "";
    f.tstart.value = t?.start_date ?? "";
    f.tend.value = t?.end_date ?? "";
    $("trip-delete").hidden = !t;
    $("trip-dialog-title").textContent = t ? tr("Edit trip") : tr("New trip");
    $("trip-dialog").showModal();
  }
  $("trip-form").elements.tstart.addEventListener("change", (e) => {
    const end = $("trip-form").elements.tend;
    if (!end.value || end.value < e.target.value) end.value = e.target.value;
  });
  $("trip-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const row = {
      name: f.tname.value.trim(),
      destination: f.tdest.value.trim() || null,
      // One date alone means a one-day trip; none means a trip idea
      start_date: f.tstart.value || f.tend.value || null,
      end_date: f.tend.value || f.tstart.value || null,
      hue: pickedHue,
    };
    if (!row.name) return;
    if (row.end_date < row.start_date) return toast(tr("The trip ends before it starts."));
    if (row.start_date && daysBetween(row.start_date, row.end_date) > 90) return toast(tr("Trips can be at most 90 days long."));
    $("trip-dialog").close();
    if (editingTrip) {
      const id = editingTrip.id;
      trips.set(id, { ...(trips.get(id) ?? editingTrip), ...row });
      offline.update("trips", { id }, row);
      render();
    } else {
      const local = offline.insert("trips", { ...row, created_by: getMe().id });
      trips.set(local.id, local);
      segment = "plan";
      openTrip(local.id);
    }
  });
  $("trip-delete").addEventListener("click", () => {
    const t = editingTrip;
    if (!t || !confirm(tr('Delete "{name}" with its whole plan, ideas, packing list and expenses?', { name: t.name }))) return;
    $("trip-dialog").close();
    offline.remove("trips", { id: t.id });
    trips.delete(t.id);
    for (const [id, e] of entries) if (e.trip_id === t.id) entries.delete(id);
    for (const [id, x] of expenses) if (x.trip_id === t.id) expenses.delete(id);
    packLists.delete(t.id);
    currentId = null;
    render();
  });

  // ---------- entry dialog (plan items + ideas) ----------
  let editingEntry = null;
  let draftPin = { lat: null, lng: null, label: "" };

  const ef = $("entry-form").elements;
  const DURATIONS = Array.from({ length: 24 }, (_, i) => (i + 1) * 30); // 30 min to 12 h
  ef.edur.replaceChildren(new Option("—", ""), ...DURATIONS.map((m) => new Option(fmtDur(m), m)));
  const shiftLabel = (h) => `${h > 0 ? "+" : "−"}${Math.abs(h)} h`;
  ef.etz.replaceChildren(new Option(tr("Same time zone"), "0"),
    ...Array.from({ length: 26 }, (_, i) => i - 12).filter((h) => h).map((h) => new Option(shiftLabel(h), h * 60)));
  /** Selects `value`, adding it as an option first if it isn't one (older or odd values). */
  function pick(select, value, label) {
    if (![...select.options].some((o) => o.value === String(value))) select.append(new Option(label, value));
    select.value = String(value);
  }
  function updateTravelFields() {
    const travel = TRAVEL.has(ef.ekind.value);
    $("entry-time-label").textContent = travel ? tr("Departure") : tr("Time");
    $("entry-travel").hidden = !travel;
    $("entry-dur-field").hidden = travel;
    const d = travel ? travelMinutes(ef.etime.value, ef.eend.value, Number(ef.etz.value)) : null;
    $("entry-takes").textContent = d ? tr("Takes {d}", { d: fmtDur(d) }) : "";
    $("entry-takes").hidden = !d;
    updateStayFields();
  }
  for (const n of ["ekind", "etime", "eend", "etz"]) ef[n].addEventListener("input", updateTravelFields);
  // Ticket / seat boxes: at most one ticked per row, and ticking the ticked one clears it
  for (const group of [ef.eticket, ef.eseat]) for (const box of group) box.addEventListener("change", () => {
    if (box.checked) for (const o of group) if (o !== box) o.checked = false;
  });
  // The seat row and the "To" station are only for trains; stays have no ticket
  const updateSeatField = () => {
    const train = ef.ekind.value === "train";
    $("entry-ticket").hidden = ef.ekind.value === "stay";
    $("entry-seat").hidden = !train;
    $("entry-to-field").hidden = !train;
    $("entry-place-label").textContent = train ? tr("From station") : tr("Place / address");
    // Restaurants and stays are booked, not ticketed (same three values)
    const book = ["food", "stay"].includes(ef.ekind.value);
    $("entry-ticket-legend").textContent = book ? tr("Booking") : tr("Ticket");
    $("entry-ticket-need").textContent = book ? tr("Need to book") : tr("Need ticket");
    $("entry-ticket-got").textContent = book ? tr("Booked") : tr("Got ticket");
    $("entry-ticket-none").textContent = book ? tr("No booking needed") : tr("No ticket needed");
  };
  ef.ekind.addEventListener("input", updateSeatField);

  // Stays: a check-out day after the check-in day ("From"/"To"), and the nights in between
  let entryDays = [];
  function fillEndDays(keep) {
    const from = ef.eday.value;
    if (!from) { ef.eendday.replaceChildren(new Option("—", "")); return; }
    // Trip days after check-in, plus the morning after the trip's last night
    const last = entryDays.at(-1);
    const opts = [...entryDays, ...(last ? [addDays(last, 1)] : [])].filter((d) => d > from);
    if (keep && keep > from && !opts.includes(keep)) opts.push(keep);
    if (!opts.length) opts.push(addDays(from, 1));
    ef.eendday.replaceChildren(new Option("—", ""), ...opts.map((d) => new Option(fmtDay(d), d)));
    ef.eendday.value = keep && keep > from ? keep : "";
  }
  function updateStayFields() {
    const stay = ef.ekind.value === "stay";
    const dated = !!ef.eday.value;
    $("entry-endday-field").hidden = !stay || !dated;
    $("entry-day-label").textContent = stay && dated ? tr("From") : tr("Day");
    const n = stay && dated && ef.eendday.value ? daysBetween(ef.eday.value, ef.eendday.value) : 0;
    $("entry-nights").textContent = n ? fmtNights(n) : "";
    $("entry-nights").hidden = !n;
    // A stay over nights has no duration
    $("entry-dur-field").hidden = TRAVEL.has(ef.ekind.value) || n > 0;
  }
  ef.eday.addEventListener("input", () => { fillEndDays(ef.eendday.value); updateStayFields(); });
  for (const n of ["ekind", "eendday"]) ef[n].addEventListener("input", updateStayFields);

  function openEntry(e) {
    editingEntry = e.id ? e : null;
    draftPin = { lat: e.lat ?? null, lng: e.lng ?? null, label: "" };
    const t = trips.get(e.trip_id);
    const f = $("entry-form").elements;
    f.ekind.value = e.kind ?? "activity";
    f.etitle.value = e.title ?? "";
    const days = tripDays(t);
    f.eday.replaceChildren(new Option(tr("💡 Idea (no day yet)"), ""), ...days.map((d, i) => new Option(`${tr("Day {n}", { n: i + 1 })} · ${fmtDay(d)}`, d)));
    if (e.day && !days.includes(e.day)) f.eday.append(new Option(fmtDay(e.day), e.day));
    f.eday.value = e.day ?? "";
    entryDays = days;
    fillEndDays(e.kind === "stay" ? e.end_day : null);
    f.etime.value = e.time?.slice(0, 5) ?? "";
    f.eend.value = e.end_time?.slice(0, 5) ?? "";
    const shift = e.tz_shift_min ?? 0;
    pick(f.etz, shift, shiftLabel(shift / 60));
    if (e.duration_min && !TRAVEL.has(e.kind)) pick(f.edur, e.duration_min, fmtDur(e.duration_min));
    else f.edur.value = "";
    updateTravelFields();
    updateSeatField();
    updateStayFields();
    f.eplace.value = e.place ?? "";
    f.eplaceto.value = e.place_to ?? "";
    f.eurl.value = e.url ?? "";
    f.econf.value = e.confirmation ?? "";
    f.enotes.value = e.notes ?? "";
    for (const box of f.eticket) box.checked = box.value === e.ticket;
    for (const box of f.eseat) box.checked = box.value === e.seat;
    $("entry-delete").hidden = !editingEntry;
    $("entry-dialog-title").textContent = editingEntry ? tr("Edit") : e.day ? tr("Add to the plan") : tr("Add an idea");
    updatePinStatus();
    $("entry-dialog").showModal();
  }

  function updatePinStatus(msg) {
    const s = $("entry-pin");
    if (msg) s.textContent = msg;
    else if (draftPin.lat != null) s.textContent = `📍 ${tr("On the map")}${draftPin.label ? ": " + draftPin.label.split(",").slice(0, 3).join(",") : ""}`;
    else s.textContent = tr("Not on the map yet. Type a place and tap Find.");
    $("entry-unpin").hidden = draftPin.lat == null;
  }

  $("entry-find").addEventListener("click", async () => {
    const f = $("entry-form").elements;
    const q = f.eplace.value.trim() || f.etitle.value.trim();
    if (!q) return updatePinStatus(tr("Type a place or a title first."));
    if (isTrain() && f.eplace.value.trim()) {
      updatePinStatus(tr("Searching…"));
      const hits = await fromSuggest.search();
      if (hits.length) return updatePinStatus();
    }
    updatePinStatus(tr("Searching…"));
    const hit = await geocode(q, trips.get(currentId)?.destination);
    if (!hit) return updatePinStatus(tr("Couldn't find that. Try adding the city, or a full address."));
    draftPin = hit;
    updatePinStatus();
  });
  // Trains: station suggestions from Transitous under From and To. Picking the From
  // station also pins it on the map.
  const isTrain = () => ef.ekind.value === "train";
  const fromSuggest = placeSuggest(ef.eplace, {
    when: isTrain,
    onPick: (m) => {
      if (m.lat == null || m.lon == null) return;
      draftPin = { lat: m.lat, lng: m.lon, label: m.name };
      updatePinStatus();
    },
  });
  const toSuggest = placeSuggest(ef.eplaceto, { when: isTrain });
  $("entry-find-to").addEventListener("click", async () => {
    if (!ef.eplaceto.value.trim()) return;
    const hits = await toSuggest.search();
    if (!hits.length) toast(tr("Couldn't find that station."));
  });
  $("entry-dialog").addEventListener("close", () => { fromSuggest.close(); toSuggest.close(); });

  $("entry-unpin").addEventListener("click", () => {
    draftPin = { lat: null, lng: null, label: "" };
    updatePinStatus();
  });

  $("entry-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const travel = TRAVEL.has(f.ekind.value);
    const row = {
      kind: f.ekind.value,
      title: f.etitle.value.trim(),
      day: f.eday.value || null,
      time: f.etime.value || null,
      end_time: travel ? f.eend.value || null : null,
      tz_shift_min: travel && f.eend.value ? Number(f.etz.value) : null,
      duration_min: travel ? travelMinutes(f.etime.value, f.eend.value, Number(f.etz.value))
        : f.ekind.value === "stay" && f.eday.value && f.eendday.value ? null : Number(f.edur.value) || null,
      place: f.eplace.value.trim() || null,
      url: normalizeUrl(f.eurl.value),
      confirmation: f.econf.value.trim() || null,
      notes: f.enotes.value.trim() || null,
      ticket: f.ekind.value === "stay" ? null : [...f.eticket].find((b) => b.checked)?.value ?? null,
      seat: f.ekind.value === "train" ? [...f.eseat].find((b) => b.checked)?.value ?? null : null,
      // only sent for trains (only trains show it), so other kinds save even where the column is missing
      ...(f.ekind.value === "train" ? { place_to: f.eplaceto.value.trim() || null } : {}),
      // Also only sent when it matters (a stay, or clearing an old one)
      ...(f.ekind.value === "stay" || editingEntry?.end_day
        ? { end_day: f.ekind.value === "stay" && f.eday.value && f.eendday.value > f.eday.value ? f.eendday.value : null }
        : {}),
      lat: draftPin.lat,
      lng: draftPin.lng,
    };
    if (!row.title) return;
    $("entry-dialog").close();
    const tripId = editingEntry?.trip_id ?? currentId;
    let data;
    if (editingEntry) {
      data = { ...(entries.get(editingEntry.id) ?? editingEntry), ...row };
      offline.update("trip_entries", { id: data.id }, row);
    } else {
      data = offline.insert("trip_entries", { ...row, trip_id: tripId, created_by: getMe().id });
    }
    entries.set(data.id, data);
    render();
    // Has a place but no pin? Try to find it quietly in the background (needs a connection).
    if (data.lat == null && data.place && navigator.onLine) {
      const hit = await geocode(data.place, trips.get(tripId)?.destination);
      const id = offline.resolve(data.id); // it may have reached the server meanwhile
      const cur = entries.get(id);
      if (hit && cur && cur.lat == null) {
        entries.set(id, { ...cur, lat: hit.lat, lng: hit.lng });
        offline.update("trip_entries", { id }, { lat: hit.lat, lng: hit.lng });
        render();
      }
    }
  });

  $("entry-delete").addEventListener("click", () => {
    const e = editingEntry;
    if (!e || !confirm(tr('Delete "{x}"?', { x: e.title }))) return;
    $("entry-dialog").close();
    offline.remove("trip_entries", { id: e.id });
    entries.delete(e.id);
    render();
  });

  // ---------- paste a Google Maps link (Ideas) ----------
  async function lookupShared(text) {
    const t = trips.get(currentId);
    if (!t) return;
    const shared = parseSharedText(text);
    if (!shared.url && !shared.title) return;
    $("idea-paste-btn").disabled = true;
    $("idea-paste-btn").textContent = tr("Looking up…");
    try {
      let info = shared.url ? infoFromMapsUrl(shared.url) : {};
      let host = "";
      try { host = new URL(shared.url).hostname; } catch {}
      if (/goo\.gl$/i.test(host)) {
        // short link: expanded server side (photos Worker, or Supabase function)
        const full = await resolveMapsLink(shared.url).catch(() => null);
        if (full) info = infoFromMapsUrl(full);
      }
      const title = shared.title ?? info.title ?? info.query ?? "";
      const draft = {
        trip_id: t.id, day: null, kind: "place", title,
        place: shared.place ?? (info.query && info.query !== title ? info.query : null),
        url: shared.url, lat: info.lat ?? null, lng: info.lng ?? null,
      };
      if (draft.lat == null && (draft.place || draft.title)) {
        const hit = await geocode(draft.place || draft.title, t.destination);
        if (hit) { draft.lat = hit.lat; draft.lng = hit.lng; }
      }
      // Google's links carry only the name and pin: fill in the street address
      if (draft.lat != null && !draft.place) draft.place = await reverseGeocode(draft.lat, draft.lng);
      $("idea-paste-input").value = "";
      openEntry(draft);
      if (!title) updatePinStatus(tr("Couldn't read the place name from that link. Type it in and tap Find."));
    } finally {
      $("idea-paste-btn").disabled = false;
      $("idea-paste-btn").textContent = tr("Look up");
    }
  }
  $("idea-paste").addEventListener("submit", (e) => {
    e.preventDefault();
    lookupShared($("idea-paste-input").value);
  });
  // Pasting a link looks it up straight away
  $("idea-paste-input").addEventListener("paste", () => {
    setTimeout(() => {
      const v = $("idea-paste-input").value;
      if (/https?:\/\//.test(v)) lookupShared(v);
    }, 0);
  });

  // ---------- expense dialog ----------
  let editingExpense = null;
  function openExpense(x) {
    editingExpense = x.id ? x : null;
    const t = trips.get(x.trip_id);
    const f = $("expense-form").elements;
    const members = getMembers();
    f.xpaid.replaceChildren(...members.map((m) => new Option(m.display_name, m.user_id)));
    f.xpaid.value = x.paid_by ?? getMe().id;
    f.xnote.value = x.note ?? "";
    f.xamount.value = x.amount_cents ? (x.amount_cents / 100).toFixed(2) : "";
    f.xcur.value = x.currency ?? "CHF";
    const today = localToday();
    f.xdate.value = x.spent_on ?? (today >= t.start_date && today <= t.end_date ? today : today);
    f.xsettle.checked = x.kind === "settlement";
    $("expense-delete").hidden = !editingExpense;
    $("expense-dialog-title").textContent = editingExpense ? tr("Edit expense") : x.kind === "settlement" ? tr("Settle up") : tr("Add expense");
    $("expense-dialog").showModal();
  }
  $("expense-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const amount = Math.round(parseFloat(f.xamount.value.replace(",", ".")) * 100);
    if (!(amount > 0)) return toast(tr("Enter an amount."));
    const row = {
      kind: f.xsettle.checked ? "settlement" : "expense",
      paid_by: f.xpaid.value,
      amount_cents: amount,
      currency: f.xcur.value,
      note: f.xnote.value.trim() || null,
      spent_on: f.xdate.value || localToday(),
    };
    $("expense-dialog").close();
    if (editingExpense) {
      const id = editingExpense.id;
      expenses.set(id, { ...(expenses.get(id) ?? editingExpense), ...row });
      offline.update("trip_expenses", { id }, row);
    } else {
      const local = offline.insert("trip_expenses", { ...row, trip_id: currentId, created_by: getMe().id });
      expenses.set(local.id, local);
    }
    render();
  });
  $("expense-delete").addEventListener("click", () => {
    const x = editingExpense;
    if (!x || !confirm(tr("Delete this expense?"))) return;
    $("expense-dialog").close();
    offline.remove("trip_expenses", { id: x.id });
    expenses.delete(x.id);
    render();
  });

  // ---------- "Add to which trip?" (the Routes app in the dock) ----------
  let pickResolve = null;
  /** Asks which trip the journey goes in (or makes a new one), adds it there. */
  function saveToPickedTrip(rows) {
    const day = rows[0]?.day;
    const today = localToday();
    const coming = [...trips.values()].filter((t) => !t.end_date || t.end_date >= today);
    // Trips the journey's day falls in first, then by date, trip ideas last
    const fits = (t) => t.start_date && t.start_date <= day && day <= t.end_date;
    coming.sort((a, b) => fits(b) - fits(a) || (a.start_date ?? "9999").localeCompare(b.start_date ?? "9999"));
    const choose = (tid) => {
      const done = pickResolve;
      pickResolve = null;
      $("route-trip-dialog").close();
      done({ outside: addEntries(tid, rows), name: trips.get(tid)?.name ?? "" });
    };
    const out = coming.map((t) => {
      const c = card(t, () => choose(t.id));
      if (fits(t)) c.classList.add("fits");
      return c;
    });
    const last = rows.at(-1);
    const newBtn = el("button", "small route-new-trip", tr("+ New trip for this journey"));
    newBtn.type = "button";
    newBtn.addEventListener("click", () => {
      const dest = last.title.split(" → ").at(-1);
      const t = offline.insert("trips", {
        name: dest.slice(0, 80), destination: dest.slice(0, 120),
        start_date: day ?? null, end_date: day ?? null,
        hue: HUES[trips.size % HUES.length], created_by: getMe().id,
      });
      trips.set(t.id, t);
      choose(t.id);
    });
    if (!out.length) out.push(el("p", "muted", tr("No upcoming trips yet.")));
    $("route-trip-list").replaceChildren(...out, newBtn);
    $("route-trip-dialog").showModal();
    return new Promise((resolve) => { pickResolve = resolve; });
  }
  $("route-trip-dialog").addEventListener("close", () => {
    if (pickResolve) { pickResolve(null); pickResolve = null; }
  });

  return { start, stop, load, onShow, openTrip, saveToPickedTrip };
}
