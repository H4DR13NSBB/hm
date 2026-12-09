// =============================================================================
// Tic Tac (dock drawer): countdowns to anything.
//
// - A countdown has a start, and optionally an end (a work day, a weekend…).
//   Before the start it counts down to the start; between the two it counts
//   down to the end, and the bar fills up as the time goes by.
// - It can repeat: every day, Monday to Friday, on chosen weekdays, every
//   N weeks / months / years, optionally until a date. The next one is worked
//   out on the fly, so nothing needs updating when one goes by.
// - Times belong to the time zone of whoever made the countdown ("tz"): the end
//   of Hadrien's work day is 17:30 for him, wherever the other person is.
// - Trips with dates get a countdown on their own (start = the first thing with
//   a time on day 1, else midnight). Anyone can hide any countdown just for
//   themselves (countdown_hides); hidden ones wait at the bottom.
// - "🔒 Just for me" countdowns are only seen by whoever made them.
// - Works offline like Ideas: saved on the phone, changes go through the outbox.
// =============================================================================

import { tr, locale } from "./i18n.js";
import { remapRows } from "./offline.js";
import { hueOf, KINDS } from "./trips.js";

const $ = (id) => document.getElementById(id);
const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR;
const LOCAL_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const pad = (n) => String(n).padStart(2, "0");
const WEEK = [1, 2, 3, 4, 5, 6, 0]; // Monday first

// ---------- time zones (no library: Intl does the work) ----------
const fmts = new Map();
function partsIn(ms, tz) {
  let f = fmts.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric",
      hour: "numeric", minute: "numeric", second: "numeric",
    });
    fmts.set(tz, f);
  }
  const p = {};
  for (const x of f.formatToParts(ms)) if (x.type !== "literal") p[x.type] = Number(x.value);
  if (p.hour === 24) p.hour = 0;
  return p;
}
function safeTz(tz) {
  if (!tz) return LOCAL_TZ;
  try { partsIn(0, tz); return tz; } catch { return LOCAL_TZ; }
}
// Days are counted from 1970-01-01, as wall dates (no time zone)
const dayOf = (y, m, d) => Date.UTC(y, m, d) / DAY;
const dayOfParts = (p) => dayOf(p.year, p.month - 1, p.day);
const ymdOf = (day) => { const d = new Date(day * DAY); return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate() }; };
const ymdToDay = (s) => { const [y, m, d] = s.split("-").map(Number); return dayOf(y, m - 1, d); };
const dayToYmd = (day) => { const p = ymdOf(day); return `${p.y}-${pad(p.m + 1)}-${pad(p.d)}`; };
const weekday = (day) => (((day + 4) % 7) + 7) % 7; // 1970-01-01 was a Thursday
const mondayOf = (day) => day - ((weekday(day) + 6) % 7);
function offsetAt(ms, tz) {
  const p = partsIn(ms, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}
/** The moment it's `minutes` past midnight on wall date `day` in `tz`. */
function zoned(day, minutes, tz) {
  const wall = day * DAY + minutes * MIN;
  const t = wall - offsetAt(wall, tz);
  return wall - offsetAt(t, tz); // second pass gets DST changes right
}
const cityOf = (tz) => tz.split("/").pop().replace(/_/g, " ");

// ---------- when is the next one? ----------
const shapes = new WeakMap(); // row -> its start/end as wall date + time, in its time zone
function shapeOf(c) {
  let s = shapes.get(c);
  if (s) return s;
  const tz = safeTz(c.tz);
  const p = partsIn(Date.parse(c.starts_at), tz);
  const d0 = dayOfParts(p);
  s = { tz, d0, min0: p.hour * 60 + p.minute, end: null };
  if (c.ends_at) {
    const q = partsIn(Date.parse(c.ends_at), tz);
    s.end = { delta: dayOfParts(q) - d0, min: q.hour * 60 + q.minute };
  }
  shapes.set(c, s);
  return s;
}

/** The days it happens on, in order, from `fromDay` on (never before the first one). */
function* occurrenceDays(c, sh, fromDay) {
  const n = Math.max(1, c.repeat_every || 1);
  const { d0 } = sh;
  const until = c.repeat_until ? ymdToDay(c.repeat_until) : Infinity;
  const from = Math.max(d0, fromDay);
  switch (c.repeat) {
    case "daily":
      for (let k = Math.ceil((from - d0) / n); ; k++) {
        const d = d0 + k * n;
        if (d > until) return;
        yield d;
      }
    case "weekdays":
    case "weekly": {
      const set = c.repeat === "weekdays" ? [1, 2, 3, 4, 5] : c.repeat_days?.length ? c.repeat_days : [weekday(d0)];
      const w0 = mondayOf(d0);
      for (let d = from; d <= until; d++) {
        if (!set.includes(weekday(d))) continue;
        if (c.repeat === "weekly" && ((mondayOf(d) - w0) / 7) % n) continue;
        yield d;
      }
      return;
    }
    case "monthly":
    case "yearly": {
      const step = c.repeat === "yearly" ? 12 * n : n;
      const a = ymdOf(d0), b = ymdOf(from);
      for (let k = Math.max(0, Math.floor(((b.y - a.y) * 12 + b.m - a.m) / step) - 1); ; k++) {
        const mm = a.m + k * step;
        const y = a.y + Math.floor(mm / 12), m = mm % 12;
        const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); // the 31st -> the last day
        const d = dayOf(y, m, Math.min(a.d, last));
        if (d < from) continue;
        if (d > until) return;
        yield d;
      }
    }
    default:
      yield d0; // doesn't repeat
  }
}

