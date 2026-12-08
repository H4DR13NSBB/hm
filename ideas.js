// =============================================================================
// Idea box (dock drawer): suggestions for later, by topic (a date, a movie, a
// trip, an app, ...). Not a checklist: ideas are cards you heart. When you both
// heart one it floats to the top, "🎲 Pick one" draws one at random, and
// "We did it" puts it away in Done.
// =============================================================================

import { tr, locale } from "./i18n.js";
import { remapRows } from "./offline.js";

const $ = (id) => document.getElementById(id);

// Keys are stored in the database (schema.sql checks them); add new ones at the end.
export const TOPICS = [
  { key: "date",  emoji: "💕", label: "Date" },
  { key: "movie", emoji: "🎬", label: "Movie" },
  { key: "trip",  emoji: "✈️", label: "Trip" },
  { key: "food",  emoji: "🍝", label: "Food" },
  { key: "gift",  emoji: "🎁", label: "Gift" },
  { key: "app",   emoji: "📱", label: "App" },
  { key: "other", emoji: "💡", label: "Other" },
];
const topicOf = (key) => TOPICS.find((t) => t.key === key) ?? TOPICS.at(-1);
const FILTER_KEY = "duo-ideas-topic";

/**
 * @param deps.sb        Supabase (or demo) client
 * @param deps.getMe     () => { id } of the signed-in user
 * @param deps.getMembers () => [{ user_id, display_name }]
 * @param deps.colorOf   Map user id -> CSS colour
 * @param deps.toast     (message) => void
 * @param deps.offline   outbox + saved copy, so ideas work offline (offline.js)
 */
