// =============================================================================
// Drinks (dock drawer): a tally of what each of you drinks (beer / wine /
// other) and a timeline of the latest drinks.
//
// - "+ Drink" logs one by hand: a name, a label photo and/or an Untappd or
//   Vivino link (table `drinks`).
// - Untappd check-ins come from the public profile page, read by the
//   duo-photos Worker (GET /drinks/untappd, cached 6 hours: Untappd gives out
//   no API keys any more). Each new check-in adds 1 to that person's beers:
//   the app reports Untappd's total check-ins and Supabase counts the increase
//   (drinks_untappd_seen in schema.sql). Check-ins aren't stored.
// - Works offline: logged drinks are saved on the phone and drinks logged
//   offline go through the outbox (offline.js). A label photo picked offline
//   waits on the phone too and is uploaded once its drink reaches the server.
// Add the second person's Untappd to ACCOUNTS.
// =============================================================================

import { tr, locale } from "./i18n.js";
import { remapRows, cachedQuery, kvGet, kvSet, isNetworkError } from "./offline.js";

const $ = (id) => document.getElementById(id);
const SAVED_KEY = "duo-drinks";
const PAGE = 30;

/** name: display name in members. untappd: Untappd username. */
export const ACCOUNTS = [
  { name: "Hadrien", untappd: "h4dr13n" },
];

// Keys are stored in the database (schema.sql checks them)
export const KINDS = [
  { key: "beer",  emoji: "🍺", label: "Beer" },
  { key: "wine",  emoji: "🍷", label: "Wine" },
  { key: "other", emoji: "🍹", label: "Other|drink" },
];
const kindOf = (key) => KINDS.find((k) => k.key === key) ?? KINDS.at(-1);

/** What an Untappd / Vivino link tells us: { kind, name } (either may be null). */
export function guessFromLink(url) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(url) ? url : "https://" + url); } catch { return { kind: null, name: null }; }
  const host = u.hostname.replace(/^www\./, "");
  const parts = u.pathname.split("/").filter(Boolean);
  const words = (slug) => decodeURIComponent(slug).replace(/[-_]+/g, " ").replace(/\b\p{L}/gu, (c) => c.toUpperCase()).trim() || null;
  if (/(^|\.)untappd\.com$/.test(host) || host === "untp.beer") {
    const b = parts.indexOf("b");
    return { kind: "beer", name: b >= 0 && parts[b + 1] ? words(parts[b + 1]) : null };
  }
  if (/(^|\.)vivino\.com$/.test(host)) {
    const w = parts.indexOf("w");
    return { kind: "wine", name: w > 0 ? words(parts[w - 1]) : null };
  }
  return { kind: null, name: null };
}

/**
 * @param deps.sb            Supabase (or demo) client
 * @param deps.getMe         () => { id } of the signed-in user
 * @param deps.getMembers    () => [{ user_id, display_name }]
 * @param deps.colorOf       Map user id -> CSS colour
 * @param deps.toast         (message) => void
 * @param deps.photos        upload / remove / urls (app.js)
 * @param deps.compressImage (file) => { blob }
 * @param deps.offline       outbox + saved copy, so drinks work offline (offline.js)
 * @param deps.fetchUntappd  (user, fresh) => Promise<{profile, checkins, fetched_at, private}>, or null without the Worker
 */