// How far back to look so the previous one is found too (the bar fills from it)
const LOOKBACK = { daily: 1, weekdays: 4, weekly: 7, monthly: 31, yearly: 366 };

/** The next (or current) one: { s, e, prev } in ms; s = null once there are no more. */
function occurrence(c, now) {
  const sh = shapeOf(c);
  const back = (LOOKBACK[c.repeat] ?? 0) * Math.max(1, c.repeat_every || 1) + 2 + (sh.end?.delta ?? 0);
  const fromDay = dayOfParts(partsIn(now, sh.tz)) - back;
  let prev = null, i = 0;
  for (const d of occurrenceDays(c, sh, fromDay)) {
    const s = zoned(d, sh.min0, sh.tz);
    const e = sh.end ? zoned(d + sh.end.delta, sh.end.min, sh.tz) : null;
    if ((e ?? s) > now) return { s, e, prev };
    prev = { s, e };
    if (++i > 1000) break;
  }
  return { s: null, e: null, prev };
}

/** { phase: "before" | "during" | "over", target, from, s, e, at } */
function stateOf(item, now) {
  const t = item.timing(now);
  if (t.s == null) return { phase: "over", at: t.last };
  if (now < t.s) return { phase: "before", target: t.s, from: Math.min(t.from, now), s: t.s, e: t.e };
  return { phase: "during", target: t.e, from: t.s, s: t.s, e: t.e };
}

// ---------- words ----------
const fmt = (ms, tz, opts) => new Intl.DateTimeFormat(locale, { timeZone: tz, ...opts }).format(ms);
const TIME = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
const midnight = (p) => p.hour === 0 && p.minute === 0;
const dateOpts = (p, tz) => ({
  weekday: "short", day: "numeric", month: "short",
  ...(p.year !== partsIn(Date.now(), tz).year ? { year: "numeric" } : {}),
});
const wdName = (wd) => new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(Date.UTC(2024, 0, 7 + wd));
const fmtYmd = (ymd) => fmt(ymdToDay(ymd) * DAY, "UTC", { day: "numeric", month: "short", year: "numeric" });

