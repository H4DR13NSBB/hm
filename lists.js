// =============================================================================
// Lists tab: shared checklists (call topics, groceries, ...).
// Both people can add, tick, edit and delete anything; changes sync live.
// =============================================================================

import { tr } from "./i18n.js";
import { remapRows } from "./offline.js";

const $ = (id) => document.getElementById(id);
const LAST_LIST_KEY = "duo-last-list";

/**
 * @param deps.sb          Supabase (or demo) client
 * @param deps.getMe       () => { id } of the signed-in user
 * @param deps.colorOf     Map user id -> CSS colour
 * @param deps.toast       (message) => void
 * @param deps.openEditor  (initialText, onSave) => void
 * @param deps.offline     outbox + saved copy, so lists work offline (offline.js)
 */
export function createLists({ sb, getMe, colorOf, toast, openEditor, offline }) {
  const lists = new Map();    // id -> list row
  const entries = new Map();  // id -> list_items row
  let currentId = null;
  let channel = null;

  // ---------- lifecycle ----------
  async function start() {
    await load();
    channel = sb
      .channel("lists")
      .on("postgres_changes", { event: "*", schema: "public", table: "lists" }, (p) => apply(lists, p))
      .on("postgres_changes", { event: "*", schema: "public", table: "list_items" }, (p) => apply(entries, p))
      .subscribe();
  }

  function stop() {
    if (channel) sb.removeChannel(channel);
    channel = null;
    lists.clear();
    entries.clear();
    currentId = null;
    render();
  }

  /** Full reload; also used to catch up when the app returns to the foreground. */
  async function load() {
    const [l, e] = await Promise.all([offline.select("lists"), offline.select("list_items")]);
    if (l.error || e.error) return toast(tr("Couldn't load lists: ") + (l.error ?? e.error).message);
    lists.clear();
    entries.clear();
    // trip packing lists live in the Trips tab
    l.data.filter((r) => r.trip_id == null).forEach((r) => lists.set(r.id, r));
    e.data.filter((r) => lists.has(r.list_id)).forEach((r) => entries.set(r.id, r));
    render();
  }

  // A list or item made offline reached the server: switch to its real id
  offline.on("inserted", (temp, row) => {
    remapRows(lists, temp, row);
    remapRows(entries, temp, row);
    if (currentId === temp) choose(row.id);
    else render();
  });

  function apply(map, p) {
    if (p.eventType !== "DELETE") {
      if (map === lists && p.new.trip_id != null) return;          // a trip's packing list
      if (map === entries && !lists.has(p.new.list_id)) return;    // item of a packing list
    }
    if (p.eventType === "DELETE") {
      map.delete(p.old.id);
      if (map === lists) {
        for (const [id, it] of entries) if (it.list_id === p.old.id) entries.delete(id);
      }
    } else {
      map.set(p.new.id, p.new);
    }
    render();
  }

  // ---------- rendering ----------
  function pickCurrent() {
    if (currentId != null && lists.has(currentId)) return;
    let saved = null;
    try { saved = Number(localStorage.getItem(LAST_LIST_KEY)); } catch {}
    currentId = lists.has(saved) ? saved : (sortedLists()[0]?.id ?? null);
  }
  function choose(id) {
    currentId = id;
    try { localStorage.setItem(LAST_LIST_KEY, String(id)); } catch {}
    render();
  }

  const sortedLists = () => [...lists.values()].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const openCount = (listId) => [...entries.values()].filter((e) => e.list_id === listId && !e.done).length;

  function render() {
    pickCurrent();

    // list picker chips
    const chips = sortedLists().map((l) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip" + (l.id === currentId ? " active" : "");
      b.textContent = l.name;
      const n = openCount(l.id);
      if (n) {
        const c = document.createElement("span");
        c.className = "count";
        c.textContent = n;
        b.append(c);
      }
      b.addEventListener("click", () => choose(l.id));
      return b;
    });
    const add = document.createElement("button");
    add.type = "button";
    add.className = "chip new";
    add.textContent = tr("+ New list");
    add.addEventListener("click", newList);
    $("list-chips").replaceChildren(...chips, add);

    const list = lists.get(currentId);
    $("list-body").hidden = !list;
    $("list-add").hidden = !list;
    $("lists-empty").hidden = !!list;
    if (!list) return;

    $("list-title").textContent = list.name;
    const mine = [...entries.values()].filter((e) => e.list_id === list.id);
    const open = mine.filter((e) => !e.done).sort((a, b) => a.created_at.localeCompare(b.created_at));
    const done = mine.filter((e) => e.done).sort((a, b) => (b.done_at ?? "").localeCompare(a.done_at ?? ""));

    $("list-open").replaceChildren(...open.map(row));
    $("list-open-empty").hidden = open.length > 0;
    $("list-done-wrap").hidden = done.length === 0;
    $("list-done-count").textContent = done.length;
    $("list-done").replaceChildren(...done.map(row));
  }

  function row(it) {
    const li = document.createElement("li");
    li.className = "entry" + (it.done ? " done" : "");
    li.style.setProperty("--c", colorOf.get(it.added_by) ?? "var(--muted)");

    const check = document.createElement("button");
    check.type = "button";
    check.className = "check";
    check.setAttribute("aria-label", it.done ? tr("Mark as not done") : tr("Mark as done"));
    check.setAttribute("aria-pressed", String(it.done));
    check.innerHTML = "<span>✓</span>";
    check.addEventListener("click", () => toggle(it));

    const text = document.createElement("button");
    text.type = "button";
    text.className = "entry-text";
    text.textContent = it.body;
    text.title = tr("Edit");
    text.addEventListener("click", () => openEditor(it.body, (body) => update(it, { body })));

    const del = document.createElement("button");
    del.type = "button";
    del.className = "entry-del";
    del.setAttribute("aria-label", tr("Delete"));
    del.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
    del.addEventListener("click", () => remove(it));

    li.append(check, text, del);
    return li;
  }

  // ---------- actions ----------
  function update(it, patch) {
    Object.assign(it, patch);
    render();
    offline.update("list_items", { id: it.id }, patch);
  }

  function toggle(it) {
    const done = !it.done;
    update(it, { done, done_at: done ? new Date().toISOString() : null });
  }

  function remove(it) {
    if (!confirm(tr('Delete "{x}"?', { x: it.body }))) return;
    entries.delete(it.id);
    render();
    offline.remove("list_items", { id: it.id });
  }

  $("list-add").addEventListener("submit", (e) => {
    e.preventDefault();
    const input = $("list-add-input");
    const body = input.value.trim();
    if (!body || currentId == null) return;
    input.value = ""; // keep focus so you can add several in a row
    const row = offline.insert("list_items", { list_id: currentId, body, added_by: getMe().id }, { done: false, done_at: null });
    entries.set(row.id, row);
    render();
  });

  function newList() {
    const name = prompt(tr("Name of the new list"), "")?.trim();
    if (!name) return;
    const row = offline.insert("lists", { name: name.slice(0, 60), created_by: getMe().id }, { trip_id: null });
    lists.set(row.id, row);
    choose(row.id);
  }

  $("list-rename").addEventListener("click", () => {
    const list = lists.get(currentId);
    if (!list) return;
    const name = prompt(tr("Rename list"), list.name)?.trim();
    if (!name || name === list.name) return;
    list.name = name.slice(0, 60);
    render();
    offline.update("lists", { id: list.id }, { name: list.name });
  });

  $("list-delete").addEventListener("click", () => {
    const list = lists.get(currentId);
    if (!list) return;
    const n = [...entries.values()].filter((e) => e.list_id === list.id).length;
    if (!confirm(tr(!n ? 'Delete the list "{name}"?' : n > 1 ? 'Delete the list "{name}" and its {n} items?' : 'Delete the list "{name}" and its 1 item?', { name: list.name, n }))) return;
    offline.remove("lists", { id: list.id });
    apply(lists, { eventType: "DELETE", old: { id: list.id } });
  });

  $("list-clear-done").addEventListener("click", () => {
    const done = [...entries.values()].filter((e) => e.list_id === currentId && e.done);
    if (!done.length || !confirm(tr(done.length > 1 ? "Remove {n} done items?" : "Remove 1 done item?", { n: done.length }))) return;
    // one by one, so items ticked offline (temporary ids) are handled too
    done.forEach((d) => { entries.delete(d.id); offline.remove("list_items", { id: d.id }); });
    render();
  });

  return { start, stop, load };
}