export function createDrinks({ sb, getMe, getMembers, colorOf, toast, photos, compressImage, offline, fetchUntappd }) {
  const rows = new Map();     // id -> drinks row
  const untappdBeers = new Map(); // user id -> beers counted from Untappd
  const photoUrls = new Map(); // photo_path -> signed url
  let saved = {};             // untappd username -> last Worker result
  const errors = {};          // untappd username -> message
  let missing = false;        // schema.sql not rerun yet
  let loadingUntappd = false;
  let channel = null;
  let shown = PAGE;
  let editing = null;         // row being edited, or null for a new one
  let pickedKind = "beer";
  let kindTouched = false;    // picked by hand, so a pasted link doesn't change it
  let newPhoto = null;        // { blob, url } waiting to be uploaded
  let dropPhoto = false;      // editing: remove the current photo
  let rating = null;          // 0–5 in quarters, or null = not rated
  let photoQueue = [];        // [{ id, blob, old }] photos picked offline, waiting to be uploaded
  let photoQueueUser = null;
  let deleteQueue = [];       // storage paths to delete that couldn't be reached (offline)
  let deleting = null;
  let uploadingPhotos = null;
  const queuedUrls = new Map(); // drink id -> object URL of its waiting photo
  try { saved = JSON.parse(localStorage.getItem(SAVED_KEY)) || {}; } catch {}

  const memberByName = (name) => getMembers().find((m) => m.display_name === name);
  const nameOf = (id) => getMembers().find((m) => m.user_id === id)?.display_name ?? "";

  // ---------- data ----------
  async function load() {
    const uid = getMe()?.id;
    if (!uid) return;
    await loadPhotoQueue(uid);
    const [d, u] = await Promise.all([
      offline.select("drinks"),
      cachedQuery(`${uid}:t:drink_untappd`, () => sb.from("drink_untappd").select("user_id, beers")),
    ]);
    if (d.error) {
      missing = /drink|does not exist|schema cache/i.test(d.error.message);
      if (!missing) toast(tr("Couldn't load drinks: ") + d.error.message);
      return render();
    }
    missing = false;
    rows.clear();
    for (const r of d.data) rows.set(r.id, r);
    if (!u.error) {
      untappdBeers.clear();
      for (const r of u.data) untappdBeers.set(r.user_id, r.beers);
    }
    render();
    signPhotos();
    uploadPhotos();
    deletePhotos();
  }

  // A drink logged offline reached the server: switch to its real id
  offline.on("inserted", (temp, row) => {
    if (!rows.has(temp)) return;
    remapRows(rows, temp, row);
    if (editing?.id === temp) editing = rows.get(row.id);
    let moved = false;
    for (const q of photoQueue) if (q.id === temp) { q.id = row.id; moved = true; }
    if (queuedUrls.has(temp)) { queuedUrls.set(row.id, queuedUrls.get(temp)); queuedUrls.delete(temp); }
    if (moved) savePhotoQueue().then(uploadPhotos);
    render();
  });
  window.addEventListener("online", () => { uploadPhotos(); deletePhotos(); });

  // ---------- photos picked offline ----------
  const queueKey = (uid) => `${uid}:drinks-photos`;

  async function loadPhotoQueue(uid) {
    if (photoQueueUser === uid) return;
    const saved = await kvGet(queueKey(uid));
    photoQueue = saved?.items ?? [];
    deleteQueue = saved?.deletes ?? [];
    photoQueueUser = uid;
    for (const q of photoQueue) if (!queuedUrls.has(q.id)) queuedUrls.set(q.id, URL.createObjectURL(q.blob));
  }
  const savePhotoQueue = () => (photoQueueUser ? kvSet(queueKey(photoQueueUser), { items: photoQueue, deletes: deleteQueue }) : Promise.resolve());

  /** Delete a photo from storage; offline, it's remembered and deleted once back online. */
  function removePhoto(path) {
    if (!path) return;
    if (!deleteQueue.includes(path)) deleteQueue.push(path);
    savePhotoQueue().then(deletePhotos);
  }

  function deletePhotos() {
    if (deleting || !navigator.onLine || !deleteQueue.length) return deleting;
    deleting = (async () => {
      for (const path of [...deleteQueue]) {
        try {
          await photos.remove(path);
        } catch (e) {
          if (isNetworkError(e)) break; // try again later
          // anything else (already gone, ...): nothing more to do
        }
        deleteQueue = deleteQueue.filter((p) => p !== path);
        photoUrls.delete(path);
        await savePhotoQueue();
      }
    })().finally(() => { deleting = null; });
    return deleting;
  }

  function queuePhoto(id, blob, old) {
    // a newer photo for the same drink replaces the waiting one
    const prev = photoQueue.find((q) => q.id === id);
    photoQueue = photoQueue.filter((q) => q.id !== id);
    photoQueue.push({ id, blob, old: prev ? prev.old : old });
    if (queuedUrls.has(id)) URL.revokeObjectURL(queuedUrls.get(id));
    queuedUrls.set(id, URL.createObjectURL(blob));
    return savePhotoQueue();
  }

  function unqueuePhoto(id) {
    if (!photoQueue.some((q) => q.id === id)) return;
    photoQueue = photoQueue.filter((q) => q.id !== id);
    if (queuedUrls.has(id)) URL.revokeObjectURL(queuedUrls.get(id));
    queuedUrls.delete(id);
    savePhotoQueue();
  }

  /** Upload the waiting photos whose drinks are on the server (real ids). */
  function uploadPhotos() {
    if (uploadingPhotos || !navigator.onLine || !photoQueue.some((q) => offline.resolve(q.id) > 0)) return uploadingPhotos;
    uploadingPhotos = (async () => {
      for (const q of [...photoQueue]) {
        const id = offline.resolve(q.id);
        if (!(id > 0) || !getMe()) continue;
        let path;
        try {
          path = await photos.upload(getMe().id, q.blob);
        } catch (e) {
          if (isNetworkError(e)) break;
          toast(tr("Couldn't upload the photo: ") + e.message);
          photoQueue = photoQueue.filter((x) => x !== q);
          await savePhotoQueue();
          continue;
        }
        offline.update("drinks", { id }, { photo_path: path });
        if (q.old) removePhoto(q.old);
        const url = queuedUrls.get(q.id) ?? queuedUrls.get(id);
        if (url) photoUrls.set(path, url);
        queuedUrls.delete(q.id);
        queuedUrls.delete(id);
        const r = rows.get(id);
        if (r) rows.set(id, { ...r, photo_path: path });
        photoQueue = photoQueue.filter((x) => x !== q);
        await savePhotoQueue();
        render();
      }
    })().finally(() => { uploadingPhotos = null; });
    return uploadingPhotos;
  }

  async function signPhotos() {
    const paths = [...rows.values()].map((r) => r.photo_path).filter((p) => p && !photoUrls.has(p));
    if (!paths.length) return;
    try {
      for (const [p, url] of await photos.urls(paths)) photoUrls.set(p, url);
      render();
    } catch {}
  }

  async function loadUntappd(fresh = false) {
    if (!fetchUntappd || loadingUntappd) return;
    loadingUntappd = true;
    render();
    await Promise.all(ACCOUNTS.map(async (a) => {
      try {
        const data = await fetchUntappd(a.untappd, fresh);
        saved[a.untappd] = data;
        delete errors[a.untappd];
        // every new check-in since last time = +1 beer
        const member = memberByName(a.name);
        const total = data.profile?.stats?.total;
        if (member && Number.isInteger(total) && !missing) {
          const { data: beers, error } = await sb.rpc("drinks_untappd_seen", { p_user: member.user_id, p_total: total });
          if (!error && Number.isInteger(beers)) {
            untappdBeers.set(member.user_id, beers);
            kvSet(`${getMe()?.id}:t:drink_untappd`, [...untappdBeers].map(([user_id, b]) => ({ user_id, beers: b })));
          }
        }
      } catch (e) {
        errors[a.untappd] = navigator.onLine ? e.message : tr("Offline");
      }
    }));
    try { localStorage.setItem(SAVED_KEY, JSON.stringify(saved)); } catch {}
    loadingUntappd = false;
    render();
  }

  function subscribe() {
    if (channel || missing) return;
    channel = sb
      .channel("drinks")
      .on("postgres_changes", { event: "*", schema: "public", table: "drinks" }, (p) => {
        if (p.eventType === "DELETE") rows.delete(p.old.id);
        else rows.set(p.new.id, { ...rows.get(p.new.id), ...p.new });
        render();
        signPhotos();
      })
      .subscribe();
  }

  async function open() {
    window.openAppPage("drinks");
    shown = PAGE;
    render();
    await load();
    subscribe();
    loadUntappd();
  }

  function stop() {
    if (channel) sb.removeChannel(channel);
    channel = null;
    rows.clear();
    untappdBeers.clear();
    for (const url of queuedUrls.values()) URL.revokeObjectURL(url);
    queuedUrls.clear();
    photoQueue = [];
    deleteQueue = [];
    photoQueueUser = null;
  }

  // ---------- rendering ----------
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const num = (n) => (n ?? 0).toLocaleString(locale);

  function ago(iso) {
    if (!iso) return "";
    const s = (Date.parse(iso) - Date.now()) / 1000;
    const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
    for (const [unit, size] of [["year", 31536000], ["month", 2592000], ["week", 604800], ["day", 86400], ["hour", 3600], ["minute", 60]]) {
      if (Math.abs(s) >= size) return rtf.format(Math.round(s / size), unit);
    }
    return tr("just now");
  }

  function timeEl(iso) {
    const t = el("time", null, ago(iso));
    t.dateTime = iso;
    t.title = new Date(iso).toLocaleString(locale);
    return t;
  }

  const fmtRating = (n) => n.toLocaleString(locale, { minimumFractionDigits: 0, maximumFractionDigits: 2 });

  /** 5 stars filled to `n` (0–5, quarters). */
  function stars(n, withValue = true) {
    const wrap = el("span", "drink-stars");
    wrap.setAttribute("aria-label", tr("{n} out of 5", { n: fmtRating(n) }));
    for (let i = 0; i < 5; i++) {
      const s = el("i");
      s.style.setProperty("--fill", `${Math.max(0, Math.min(1, n - i)) * 100}%`);
      wrap.append(s);
    }
    if (withValue) wrap.append(el("b", null, fmtRating(n)));
    return wrap;
  }

  function caps(rating) {
    const wrap = el("span", "drink-caps");
    wrap.setAttribute("aria-label", tr("{n} out of 5", { n: rating }));
    for (let i = 0; i < 5; i++) {
      const c = el("i");
      c.style.setProperty("--fill", `${Math.max(0, Math.min(1, rating - i)) * 100}%`);
      wrap.append(c);
    }
    wrap.append(el("b", null, rating.toFixed(2).replace(/0$/, "")));
    return wrap;
  }

  // Tally: one card per person, beer / wine / other
  function tally() {
    return getMembers().map((m) => {
      const card = el("div", "drink-tally");
      card.style.setProperty("--c", colorOf.get(m.user_id) ?? "var(--accent)");
      card.append(el("p", "drink-tally-name", m.display_name));
      const counts = el("div", "drink-tally-counts");
      for (const k of KINDS) {
        let n = 0;
        for (const r of rows.values()) if (r.created_by === m.user_id && r.kind === k.key) n++;
        if (k.key === "beer") n += untappdBeers.get(m.user_id) ?? 0;
        const c = el("span", "drink-count");
        c.title = tr(k.label);
        c.append(el("span", null, k.emoji), el("b", null, num(n)));
        counts.append(c);
      }
      card.append(counts);
      const acc = ACCOUNTS.find((a) => a.name === m.display_name);
      if (acc) {
        const a = el("a", "drink-untappd-link");
        a.href = `https://untappd.com/user/${encodeURIComponent(acc.untappd)}`;
        a.target = "_blank";
        a.rel = "noopener";
        const total = saved[acc.untappd]?.profile?.stats?.total;
        a.textContent = total != null ? tr("Untappd: {n} check-ins ↗", { n: num(total) }) : "Untappd ↗";
        card.append(a);
      }
      return card;
    });
  }

  function thumb(src, emoji) {
    if (src) {
      const img = el("img", "drink-label");
      img.src = src;
      img.alt = "";
      img.loading = "lazy";
      return img;
    }
    return el("span", "drink-label drink-emoji", emoji);
  }

  function linkLabel(url) {
    try {
      const host = new URL(url).hostname.replace(/^www\./, "");
      if (/untappd\.com$|untp\.beer$/.test(host)) return "Untappd ↗";
      if (/vivino\.com$/.test(host)) return "Vivino ↗";
      return host + " ↗";
    } catch { return "🔗"; }
  }

  // A drink logged by hand
  function manualCard(r) {
    const k = kindOf(r.kind);
    const card = el("article", "drink");
    card.style.setProperty("--c", colorOf.get(r.created_by) ?? "var(--accent)");
    card.tabIndex = 0;
    const body = el("div", "drink-body");
    body.append(el("p", "drink-beer", r.name || guessFromLink(r.url ?? "").name || tr(k.label)));
    body.append(el("p", "drink-brewery", `${k.emoji} ${tr(k.label)} · ${nameOf(r.created_by)}`));
    const meta = el("div", "drink-meta");
    if (r.rating != null) meta.append(stars(Number(r.rating)));
    meta.append(timeEl(r.created_at));
    if (r.url) {
      const a = el("a", "drink-link", linkLabel(r.url));
      a.href = r.url;
      a.target = "_blank";
      a.rel = "noopener";
      a.addEventListener("click", (e) => e.stopPropagation());
      meta.append(a);
    }
    body.append(meta);
    card.append(thumb(queuedUrls.get(r.id) ?? (r.photo_path && photoUrls.get(r.photo_path)), k.emoji), body);
    if (r.id < 0 || queuedUrls.has(r.id)) meta.append(el("span", "drink-waiting", tr("⏳ Waiting to sync")));
    card.addEventListener("click", () => openEditor(r));
    card.addEventListener("keydown", (e) => { if (e.key === "Enter") openEditor(r); });
    return card;
  }

  // A check-in read from Untappd
  function untappdCard(c, member) {
    const a = el("a", "drink");
    a.style.setProperty("--c", (member && colorOf.get(member.user_id)) || "var(--accent)");
    a.href = c.url || c.beer_url || "#";
    a.target = "_blank";
    a.rel = "noopener";
    const body = el("div", "drink-body");
    body.append(el("p", "drink-beer", c.beer));
    if (c.brewery) body.append(el("p", "drink-brewery", c.brewery));
    if (c.venue) body.append(el("p", "drink-venue", "📍 " + c.venue));
    if (c.comment) body.append(el("p", "drink-comment", "“" + c.comment + "”"));
    const meta = el("div", "drink-meta");
    if (c.rating) meta.append(caps(c.rating));
    if (c.serving) meta.append(el("span", null, tr(c.serving)));
    if (c.at) meta.append(timeEl(c.at));
    meta.append(el("span", "drink-source", "Untappd"));
    body.append(meta);
    if (c.badges?.length) {
      const b = el("div", "drink-badges");
      for (const badge of c.badges) {
        const i = el("img");
        i.src = badge.img;
        i.alt = badge.name;
        i.title = badge.name;
        i.loading = "lazy";
        b.append(i);
      }
      b.append(el("span", null, c.badges.length > 1 ? tr("{n} new badges", { n: c.badges.length }) : tr("New badge")));
      body.append(b);
    }
    a.append(thumb(c.label, "🍺"), body);
    if (c.photo) {
      const p = el("img", "drink-photo");
      p.src = c.photo;
      p.alt = "";
      p.loading = "lazy";
      a.append(p);
    }
    return a;
  }

  function timeline() {
    const items = [...rows.values()].map((r) => ({ at: r.created_at, node: () => manualCard(r) }));
    for (const acc of ACCOUNTS) {
      const member = memberByName(acc.name);
      for (const c of saved[acc.untappd]?.checkins ?? []) {
        items.push({ at: c.at ?? saved[acc.untappd].fetched_at, node: () => untappdCard(c, member) });
      }
    }
    items.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
    return items;
  }

  function render() {
    if (!$("pane-drinks")) return;
    $("drinks-refresh").disabled = loadingUntappd || !fetchUntappd;
    $("drinks-refresh").classList.toggle("spinning", loadingUntappd);
    $("drink-add").disabled = missing;
    $("drinks-missing").hidden = !missing;
    $("drinks-tally").replaceChildren(...tally());

    const notes = [];
    for (const acc of ACCOUNTS) {
      if (errors[acc.untappd]) notes.push(tr("Untappd ({name}) couldn't refresh: ", { name: acc.name }) + errors[acc.untappd]);
      if (saved[acc.untappd]?.private) notes.push(tr("{name}'s Untappd profile is private, so its check-ins can't be shown.", { name: acc.name }));
    }
    if (!fetchUntappd) notes.push(tr("Untappd check-ins need the duo-photos Worker (PHOTOS_URL in config.js)."));
    $("drinks-notes").replaceChildren(...notes.map((n) => el("p", "muted small-note", n)));

    const items = timeline();
    $("drinks-empty").hidden = missing || items.length > 0;
    $("drinks-list").replaceChildren(...items.slice(0, shown).map((i) => i.node()));
    $("drinks-more").hidden = items.length <= shown;
  }

  // ---------- add / edit ----------
  function renderKindPicker() {
    $("drink-kinds").replaceChildren(...KINDS.map((k) => {
      const b = el("button", "chip" + (k.key === pickedKind ? " active" : ""), `${k.emoji} ${tr(k.label)}`);
      b.type = "button";
      b.addEventListener("click", () => { pickedKind = k.key; kindTouched = true; renderKindPicker(); });
      return b;
    }));
  }

  function showRating() {
    $("drink-rating").value = rating ?? 0;
    $("drink-rating").style.setProperty("--pct", `${((rating ?? 0) / 5) * 100}%`);
    $("drink-rating").classList.toggle("unset", rating == null);
    $("drink-rating-stars").replaceChildren(...stars(rating ?? 0, false).childNodes);
    $("drink-rating-stars").classList.toggle("unset", rating == null);
    $("drink-rating-value").textContent = rating == null ? tr("Not rated") : fmtRating(rating);
    $("drink-rating-clear").hidden = rating == null;
  }

  function showPhoto() {
    const src = newPhoto?.url ?? (dropPhoto || !editing ? null : queuedUrls.get(editing.id) ?? (editing.photo_path ? photoUrls.get(editing.photo_path) : null));
    $("drink-photo-preview").hidden = !src;
    if (src) $("drink-photo-img").src = src;
    $("drink-photo-btn").textContent = src ? tr("📷 Change photo") : tr("📷 Label photo");
  }

  function clearNewPhoto() {
    if (newPhoto) URL.revokeObjectURL(newPhoto.url);
    newPhoto = null;
  }

  function openEditor(r = null) {
    editing = r;
    pickedKind = r?.kind ?? "beer";
    kindTouched = !!r;
    clearNewPhoto();
    dropPhoto = false;
    renderKindPicker();
    $("drink-title").textContent = r ? tr("Drink") : tr("New drink 🍻");
    $("drink-name").value = r?.name ?? "";
    $("drink-url").value = r?.url ?? "";
    rating = r?.rating != null ? Number(r.rating) : null;
    showRating();
    $("drink-delete").hidden = !r;
    $("drink-by").hidden = !r;
    if (r) $("drink-by").textContent = tr("{name}, {when}", { name: nameOf(r.created_by), when: new Date(r.created_at).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" }) });
    showPhoto();
    $("drink-dialog").showModal();
  }

  // Pasting an Untappd / Vivino link fills in the kind (and the name, if empty)
  function onLink() {
    const g = guessFromLink($("drink-url").value.trim());
    if (g.kind && !kindTouched) { pickedKind = g.kind; renderKindPicker(); }
    if (g.name && !$("drink-name").value.trim()) $("drink-name").placeholder = g.name;
  }

  async function pickPhoto(file) {
    if (!file) return;
    try {
      const { blob } = await compressImage(file);
      clearNewPhoto();
      newPhoto = { blob, url: URL.createObjectURL(blob) };
      dropPhoto = false;
      showPhoto();
    } catch (e) {
      toast(e.message);
    }
  }

  async function save(e) {
    e.preventDefault();
    let url = $("drink-url").value.trim();
    if (url && !/^https?:\/\//i.test(url)) url = "https://" + url;
    const name = $("drink-name").value.trim() || guessFromLink(url).name || "";
    const hasPhoto = newPhoto || (editing && !dropPhoto && (editing.photo_path || queuedUrls.has(editing.id)));
    if (!name && !url && !hasPhoto) {
      toast(tr("Add a name, a link or a photo."));
      return $("drink-name").focus();
    }
    const btn = $("drink-save");
    btn.disabled = true;
    try {
      const row = { kind: pickedKind, name: name.slice(0, 120) || null, url: url.slice(0, 500) || null, rating };
      const old = editing?.photo_path ?? null;
      // Online: upload the photo now. Offline (or it fails to get through): it waits on the phone.
      let uploaded = null, waiting = null;
      if (newPhoto) {
        if (navigator.onLine) {
          try { uploaded = await photos.upload(getMe().id, newPhoto.blob); }
          catch (err) { if (!isNetworkError(err)) throw err; }
        }
        if (uploaded) {
          row.photo_path = uploaded;
          photoUrls.set(uploaded, newPhoto.url);
        } else waiting = newPhoto.blob;
      } else if (dropPhoto) {
        row.photo_path = null;
      }
      let id;
      if (editing) {
        id = editing.id;
        rows.set(id, { ...(rows.get(id) ?? editing), ...row });
        offline.update("drinks", { id }, row);
        if (old && (uploaded || dropPhoto)) removePhoto(old);
        if (dropPhoto || uploaded) unqueuePhoto(id);
      } else {
        const local = offline.insert("drinks", { ...row, created_by: getMe().id });
        id = local.id;
        rows.set(id, local);
      }
      if (waiting) await queuePhoto(id, waiting, old);
      else if (uploaded) newPhoto = null; // its object URL now shows the saved photo
      render();
      $("drink-dialog").close();
      if (!editing) toast(navigator.onLine ? tr("Cheers! {emoji}", { emoji: kindOf(pickedKind).emoji }) : tr("Saved on this phone. It syncs when you're back online."));
      uploadPhotos();
    } catch (err) {
      toast(tr("Couldn't save the drink: ") + err.message);
    } finally {
      btn.disabled = false;
    }
  }

  function remove() {
    if (!editing || !confirm(tr("Delete this drink?"))) return;
    const r = editing;
    offline.remove("drinks", { id: r.id });
    unqueuePhoto(r.id);
    if (r.photo_path) removePhoto(r.photo_path);
    rows.delete(r.id);
    render();
    $("drink-dialog").close();
  }

  // ---------- wiring ----------
  $("drink-add").addEventListener("click", () => openEditor());
  $("drinks-refresh").addEventListener("click", () => loadUntappd(true));
  $("drinks-more").addEventListener("click", () => { shown += PAGE; render(); });
  $("drink-form").addEventListener("submit", save);
  $("drink-delete").addEventListener("click", remove);
  $("drink-url").addEventListener("input", onLink);
  $("drink-rating").addEventListener("input", (e) => { rating = Math.round(Number(e.target.value) * 4) / 4; showRating(); });
  $("drink-rating-clear").addEventListener("click", () => { rating = null; showRating(); });
  $("drink-photo-btn").addEventListener("click", () => $("drink-file").click());
  $("drink-file").addEventListener("change", (e) => { pickPhoto(e.target.files[0]); e.target.value = ""; });
  $("drink-photo-remove").addEventListener("click", () => { clearNewPhoto(); dropPhoto = true; showPhoto(); });
  $("drink-dialog").addEventListener("close", () => { clearNewPhoto(); $("drink-name").placeholder = tr("Hazy IPA, Ridge Monte Bello, Negroni…"); });

  return { open, stop, load: () => (window.appPageOpen?.("drinks") ? load() : null) };
}