function whenText(s, e, tz) {
  const p = partsIn(s, tz);
  let out = fmt(s, tz, dateOpts(p, tz));
  if (!midnight(p) || (e && !midnight(partsIn(e, tz)))) out += ", " + fmt(s, tz, TIME);
  if (e) {
    const q = partsIn(e, tz);
    if (q.year === p.year && q.month === p.month && q.day === p.day) out += "–" + fmt(e, tz, TIME);
    else out += " → " + fmt(e, tz, dateOpts(q, tz)) + (midnight(q) ? "" : ", " + fmt(e, tz, TIME));
  }
  if (tz !== LOCAL_TZ) out += " " + tr("({city} time)", { city: cityOf(tz) });
  return out;
}

function repeatText(c) {
  const n = Math.max(1, c.repeat_every || 1);
  let t;
  switch (c.repeat) {
    case "daily": t = n === 1 ? tr("Every day") : tr("Every {n} days", { n }); break;
    case "weekdays": t = tr("Mon–Fri"); break;
    case "weekly": {
      const set = c.repeat_days?.length ? c.repeat_days : [weekday(shapeOf(c).d0)];
      const days = WEEK.filter((d) => set.includes(d)).map(wdName).join(", ");
      t = n === 1 ? tr("Every {days}", { days }) : tr("Every {n} weeks: {days}", { n, days });
      break;
    }
    case "monthly": t = n === 1 ? tr("Every month") : tr("Every {n} months", { n }); break;
    case "yearly": t = n === 1 ? tr("Every year") : tr("Every {n} years", { n }); break;
    default: return "";
  }
  if (c.repeat_until) t += " " + tr("until {date}", { date: fmtYmd(c.repeat_until) });
  return t;
}

function split(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000)); // hits 0 right on time
  return { d: Math.floor(s / 86400), h: Math.floor(s / 3600) % 24, m: Math.floor(s / 60) % 60, s: s % 60 };
}

/**
 * @param deps.sb         Supabase (or demo) client
 * @param deps.getMe      () => { id } of the signed-in user
 * @param deps.getMembers () => [{ user_id, display_name }]
 * @param deps.colorOf    Map user id -> CSS colour
 * @param deps.toast      (message) => void
 * @param deps.offline    outbox + saved copy (offline.js)
 * @param deps.openTrip   (tripId) => void, shows that trip in Trips
 */