export function createIdeas({ sb, getMe, getMembers, colorOf, toast, offline }) {
  const ideas = new Map(); // id -> row
  let channel = null;
  let missing = false;      // schema.sql not rerun yet
  let filter = "all";
  let showDone = false;
  let editing = null;       // row being edited, or null for a new one
  let pickedTopic = "date";
  let drawn = null;         // the idea "Pick one" landed on
  try { filter = localStorage.getItem(FILTER_KEY) || "all"; } catch {}

  // ---------- data ----------
  async function load() {
    const { data, error } = await offline.select("ideas");
    if (error) {
      missing = /ideas|does not exist|schema cache/i.test(error.message);
      if (!missing) toast(tr("Couldn't load ideas: ") + error.message);
      ideas.clear();
      return render();
    }
    missing = false;
    ideas.clear();
    for (const r of data) ideas.set(r.id, r);
    render();
  }

  // An idea made offline reached the server: switch to its real id
  offline.on("inserted", (temp, row) => {
    if (!ideas.has(temp)) return;
    remapRows(ideas, temp, row);
    if (editing?.id === temp) editing = ideas.get(row.id);
    if (drawn?.id === temp) drawn = ideas.get(row.id);
    render();
  });

  function subscribe() {
    if (channel || missing) return;
    channel = sb
      .channel("ideas")
      .on("postgres_changes", { event: "*", schema: "public", table: "ideas" }, (p) => {
        if (p.eventType === "DELETE") ideas.delete(p.old.id);
        else ideas.set(p.new.id, p.new);
        render();
      })
      .subscribe();
  }

  async function open() {
    window.openAppPage("ideas");
    await load();
    subscribe();
  }

  function stop() {
    if (channel) sb.removeChannel(channel);
    channel = null;
    ideas.clear();
  }

  // ---------- rendering ----------
  const hearts = (r) => r.hearts ?? [];
  const both = (r) => getMembers().length > 1 && getMembers().every((m) => hearts(r).includes(m.user_id));
  const inFilter = (r) => filter === "all" || r.topic === filter;
  // both-hearted first, then most hearts, then newest
  const rank = (a, b) => (both(b) - both(a)) || (hearts(b).length - hearts(a).length) || b.created_at.localeCompare(a.created_at);

  function chip(label, active, onClick, count) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip" + (active ? " active" : "");
    b.textContent = label;
    if (count) {
      const c = document.createElement("span");
      c.className = "count";
      c.textContent = count;
      b.append(c);
    }
    b.addEventListener("click", onClick);
    return b;
  }

  function setFilter(key) {
    filter = key;
    try { localStorage.setItem(FILTER_KEY, key); } catch {}
    render();
  }

  function render() {
    if (!$("pane-ideas")) return;
    const all = [...ideas.values()];
    const open = all.filter((r) => !r.done_at);
    const countOf = (key) => open.filter((r) => r.topic === key).length;

    $("ideas-missing").hidden = !missing;
    $("idea-add").disabled = missing;
    $("idea-chips").replaceChildren(
      chip(tr("All|ideas"), filter === "all", () => setFilter("all"), open.length),
      ...TOPICS.map((t) => chip(`${t.emoji} ${tr(t.label)}`, filter === t.key, () => setFilter(t.key), countOf(t.key))),
    );

    const shown = open.filter(inFilter).sort(rank);
    const done = all.filter((r) => r.done_at && inFilter(r)).sort((a, b) => b.done_at.localeCompare(a.done_at));
    $("idea-pick").disabled = shown.length < 2;
    $("ideas-empty").hidden = missing || shown.length > 0;
    $("ideas-empty").textContent = filter === "all"
      ? tr("The box is empty. Tap + Idea to drop the first one in.")
      : tr("No {topic} ideas yet.", { topic: `${topicOf(filter).emoji} ${tr(topicOf(filter).label)}` });
    $("idea-grid").replaceChildren(...shown.map(card));

    $("ideas-done").hidden = !done.length;
    $("ideas-done-toggle").textContent = (showDone ? "▾ " : "▸ ") + tr("Done ({n})", { n: done.length });
    $("idea-done-grid").hidden = !showDone;
    $("idea-done-grid").replaceChildren(...(showDone ? done.map(card) : []));
  }

  function card(r) {
    const me = getMe()?.id;
    const t = topicOf(r.topic);
    const el = document.createElement("article");
    el.className = "idea" + (both(r) ? " both" : "") + (r.done_at ? " done" : "");
    el.style.setProperty("--c", colorOf.get(r.created_by) ?? "var(--accent)");
    // a little tilt, always the same for the same card
    el.style.setProperty("--tilt", `${((Math.abs(r.id) * 37) % 7) - 3}deg`);

    const top = document.createElement("div");
    top.className = "idea-top";
    const tag = document.createElement("span");
    tag.className = "idea-topic";
    tag.textContent = `${t.emoji} ${tr(t.label)}`;
    top.append(tag);
    if (both(r) && !r.done_at) {
      const b = document.createElement("span");
      b.className = "idea-both";
      b.textContent = tr("💞 You both want this");
      top.append(b);
    }

    const body = document.createElement("p");
    body.className = "idea-body";
    body.textContent = r.body;
    el.append(top, body);

    if (r.note) {
      const n = document.createElement("p");
      n.className = "idea-note";
      n.textContent = r.note;
      el.append(n);
    }
    if (r.url) {
      const a = document.createElement("a");
      a.className = "idea-link";
      a.href = r.url;
      a.target = "_blank";
      a.rel = "noopener";
      try { a.textContent = "🔗 " + new URL(r.url).hostname.replace(/^www\./, ""); } catch { a.textContent = "🔗 " + r.url; }
      a.addEventListener("click", (e) => e.stopPropagation());
      el.append(a);
    }

    const foot = document.createElement("div");
    foot.className = "idea-foot";
    if (r.done_at) {
      const d = document.createElement("small");
      d.className = "muted";
      d.textContent = tr("Done {date}", { date: new Date(r.done_at).toLocaleDateString(locale, { day: "numeric", month: "short" }) });
      foot.append(d);
    } else {
      const h = document.createElement("button");
      h.type = "button";
      const mine = hearts(r).includes(me);
      h.className = "idea-heart" + (mine ? " on" : "");
      h.setAttribute("aria-label", mine ? tr("Remove your heart") : tr("I'd like this too"));
      h.setAttribute("aria-pressed", String(mine));
      // one dot per heart, in that person's colour
      for (const id of hearts(r)) {
        const dot = document.createElement("i");
        dot.style.setProperty("--c", colorOf.get(id) ?? "var(--accent)");
        h.append(dot);
      }
      h.prepend(mine ? "♥" : "♡");
      h.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleHeart(r, h);
      });
      foot.append(h);
    }
    el.append(foot);

    el.tabIndex = 0;
    el.addEventListener("click", () => openEditor(r));
    el.addEventListener("keydown", (e) => { if (e.key === "Enter") openEditor(r); });
    return el;
  }

  function toggleHeart(r, btn) {
    const me = getMe()?.id;
    const next = hearts(r).includes(me) ? hearts(r).filter((id) => id !== me) : [...hearts(r), me];
    if (next.length > hearts(r).length) btn.classList.add("pop");
    ideas.set(r.id, { ...r, hearts: next });
    render();
    offline.update("ideas", { id: r.id }, { hearts: next });
  }

  // ---------- add / edit ----------
  function renderTopicPicker() {
    $("idea-topics").replaceChildren(...TOPICS.map((t) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip" + (t.key === pickedTopic ? " active" : "");
      b.textContent = `${t.emoji} ${tr(t.label)}`;
      b.addEventListener("click", () => { pickedTopic = t.key; renderTopicPicker(); });
      return b;
    }));
  }

  function openEditor(r = null) {
    editing = r;
    pickedTopic = r?.topic ?? (filter !== "all" ? filter : "date");
    renderTopicPicker();
    $("idea-title").textContent = r ? tr("Idea") : tr("New idea 💡");
    $("idea-body").value = r?.body ?? "";
    $("idea-note").value = r?.note ?? "";
    $("idea-url").value = r?.url ?? "";
    $("idea-delete").hidden = !r;
    $("idea-done").hidden = !r;
    $("idea-done").textContent = r?.done_at ? tr("↩ Not done") : tr("✓ We did it");
    const by = r && getMembers().find((m) => m.user_id === r.created_by);
    $("idea-by").hidden = !by;
    if (by) $("idea-by").textContent = tr("Idea from {name}", { name: by.display_name });
    $("idea-dialog").showModal();
    if (!r) $("idea-body").focus();
  }

  function save(e) {
    e.preventDefault();
    const body = $("idea-body").value.trim();
    if (!body) return $("idea-body").focus();
    let url = $("idea-url").value.trim();
    if (url && !/^https?:\/\//i.test(url)) url = "https://" + url;
    const row = { topic: pickedTopic, body: body.slice(0, 200), note: $("idea-note").value.trim().slice(0, 1000) || null, url: url.slice(0, 500) || null };
    if (editing) {
      ideas.set(editing.id, { ...(ideas.get(editing.id) ?? editing), ...row });
      offline.update("ideas", { id: editing.id }, row);
    } else {
      // you want your own idea
      const local = offline.insert("ideas", { ...row, hearts: [getMe().id] }, { created_by: getMe().id, done_at: null });
      ideas.set(local.id, local);
    }
    render();
    $("idea-dialog").close();
    if (!editing && filter !== "all" && filter !== pickedTopic) setFilter(pickedTopic);
  }

  function setDone(r, done) {
    const patch = { done_at: done ? new Date().toISOString() : null };
    ideas.set(r.id, { ...(ideas.get(r.id) ?? r), ...patch });
    render();
    offline.update("ideas", { id: r.id }, patch);
    if (done) toast(tr("Put away in Done ✓"));
  }

  // ---------- 🎲 pick one ----------
  function pick() {
    const pool = [...ideas.values()].filter((r) => !r.done_at && inFilter(r));
    if (!pool.length) return;
    // ideas you both hearted are twice as likely
    const weighted = pool.flatMap((r) => (both(r) ? [r, r] : [r]));
    const others = weighted.filter((r) => r.id !== drawn?.id);
    drawn = (others.length ? others : weighted)[Math.floor(Math.random() * (others.length || weighted.length))];
    const slot = $("idea-drawn");
    $("idea-pick-dialog").open || $("idea-pick-dialog").showModal();
    // shuffle through a few before landing
    let n = 0;
    slot.classList.add("spinning");
    const spin = setInterval(() => {
      const r = n < 8 ? pool[Math.floor(Math.random() * pool.length)] : drawn;
      slot.replaceChildren(card(r));
      if (n++ >= 8) {
        clearInterval(spin);
        slot.classList.remove("spinning");
        slot.firstChild?.classList.add("landed");
      }
    }, 80);
  }

  // ---------- wiring ----------
  $("idea-add").addEventListener("click", () => openEditor());
  $("idea-pick").addEventListener("click", pick);
  $("idea-again").addEventListener("click", pick);
  $("idea-form").addEventListener("submit", save);
  $("ideas-done-toggle").addEventListener("click", () => { showDone = !showDone; render(); });
  $("idea-delete").addEventListener("click", () => {
    if (!editing || !confirm(tr("Delete this idea?"))) return;
    ideas.delete(editing.id);
    offline.remove("ideas", { id: editing.id });
    render();
    $("idea-dialog").close();
  });
  $("idea-done").addEventListener("click", () => {
    if (!editing) return;
    setDone(editing, !editing.done_at);
    $("idea-dialog").close();
  });
  // the idea stays in the box until you tap it and say you did it
  $("idea-lets-go").addEventListener("click", () => {
    $("idea-pick-dialog").close();
    toast(tr("Have fun! 🎉"));
  });
  // tapping the drawn card itself opens it
  $("idea-drawn").addEventListener("click", (e) => {
    if (!drawn || $("idea-drawn").classList.contains("spinning") || e.target.closest(".idea-heart, a")) return;
    e.stopPropagation();
    $("idea-pick-dialog").close();
    openEditor(ideas.get(drawn.id) ?? drawn);
  }, true);

  return { open, load: () => (window.appPageOpen?.("ideas") ? load() : null), stop };
}
