// =============================================================================
// Together bar, just under the top bar: each person's local time at either end,
// and a countdown to the next visit in the middle. The bar fills in from both
// ends (one colour each) and the two halves meet in the middle on the day.
// Tap it to set or change the next visit. Each phone saves its own timezone
// when Duo opens, so the clocks follow you when you travel.
// =============================================================================

import { tr, locale } from "./i18n.js";

const $ = (id) => document.getElementById(id);
const HOUR = 3600e3;
const DAY = 24 * HOUR;

/** "2026-12-24T14:30" for a datetime-local input, on this phone's clock. */
function toInput(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
const fromInput = (v) => (v ? new Date(v).toISOString() : null);

function clock(tz) {
  try {
    return new Intl.DateTimeFormat(locale, { timeZone: tz || undefined, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
  } catch { return "--:--"; }
}
function hourIn(tz) {
  try {
    return Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz || undefined, hour: "numeric", hourCycle: "h23" }).format(new Date()));
  } catch { return 12; }
}

/**
 * @param deps.sb          Supabase (or demo) client
 * @param deps.getMe       () => { id } of the signed-in user
 * @param deps.getMembers  () => [{ user_id, display_name }], sorted by name (left, right)
 * @param deps.colorOf     Map user id -> CSS colour
 * @param deps.toast       (message) => void
 */
export function createTogether({ sb, getMe, getMembers, colorOf, toast }) {
  let visit = null;          // { next_at, until_at, last_at, since }
  let zones = new Map();     // user id -> timezone
  let channel = null;
  let timer = null;
  let ready = false;

  function render() {
    const bar = $("together");
    const members = getMembers();
    if (!ready || members.length < 2) { bar.hidden = true; return; }
    bar.hidden = false;

    // The clocks: left person on the left, like the legend
    members.slice(0, 2).forEach((m, i) => {
      const el = $(i === 0 ? "tg-left" : "tg-right");
      const tz = zones.get(m.user_id);
      const h = hourIn(tz);
      el.style.setProperty("--c", colorOf.get(m.user_id));
      el.querySelector(".tg-time").textContent = clock(tz);
      el.querySelector(".tg-sky").textContent = h >= 22 || h < 7 ? "🌙" : "☀️";
      el.title = tz ? `${m.display_name} · ${tz.replace(/_/g, " ")}` : m.display_name;
    });
    $("tg-track").style.setProperty("--l", colorOf.get(members[0].user_id));
    $("tg-track").style.setProperty("--r", colorOf.get(members[1].user_id));

    // The countdown
    const now = Date.now();
    const next = visit?.next_at ? Date.parse(visit.next_at) : null;
    const until = visit?.until_at ? Date.parse(visit.until_at) : next && next + DAY;
    let p = 0;
    let text;
    if (!next || now >= until) {
      text = next ? tr("When's the next visit?") : tr("Set the next visit");
    } else if (now >= next) {
      p = 1;
      text = tr("Together 💞");
    } else {
      // fill from the last visit if you gave one, else from when the date was set
      const since = Math.min(Date.parse(visit.last_at || visit.since) || now, now);
      p = next > since ? (now - since) / (next - since) : 1;
      const left = next - now;
      text = left >= 2 * DAY ? tr("{n} days to go", { n: Math.ceil(left / DAY) })
        : left >= HOUR ? tr("{n} h to go", { n: Math.round(left / HOUR) })
        : tr("{n} min to go", { n: Math.max(1, Math.round(left / 60e3)) });
    }
    $("tg-track").style.setProperty("--p", Math.max(0, Math.min(1, p)).toFixed(4));
    $("tg-track").classList.toggle("met", p >= 1);
    $("tg-text").textContent = text;
    $("together").setAttribute("aria-label", text);
  }

  // Tick on the minute, so the clocks turn over when they should
  function tick() {
    clearTimeout(timer);
    render();
    timer = setTimeout(tick, 60e3 - (Date.now() % 60e3) + 50);
  }

  async function load() {
    if (!getMe()) return;
    const [v, m] = await Promise.all([
      sb.from("together").select("next_at, until_at, last_at, since").maybeSingle(),
      sb.from("members").select("user_id, timezone"),
    ]);
    if (v.error || m.error) return; // schema not run yet: keep the bar hidden
    visit = v.data;
    zones = new Map(m.data.map((r) => [r.user_id, r.timezone]));
    zones.set(getMe().id, Intl.DateTimeFormat().resolvedOptions().timeZone);
    ready = true;
    render();
  }

  function openDialog() {
    const f = $("visit-form");
    const next = visit?.next_at ? Date.parse(visit.next_at) : null;
    const end = visit?.until_at ? Date.parse(visit.until_at) : next && next + DAY;
    if (next && Date.now() >= end) {
      // that visit is over: start the next one from where it ended
      f.vat.value = "";
      f.vuntil.value = "";
      f.vlast.value = toInput(new Date(end).toISOString());
    } else {
      f.vat.value = toInput(visit?.next_at);
      f.vuntil.value = toInput(visit?.until_at);
      f.vlast.value = toInput(visit?.last_at);
    }
    $("visit-clear").hidden = !visit?.next_at;
    $("visit-dialog").showModal();
  }

  async function saveVisit(at, until, last) {
    if (at && until && until <= at) return toast(tr("The end has to be after the start."));
    if (at && last && last >= at) return toast(tr("The last visit has to be before the next one."));
    const { error } = await sb.rpc("set_visit", { v_at: at, v_until: until, v_last: last });
    if (error) return toast(tr("Couldn't save the visit.") + " " + error.message);
    $("visit-dialog").close();
    await load();
  }

  $("together").addEventListener("click", openDialog);
  $("visit-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target;
    if (!f.vat.value) return toast(tr("Pick when you'll see each other."));
    saveVisit(fromInput(f.vat.value), fromInput(f.vuntil.value), fromInput(f.vlast.value));
  });
  $("visit-clear").addEventListener("click", () => saveVisit(null, null, null));

  return {
    async start() {
      sb.rpc("set_my_timezone", { tz: Intl.DateTimeFormat().resolvedOptions().timeZone }).then(() => {}, () => {});
      channel = sb.channel("together")
        .on("postgres_changes", { event: "*", schema: "public", table: "together" }, (payload) => {
          if (payload.new?.since) { visit = payload.new; render(); }
        })
        .subscribe();
      await load();
      tick();
    },
    stop() {
      clearTimeout(timer);
      if (channel) sb.removeChannel(channel);
      channel = null;
      ready = false;
      visit = null;
      $("together").hidden = true;
      if ($("visit-dialog").open) $("visit-dialog").close();
    },
    load,
    render,
  };
}