export function createTicTac({ sb, getMe, getMembers, colorOf, toast, offline, openTrip }) {
  const rows = new Map();   // countdown id -> row
  const hides = new Map();  // hide id -> { id, ref }
  let trips = [], entries = [];
  let channel = null;
  let missing = false;      // schema.sql not rerun yet
  let timer = null;
  let live = [];            // cards on screen: { el, update }
  const seen = new Map();   // key -> phase last shown (to cheer when one goes off)
  let showPast = false, showHidden = false;
  let editing = null;       // row being edited, or null for a new one
  let tripOpen = null;      // trip item whose sheet is open
  let days = [];            // weekdays picked in the editor

  // ---------- data ----------
  async function load() {
    const [c, h, t, e] = await Promise.all(["countdowns", "countdown_hides", "trips", "trip_entries"].map(offline.select));
    if (c.error) {
      missing = /countdowns|does not exist|schema cache/i.test(c.error.message);
      if (!missing) toast(tr("Couldn't load countdowns: ") + c.error.message);
      rows.clear();
    } else {
      missing = false;
      rows.clear();
      for (const r of c.data) rows.set(r.id, r);
    }
    hides.clear();
    if (!h.error) for (const r of h.data) hides.set(r.id, r);
    trips = t.error ? [] : t.data;
    entries = e.error ? [] : e.data;
    render();
  }

  offline.on("inserted", (temp, row) => {
    if (rows.has(temp)) remapRows(rows, temp, row);
    else if (hides.has(temp)) remapRows(hides, temp, row);
    else return;
    if (editing?.id === temp) editing = rows.get(row.id);
    render();
  });

  function subscribe() {
    if (channel || missing) return;
    channel = sb
      .channel("countdowns")
      .on("postgres_changes", { event: "*", schema: "public", table: "countdowns" }, (p) => {
        if (p.eventType === "DELETE") rows.delete(p.old.id);
        else if (p.new.private && p.new.created_by !== getMe()?.id) rows.delete(p.new.id);
        else rows.set(p.new.id, p.new);
        render();
      })
      .subscribe();
  }

  async function open() {
    window.openAppPage("tictac");
    await load();
    subscribe();
    tick();
  }

  function stop() {
    clearTimeout(timer);
    if (channel) sb.removeChannel(channel);
    channel = null;
    rows.clear();
    hides.clear();
    seen.clear();
    trips = [];
    entries = [];
  }

  const isOpen = () => window.appPageOpen?.("tictac");
  // Every second while Tic Tac is on screen, on the second
  function tick() {
    clearTimeout(timer);
    if (!isOpen()) return;
    const now = Date.now();
    // update every card (no short-circuit), then reorder if one went off or started
    if (live.map((l) => l.update(now)).some(Boolean)) render(true);
    timer = setTimeout(tick, 1000 - (now % 1000) + 5);
  }

  // ---------- the countdowns, as one list ----------
  const hiddenRef = (key) => [...hides.values()].find((h) => h.ref === key);

  function items() {
    const out = [];
    for (const c of rows.values()) {
      out.push({
        key: `c:${c.id}`, row: c, title: c.title, emoji: c.emoji || "⏳",
        color: colorOf.get(c.created_by) ?? "var(--accent)",
        timing(now) {
          const o = occurrence(c, now);
          const prevEnd = o.prev ? (o.prev.e ?? o.prev.s) : null;
          return { s: o.s, e: o.e, from: prevEnd ?? Date.parse(c.created_at), last: prevEnd ?? Date.parse(c.ends_at ?? c.starts_at) };
        },
        when: (st) => [whenText(st.s, st.e, shapeOf(c).tz), repeatText(c)].filter(Boolean).join(" · "),
      });
    }
    const today = dayToYmd(dayOfParts(partsIn(Date.now(), LOCAL_TZ)));
    for (const t of trips) {
      if (!t.start_date || !t.end_date || t.end_date < today) continue;
      // first thing with a time on day 1 (the flight, the train…), else midnight
      const first = entries
        .filter((e) => e.trip_id === t.id && e.day === t.start_date && e.time)
        .sort((a, b) => String(a.time).localeCompare(String(b.time)))[0];
      const [hh, mm] = first ? String(first.time).split(":").map(Number) : [0, 0];
      const s = zoned(ymdToDay(t.start_date), hh * 60 + mm, LOCAL_TZ);
      const e = zoned(ymdToDay(t.end_date) + 1, 0, LOCAL_TZ);
      const total = ymdToDay(t.end_date) - ymdToDay(t.start_date) + 1;
      out.push({
        key: `t:${t.id}`, trip: t, title: t.name,
        emoji: first && ["flight", "train"].includes(first.kind) ? KINDS[first.kind].icon : "🧳",
        color: `hsl(${hueOf(t)} 65% 55%)`,
        timing: (now) => (now >= e ? { s: null, last: e } : { s, e, from: Date.parse(t.created_at) }),
        when: () => {
          let w = fmt(s, LOCAL_TZ, dateOpts(partsIn(s, LOCAL_TZ), LOCAL_TZ));
          if (first) w += ", " + fmt(s, LOCAL_TZ, TIME);
          if (total > 1) w += " → " + fmt(e - DAY, LOCAL_TZ, dateOpts(partsIn(e - DAY, LOCAL_TZ), LOCAL_TZ));
          return [w, t.destination].filter(Boolean).join(" · ");
        },
        dayLabel: (now) => tr("Day {n} of {total}", { n: Math.min(total, Math.floor((now - zoned(ymdToDay(t.start_date), 0, LOCAL_TZ)) / DAY) + 1), total }),
      });
    }
    return out;
  }

  // ---------- rendering ----------
  function render(ticked = false) {
    if (!$("pane-tictac")) return;
    const now = Date.now();
    const all = items().map((it) => ({ it, st: stateOf(it, now) }));
    const rank = { during: 0, over: 1, before: 2 };
    const active = [], past = [], hidden = [];
    for (const x of all) {
      const recent = x.st.phase !== "over" || now - x.st.at < DAY;
      if (!recent && x.it.trip) continue; // a trip that's over just goes
      if (hiddenRef(x.it.key)) hidden.push(x);
      else if (recent) active.push(x);
      else past.push(x);
    }
    active.sort((a, b) => rank[a.st.phase] - rank[b.st.phase] || (a.st.target ?? -a.st.at) - (b.st.target ?? -b.st.at));
    past.sort((a, b) => b.st.at - a.st.at);

    // cheer when one goes off (or starts) while you're looking (not after an edit or a reload)
    for (const { it, st } of all) {
      const sig = st.phase + (st.target ?? "");
      if (ticked && seen.has(it.key) && seen.get(it.key) !== sig && !hiddenRef(it.key)) {
        toast(st.phase === "during" ? tr("▶ {title} has started", { title: it.title }) : `🎉 ${it.title}!`);
      }
      seen.set(it.key, sig);
    }

    live = [];
    $("tt-missing").hidden = !missing;
    $("tt-add").disabled = missing;
    $("tt-empty").hidden = missing || active.length > 0;
    $("tt-list").replaceChildren(...active.map((x, i) => card(x.it, now, i === 0 ? "lead" : "")));

    $("tt-past-wrap").hidden = !past.length;
    $("tt-past-toggle").textContent = (showPast ? "▾ " : "▸ ") + tr("Past ({n})", { n: past.length });
    $("tt-past").hidden = !showPast;
    $("tt-past").replaceChildren(...(showPast ? past.map((x) => card(x.it, now, "past")) : []));

    $("tt-hidden-wrap").hidden = !hidden.length;
    $("tt-hidden-toggle").textContent = (showHidden ? "▾ " : "▸ ") + tr("Hidden ({n})", { n: hidden.length });
    $("tt-hidden").hidden = !showHidden;
    $("tt-hidden").replaceChildren(...(showHidden ? hidden.map((x) => card(x.it, now, "hidden")) : []));
  }

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function card(it, now, variant) {
    const c = el("article", "tt-card" + (variant ? " " + variant : ""));
    c.style.setProperty("--c", it.color);
    const head = el("div", "tt-head");
    const titles = el("div", "tt-titles");
    const when = el("small", "tt-when");
    titles.append(el("b", "tt-title", it.title), when);
    head.append(el("span", "tt-emoji", it.emoji), titles);
    if (it.trip) head.append(el("span", "tt-tag", tr("Trip")));
    if (it.row?.private) head.append(el("span", "tt-tag", "🔒"));
    const label = el("p", "tt-label");
    const units = el("div", "tt-units");
    const cells = ["d", "h", "m", "s"].map((k) => {
      const u = el("span", "tt-unit tt-" + k);
      const n = el("b");
      const l = el("small");
      u.append(n, l);
      units.append(u);
      return { k, u, n, l };
    });
    const bar = el("div", "tt-bar");
    bar.append(el("i"));
    c.append(head, label, units, bar);

    let sig = null;
    function update(now) {
      const st = stateOf(it, now);
      const next = st.phase + (st.target ?? "");
      const changed = sig !== null && next !== sig;
      sig = next;
      if (st.phase === "over") {
        c.classList.add("over");
        label.textContent = variant === "past" || variant === "hidden" ? tr("Was on {date}", { date: fmt(st.at, LOCAL_TZ, { day: "numeric", month: "short", year: "numeric" }) }) : tr("🎉 It's time!");
        when.textContent = it.row ? whenText(Date.parse(it.row.starts_at), it.row.ends_at ? Date.parse(it.row.ends_at) : null, shapeOf(it.row).tz) : "";
        units.hidden = true;
        bar.style.setProperty("--p", 1);
        return changed;
      }
      when.textContent = it.when(st);
      label.textContent = st.phase === "during"
        ? (it.dayLabel ? it.dayLabel(now) + " · " : "") + tr("Ends in")
        : st.e ? tr("Starts in") : tr("Time to go");
      c.classList.toggle("during", st.phase === "during");
      const left = split(st.target - now);
      for (const { k, u, n, l } of cells) {
        const v = left[k];
        n.textContent = k === "d" ? String(v) : pad(v);
        l.textContent = k === "d" ? tr(v === 1 ? "day" : "days") : k === "h" ? tr(v === 1 ? "hour" : "hours") : k === "m" ? tr("min") : tr("sec");
        if (k === "d") u.hidden = v === 0;
      }
      const span = st.target - st.from;
      bar.style.setProperty("--p", span > 0 ? Math.max(0, Math.min(1, (now - st.from) / span)).toFixed(4) : 1);
      return changed;
    }
    update(now);
    live.push({ el: c, update });

    c.tabIndex = 0;
    const act = () => {
      if (variant === "hidden") return unhide(it);
      if (it.trip) return openTripSheet(it);
      openEditor(rows.get(it.row.id) ?? it.row);
    };
    c.addEventListener("click", act);
    c.addEventListener("keydown", (e) => { if (e.key === "Enter") act(); });
    return c;
  }

  // ---------- hiding (just for me) ----------
  function hide(key) {
    if (hiddenRef(key)) return;
    const local = offline.insert("countdown_hides", { ref: key }, { user_id: getMe().id });
    hides.set(local.id, local);
    render();
    toast(tr("Hidden. It's waiting at the bottom if you want it back."));
  }
  function unhide(it) {
    const h = hiddenRef(it.key);
    if (!h) return;
    hides.delete(h.id);
    offline.remove("countdown_hides", { id: h.id });
    render();
    toast(tr("{title} is back", { title: it.title }));
  }

  function openTripSheet(it) {
    tripOpen = it;
    $("tt-trip-title").textContent = `${it.emoji} ${it.title}`;
    $("tt-trip-dialog").showModal();
  }

  // ---------- add / edit ----------
  const ymdLocal = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  function presets() {
    const now = new Date();
    const y = now.getFullYear();
    const at = (yy, m, d, h = 0, mi = 0) => new Date(yy, m, d, h, mi);
    const yearly = (m, d) => (at(y, m, d) > now ? at(y, m, d) : at(y + 1, m, d));
    const friday = at(y, now.getMonth(), now.getDate() - ((now.getDay() + 2) % 7), 18); // this week's (or today's)
    const pay = at(y, now.getMonth(), 25) > now ? at(y, now.getMonth(), 25) : at(y, now.getMonth() + 1, 25);
    return [
      { emoji: "🎆", title: tr("New Year"), start: at(y + 1, 0, 1), repeat: "yearly" },
      { emoji: "💼", title: tr("End of the work day"), start: at(y, now.getMonth(), now.getDate(), 9), end: at(y, now.getMonth(), now.getDate(), 17, 30), repeat: "weekdays" },
      { emoji: "🍹", title: tr("Weekend"), start: friday, end: at(friday.getFullYear(), friday.getMonth(), friday.getDate() + 3), repeat: "weekly", days: [5] },
      { emoji: "🎄", title: tr("Christmas"), start: yearly(11, 25), repeat: "yearly" },
      { emoji: "💸", title: tr("Payday"), start: pay, repeat: "monthly" },
      { emoji: "🎂", title: tr("Birthday"), start: null, repeat: "yearly" },
    ];
  }

  function applyPreset(p) {
    const f = $("tt-form");
    f.ttemoji.value = p.emoji;
    f.ttname.value = p.title;
    f.ttdate.value = p.start ? ymdLocal(p.start) : "";
    f.tttime.value = p.start && (p.start.getHours() || p.start.getMinutes()) ? hm(p.start) : "";
    f.tthasend.checked = !!p.end;
    f.ttenddate.value = p.end ? ymdLocal(p.end) : "";
    f.ttendtime.value = p.end && (p.end.getHours() || p.end.getMinutes()) ? hm(p.end) : "";
    f.ttrepeat.value = p.repeat;
    f.ttevery.value = 1;
    f.ttuntil.value = "";
    days = p.days ?? [];
    syncForm();
    (p.start ? f.ttname : f.ttdate).focus();
  }

  const UNIT = { daily: "days", weekly: "weeks", monthly: "months", yearly: "years" };
  function syncForm() {
    const f = $("tt-form");
    const r = f.ttrepeat.value;
    $("tt-end").hidden = !f.tthasend.checked;
    $("tt-start-label").textContent = f.tthasend.checked ? tr("Starts on") : tr("Date");
    $("tt-repeat-more").hidden = r === "none";
    $("tt-days").hidden = r !== "weekly";
    $("tt-every-field").hidden = !UNIT[r];
    if (UNIT[r]) $("tt-every-label").textContent = tr("Every how many {unit}?", { unit: tr(UNIT[r]) });
    if (r === "weekly" && !days.length && f.ttdate.value) days = [weekday(ymdToDay(f.ttdate.value))];
    $("tt-days").replaceChildren(...WEEK.map((d) => {
      const b = el("button", "chip" + (days.includes(d) ? " active" : ""), wdName(d));
      b.type = "button";
      b.setAttribute("aria-pressed", String(days.includes(d)));
      b.addEventListener("click", () => {
        days = days.includes(d) ? days.filter((x) => x !== d) : [...days, d];
        syncForm();
      });
      return b;
    }));
  }

  function openEditor(c = null) {
    editing = c;
    const f = $("tt-form");
    const me = getMe()?.id;
    const tz = c ? shapeOf(c).tz : LOCAL_TZ;
    $("tt-title").textContent = c ? tr("Countdown") : tr("New countdown ⏳");
    $("tt-presets").hidden = !!c;
    if (!c) {
      $("tt-presets").replaceChildren(...presets().map((p) => {
        const b = el("button", "chip", `${p.emoji} ${p.title}`);
        b.type = "button";
        b.addEventListener("click", () => applyPreset(p));
        return b;
      }));
    }
    const asInputs = (iso) => {
      if (!iso) return { date: "", time: "" };
      const p = partsIn(Date.parse(iso), tz);
      return { date: `${p.year}-${pad(p.month)}-${pad(p.day)}`, time: midnight(p) ? "" : `${pad(p.hour)}:${pad(p.minute)}` };
    };
    const s = asInputs(c?.starts_at), e = asInputs(c?.ends_at);
    f.ttemoji.value = c?.emoji ?? "";
    f.ttname.value = c?.title ?? "";
    f.ttdate.value = s.date;
    f.tttime.value = s.time;
    f.tthasend.checked = !!c?.ends_at;
    f.ttenddate.value = e.date;
    f.ttendtime.value = e.time;
    f.ttrepeat.value = c?.repeat ?? "none";
    f.ttevery.value = c?.repeat_every ?? 1;
    f.ttuntil.value = c?.repeat_until ?? "";
    f.ttprivate.checked = !!c?.private;
    f.ttprivate.disabled = !!c && c.created_by !== me;
    days = c?.repeat_days ?? [];
    syncForm();

    $("tt-delete").hidden = !c;
    $("tt-hide").hidden = !c || c.id < 0;
    const by = c && c.created_by !== me && getMembers().find((m) => m.user_id === c.created_by);
    const notes = [];
    if (by) notes.push(tr("Made by {name}", { name: by.display_name }));
    if (tz !== LOCAL_TZ) notes.push(tr("Times are in {city} time.", { city: cityOf(tz) }));
    $("tt-note").hidden = !notes.length;
    $("tt-note").textContent = notes.join(" · ");
    $("tt-dialog").showModal();
    if (!c) f.ttname.focus();
  }

  function save(ev) {
    ev.preventDefault();
    const f = $("tt-form");
    const title = f.ttname.value.trim();
    if (!title) return f.ttname.focus();
    if (!f.ttdate.value) { toast(tr("Pick a date.")); return f.ttdate.focus(); }
    const tz = editing ? shapeOf(editing).tz : LOCAL_TZ;
    const at = (date, time) => {
      const [h, m] = (time || "00:00").split(":").map(Number);
      return zoned(ymdToDay(date), h * 60 + m, tz);
    };
    const start = at(f.ttdate.value, f.tttime.value);
    let end = null;
    if (f.tthasend.checked) {
      if (!f.ttenddate.value && !f.ttendtime.value) return toast(tr("Say when it ends, or untick “It has an end”."));
      end = at(f.ttenddate.value || f.ttdate.value, f.ttendtime.value);
      // an end time earlier than the start, same day: the next day (a night shift)
      if (end <= start && !f.ttenddate.value) end = at(dayToYmd(ymdToDay(f.ttdate.value) + 1), f.ttendtime.value);
      if (end <= start) return toast(tr("The end has to be after the start."));
    }
    const repeat = f.ttrepeat.value;
    if (repeat === "weekly" && !days.length) return toast(tr("Pick at least one day of the week."));
    const until = repeat !== "none" && f.ttuntil.value ? f.ttuntil.value : null;
    if (until && until < f.ttdate.value) return toast(tr("“Until” has to be after the first one."));
    if (!editing && repeat === "none" && (end ?? start) <= Date.now()) return toast(tr("That's already in the past."));
    const row = {
      title: title.slice(0, 80),
      emoji: [...f.ttemoji.value.trim()].slice(0, 4).join("") || null,
      starts_at: new Date(start).toISOString(),
      ends_at: end ? new Date(end).toISOString() : null,
      tz,
      repeat,
      repeat_every: UNIT[repeat] ? Math.max(1, Math.min(99, Math.round(+f.ttevery.value) || 1)) : 1,
      repeat_days: repeat === "weekly" ? [...days].sort() : null,
      repeat_until: until,
    };
    if (!editing || editing.created_by === getMe().id) row.private = f.ttprivate.checked;
    if (editing) {
      rows.set(editing.id, { ...(rows.get(editing.id) ?? editing), ...row });
      offline.update("countdowns", { id: editing.id }, row);
    } else {
      const local = offline.insert("countdowns", row, { created_by: getMe().id, private: row.private });
      rows.set(local.id, local);
    }
    render();
    $("tt-dialog").close();
  }

  // ---------- wiring ----------
  $("tt-add").addEventListener("click", () => openEditor());
  $("tt-form").addEventListener("submit", save);
  for (const id of ["tt-has-end", "tt-repeat", "tt-date"]) $(id).addEventListener("change", syncForm);
  $("tt-past-toggle").addEventListener("click", () => { showPast = !showPast; render(); });
  $("tt-hidden-toggle").addEventListener("click", () => { showHidden = !showHidden; render(); });
  $("tt-delete").addEventListener("click", () => {
    if (!editing || !confirm(tr("Delete this countdown?"))) return;
    rows.delete(editing.id);
    offline.remove("countdowns", { id: editing.id });
    const h = hiddenRef(`c:${editing.id}`);
    if (h) { hides.delete(h.id); offline.remove("countdown_hides", { id: h.id }); }
    render();
    $("tt-dialog").close();
  });
  $("tt-hide").addEventListener("click", () => {
    if (!editing) return;
    $("tt-dialog").close();
    hide(`c:${editing.id}`);
  });
  $("tt-trip-hide").addEventListener("click", () => {
    $("tt-trip-dialog").close();
    if (tripOpen) hide(tripOpen.key);
  });
  $("tt-trip-open").addEventListener("click", () => {
    $("tt-trip-dialog").close();
    if (tripOpen) openTrip(tripOpen.trip.id);
  });

  return { open, load: () => (isOpen() ? load().then(tick) : null), stop };
}
