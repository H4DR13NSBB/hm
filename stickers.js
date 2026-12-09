// =============================================================================
// Sticker (dock drawer): a map of the stickers you've put up together.
//
// - Each sticker is a pin with the date it was put up, an optional place name
//   and note, and a status (still there / damaged / covered / gone) that can be
//   changed later (the date of the change is kept).
// - "+ Sticker" places a pin by tapping or dragging it on a small map, with
//   📍 Here (GPS, which works offline too), or by typing coordinates
//   ("46.0207, 7.7491", 46°01'14"N 7°44'57"E or a Google Maps link).
//   Long-pressing the big map adds a sticker there.
// - Works offline: stickers are saved on the phone and go through the outbox
//   (offline.js). Without a connection the map tiles don't load, but typed
//   coordinates still save and the pin shows up on the map; the place name is
//   looked up (OpenStreetMap) once back online.
// =============================================================================

import { tr, locale } from "./i18n.js";
import { remapRows } from "./offline.js";
import { loadLeaflet, reverseGeocode, infoFromMapsUrl } from "./trips.js";

const $ = (id) => document.getElementById(id);
const TILES = "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";
const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';

// Keys are stored in the database (schema.sql checks them)
export const STATUSES = [
  { key: "up",      emoji: "✨", label: "Still there", color: "#2e9d5b" },
  { key: "damaged", emoji: "🩹", label: "Damaged",     color: "#e0a526" },
  { key: "covered", emoji: "🙈", label: "Covered",     color: "#8a63d2" },
  { key: "gone",    emoji: "👻", label: "Gone",        color: "#8b8580" },
];
const statusOf = (key) => STATUSES.find((s) => s.key === key) ?? STATUSES[0];

const pad = (n) => String(n).padStart(2, "0");
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const fmtDate = (ymd) => {
  if (!ymd) return "";
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(locale, { day: "numeric", month: "short", year: "numeric" });
};
const fmtCoords = (lat, lng) => `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
const valid = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

/** Coordinates from typed text: decimal, degrees/minutes/seconds or a Google Maps link. Returns { lat, lng } or null. */
export function parseCoords(text) {
  const s = (text ?? "").trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) {
    const info = infoFromMapsUrl(s);
    return info.lat != null && valid(info.lat, info.lng) ? { lat: info.lat, lng: info.lng } : null;
  }
  // 46.0207, 7.7491 · 46.0207 7.7491 · 46,0207; 7,7491 (decimal commas)
  let m = s.match(/^(-?\d{1,3}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)$/)
    || s.match(/^(-?\d{1,3}(?:,\d+)?)\s*[;\s]\s*(-?\d{1,3}(?:,\d+)?)$/);
  if (m) {
    const lat = +m[1].replace(",", "."), lng = +m[2].replace(",", ".");
    return valid(lat, lng) ? { lat, lng } : null;
  }
  // 46°01'14.5"N 7°44'57.2"E (also N 46° 1.24' E 7° 44.95')
  // (the N/S/E/W letters go either all before or all after the numbers)
  const dms = String.raw`(\d{1,3}(?:[.,]\d+)?)\s*°\s*(?:(\d{1,2}(?:[.,]\d+)?)\s*['′’]\s*)?(?:(\d{1,2}(?:[.,]\d+)?)\s*(?:["″”]|''))?`;
  const up = s.toUpperCase();
  const lead = /^[NSEW]/.test(up);
  const parts = [...up.matchAll(new RegExp(lead ? String.raw`()([NSEW])\s*${dms}` : String.raw`()()${dms}\s*([NSEW])`, "g"))]
    .map((p) => (lead ? [p[0], p[2], p[3], p[4], p[5], undefined] : [p[0], undefined, p[3], p[4], p[5], p[6]]));
  if (parts.length === 2) {
    const out = {};
    for (const p of parts) {
      const hemi = p[1] || p[5];
      if (!hemi) return null;
      const n = (v) => (v ? +v.replace(",", ".") : 0);
      let v = n(p[2]) + n(p[3]) / 60 + n(p[4]) / 3600;
      if (hemi === "S" || hemi === "W") v = -v;
      out[hemi === "N" || hemi === "S" ? "lat" : "lng"] = v;
    }
    return out.lat != null && out.lng != null && valid(out.lat, out.lng) ? out : null;
  }
  return null;
}

/**
 * @param deps.sb         Supabase (or demo) client
 * @param deps.getMe      () => { id } of the signed-in user
 * @param deps.getMembers () => [{ user_id, display_name }]
 * @param deps.colorOf    Map user id -> CSS colour
 * @param deps.toast      (message) => void
 * @param deps.offline    outbox + saved copy, so stickers work offline (offline.js)
 */
export function createStickers({ sb, getMe, getMembers, colorOf, toast, offline }) {
  const rows = new Map();     // id -> stickers row
  let missing = false;        // schema.sql not rerun yet
  let channel = null;
  let view = "map";           // "map" | "list"
  let filter = "all";         // "all" or a status key
  let map = null, layer = null, fitted = false;
  let focusId = null;         // pan to this sticker on the next map render
  const geocoded = new Set(); // ids whose place we already tried to look up

  // editor
  let editing = null;         // row being edited, or null for a new one
  let draft = null;           // { lat, lng } or null (no pin yet)
  let pickedStatus = "up";
  let placeTouched = false;   // place typed by hand: don't overwrite it
  let pickMap = null, pickMarker = null;
  let geoToken = 0;

  const nameOf = (id) => getMembers().find((m) => m.user_id === id)?.display_name ?? "";
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const button = (cls, text, onClick) => {
    const b = el("button", cls, text);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  };

  // ---------- data ----------
  async function load() {
    if (!getMe()?.id) return;
    const res = await offline.select("stickers");
    if (res.error) {
      missing = /sticker|does not exist|schema cache/i.test(res.error.message);
      if (!missing) toast(tr("Couldn't load the stickers: ") + res.error.message);
      return render();
    }
    missing = false;
    rows.clear();
    for (const r of res.data) rows.set(r.id, r);
    render();
    fillPlaces();
  }

  // A sticker added offline reached the server: switch to its real id
  offline.on("inserted", (temp, row) => {
    if (!rows.has(temp)) return;
    remapRows(rows, temp, row);
    if (editing?.id === temp) editing = rows.get(row.id);
    if (focusId === temp) focusId = row.id;
    render();
    fillPlaces();
  });

  // Stickers added with typed coordinates (offline) have no place name: look it up
  // now that we're online. Only for your own, so both phones don't do it.
  async function fillPlaces() {
    if (!navigator.onLine) return;
    const todo = [...rows.values()].filter((r) => r.id > 0 && !r.place && r.created_by === getMe()?.id && !geocoded.has(r.id)).slice(0, 5);
    for (const r of todo) {
      geocoded.add(r.id);
      const place = await reverseGeocode(r.lat, r.lng);
      const cur = rows.get(r.id);
      if (!place || !cur || cur.place) continue;
      rows.set(r.id, { ...cur, place: place.slice(0, 120) });
      offline.update("stickers", { id: r.id }, { place: place.slice(0, 120) });
      render();
    }
  }
  window.addEventListener("online", fillPlaces);

  function subscribe() {
    if (channel || missing) return;
    channel = sb
      .channel("stickers")
      .on("postgres_changes", { event: "*", schema: "public", table: "stickers" }, (p) => {
        if (p.eventType === "DELETE") rows.delete(p.old.id);
        else rows.set(p.new.id, { ...rows.get(p.new.id), ...p.new });
        render();
      })
      .subscribe();
  }

  async function open() {
    window.openAppPage("stickers");
    render();
    await load();
    subscribe();
  }

  function stop() {
    if (channel) sb.removeChannel(channel);
    channel = null;
    rows.clear();
    geocoded.clear();
    fitted = false;
  }

  // ---------- rendering ----------
  const sorted = () => [...rows.values()].sort((a, b) => (b.placed_on ?? "").localeCompare(a.placed_on ?? "") || (b.created_at ?? "").localeCompare(a.created_at ?? ""));
  const shownRows = () => sorted().filter((r) => filter === "all" || r.status === filter);
  const titleOf = (r) => r.place || fmtCoords(r.lat, r.lng);

  function renderFilters() {
    const count = (k) => [...rows.values()].filter((r) => r.status === k).length;
    const chip = (key, text) => {
      const b = button("chip" + (filter === key ? " active" : ""), text, () => { filter = key; render(); });
      return b;
    };
    $("sticker-filters").replaceChildren(
      chip("all", tr("All ({n})", { n: rows.size })),
      ...STATUSES.map((s) => chip(s.key, `${s.emoji} ${tr(s.label)} ${count(s.key)}`)),
    );
  }

  function statusLine(r) {
    const s = statusOf(r.status);
    return r.status_on ? tr("{status} since {date}", { status: tr(s.label), date: fmtDate(r.status_on) }) : tr(s.label);
  }

  function card(r) {
    const s = statusOf(r.status);
    const c = el("article", "sticker-card" + (r.status === "gone" ? " gone" : ""));
    c.style.setProperty("--s", s.color);
    c.tabIndex = 0;
    const badge = el("span", "sticker-badge", s.emoji);
    const body = el("div", "sticker-card-body");
    body.append(el("p", "sticker-card-title", titleOf(r)));
    if (r.note) body.append(el("p", "sticker-card-note", r.note));
    const meta = el("div", "sticker-card-meta");
    meta.append(el("span", null, tr("Put up {date}", { date: fmtDate(r.placed_on) })));
    meta.append(el("span", "sticker-status", statusLine(r)));
    if (r.id < 0) meta.append(el("span", "sticker-waiting", tr("⏳ Waiting to sync")));
    body.append(meta);
    const show = button("ghost small sticker-show", "🗺", (e) => {
      e.stopPropagation();
      focusId = r.id;
      setView("map");
    });
    show.setAttribute("aria-label", tr("Show on the map"));
    c.append(badge, body, show);
    c.addEventListener("click", () => openEditor(r));
    c.addEventListener("keydown", (e) => { if (e.key === "Enter") openEditor(r); });
    return c;
  }

  function render() {
    if (!$("pane-stickers")) return;
    $("sticker-add").disabled = missing;
    $("stickers-missing").hidden = !missing;
    for (const b of $("sticker-views").querySelectorAll("button")) b.setAttribute("aria-selected", String(b.dataset.view === view));
    renderFilters();
    $("stickers-map-wrap").hidden = view !== "map";
    $("stickers-list-wrap").hidden = view !== "list";
    if (view === "list") {
      const list = shownRows();
      $("stickers-empty").hidden = missing || list.length > 0;
      $("stickers-empty").textContent = rows.size ? tr("No stickers with that status.") : tr("No stickers yet. Tap + Sticker to add one.");
      $("stickers-list").replaceChildren(...list.map(card));
    } else if (window.appPageOpen?.("stickers")) {
      renderMap();
    }
  }

  function pinIcon(r) {
    const s = statusOf(r.status);
    return window.L.divIcon({
      className: "sticker-pin" + (r.status === "gone" ? " gone" : "") + (r.id < 0 ? " waiting" : ""),
      html: `<span style="--s:${s.color}">${s.emoji}</span>`,
      iconSize: [34, 34],
      iconAnchor: [17, 17],
      popupAnchor: [0, -16],
    });
  }

  function popup(r) {
    const p = el("div", "pin-popup sticker-popup");
    p.append(el("strong", null, titleOf(r)));
    if (r.note) p.append(el("div", null, r.note));
    p.append(el("div", "muted", tr("Put up {date}", { date: fmtDate(r.placed_on) })));
    const st = el("div", "sticker-status", `${statusOf(r.status).emoji} ${statusLine(r)}`);
    st.style.setProperty("--s", statusOf(r.status).color);
    p.append(st);
    if (r.id < 0) p.append(el("div", "sticker-waiting", tr("⏳ Waiting to sync")));
    const actions = el("div", "sticker-popup-actions");
    actions.append(button("ghost small", tr("Edit"), () => { map.closePopup(); openEditor(r); }));
    // checked on it today and it's still there
    if (r.status !== "up" || r.status_on !== today()) {
      actions.append(button("ghost small", tr("✨ Still there today"), () => {
        map.closePopup();
        setStatus(r, "up");
      }));
    }
    p.append(actions);
    return p;
  }

  function setStatus(r, status) {
    const patch = { status, status_on: today() };
    rows.set(r.id, { ...r, ...patch });
    offline.update("stickers", { id: r.id }, patch);
    render();
  }

  async function renderMap() {
    const note = !rows.size && !missing ? tr("No stickers yet. Tap + Sticker, or long-press the map where you put one.") : "";
    $("stickers-map-note").textContent = note;
    $("stickers-map-note").hidden = !note;
    try { await loadLeaflet(); } catch (err) {
      $("stickers-map-note").textContent = tr("The map couldn't load (offline?). The list still works.");
      $("stickers-map-note").hidden = false;
      return;
    }
    if (view !== "map" || !window.appPageOpen?.("stickers")) return;
    const L = window.L;
    if (!map) {
      map = L.map("stickers-map", { zoomControl: true, attributionControl: true });
      L.tileLayer(TILES, { maxZoom: 19, attribution: ATTRIBUTION }).addTo(map);
      layer = L.layerGroup().addTo(map);
      // long-press (or right-click) on the map: a new sticker there
      map.on("contextmenu", (e) => openEditor(null, { lat: e.latlng.lat, lng: e.latlng.lng }));
      map.setView([30, 0], 2);
    }
    map.invalidateSize();
    layer.clearLayers();
    const list = shownRows();
    const markers = new Map();
    // gone ones first, so the ones still up are drawn on top
    for (const r of [...list].sort((a, b) => (a.status === "gone" ? 0 : 1) - (b.status === "gone" ? 0 : 1))) {
      if (!valid(r.lat, r.lng)) continue;
      const m = L.marker([r.lat, r.lng], { icon: pinIcon(r), title: titleOf(r) }).bindPopup(() => popup(r), { minWidth: 180 }).addTo(layer);
      markers.set(r.id, m);
    }
    if (focusId != null && markers.has(focusId)) {
      const r = rows.get(focusId);
      map.setView([r.lat, r.lng], Math.max(map.getZoom(), 16));
      markers.get(focusId).openPopup();
      focusId = null;
      fitted = true;
    } else if (!fitted && rows.size) {
      fitted = true;
      const all = [...rows.values()].filter((r) => valid(r.lat, r.lng));
      if (all.length) map.fitBounds(L.latLngBounds(all.map((r) => [r.lat, r.lng])), { padding: [40, 40], maxZoom: 16 });
    }
  }

  function setView(v) {
    view = v;
    render();
  }

  // ---------- add / edit ----------
  function renderStatusPicker() {
    $("sticker-statuses").replaceChildren(...STATUSES.map((s) => {
      const b = button("chip" + (s.key === pickedStatus ? " active" : ""), `${s.emoji} ${tr(s.label)}`, () => {
        pickedStatus = s.key;
        renderStatusPicker();
      });
      return b;
    }));
    // the status date: kept if unchanged, today if changed
    const since = editing && pickedStatus === editing.status ? editing.status_on : editing ? today() : null;
    $("sticker-since").hidden = !since;
    if (since) $("sticker-since").textContent = tr("Since {date}", { date: fmtDate(since) });
  }

  function setDraft(pos, { from } = {}) {
    draft = pos;
    if (from !== "input" && from !== "setup") {
      $("sticker-coords").value = pos ? fmtCoords(pos.lat, pos.lng) : "";
      $("sticker-coords").classList.remove("invalid");
    }
    if (pickMap && pos) {
      if (pickMarker) pickMarker.setLatLng([pos.lat, pos.lng]);
      else {
        pickMarker = window.L.marker([pos.lat, pos.lng], { draggable: true, autoPan: true }).addTo(pickMap);
        pickMarker.on("dragend", () => { const p = pickMarker.getLatLng(); setDraft({ lat: p.lat, lng: p.lng }, { from: "map" }); });
      }
      if (from !== "map" && from !== "setup") pickMap.setView([pos.lat, pos.lng], Math.max(pickMap.getZoom(), 17));
    } else if (pickMarker && !pos) {
      pickMarker.remove();
      pickMarker = null;
    }
    $("sticker-pin-hint").textContent = pos ? tr("Drag the pin or tap the map to move it.") : tr("Tap the map, use 📍 Here, or type coordinates.");
    lookUpPlace();
  }

  // Online: suggest the street address for the pin (unless a place was typed)
  let placeTimer = 0;
  function lookUpPlace() {
    clearTimeout(placeTimer);
    if (!draft || placeTouched || !navigator.onLine) return;
    const token = ++geoToken;
    const { lat, lng } = draft;
    placeTimer = setTimeout(async () => {
      const place = await reverseGeocode(lat, lng);
      if (token === geoToken && !placeTouched && place && $("sticker-dialog").open) $("sticker-place").value = place.slice(0, 120);
    }, 700);
  }

  async function setupPickMap() {
    try { await loadLeaflet(); } catch {
      $("sticker-pick-map").hidden = true;
      return;
    }
    if (!$("sticker-dialog").open) return;
    const L = window.L;
    $("sticker-pick-map").hidden = false;
    if (!pickMap) {
      pickMap = L.map("sticker-pick-map", { zoomControl: true, attributionControl: false });
      L.tileLayer(TILES, { maxZoom: 19 }).addTo(pickMap);
      pickMap.on("click", (e) => setDraft({ lat: e.latlng.lat, lng: e.latlng.lng }, { from: "map" }));
    }
    pickMap.invalidateSize();
    if (pickMarker) { pickMarker.remove(); pickMarker = null; }
    if (draft) {
      pickMap.setView([draft.lat, draft.lng], 17);
      setDraft(draft, { from: "setup" });
    } else if (map) {
      pickMap.setView(map.getCenter(), Math.max(map.getZoom(), 3));
    } else {
      pickMap.setView([30, 0], 2);
    }
  }

  function locate({ quiet = false } = {}) {
    if (!navigator.geolocation) { if (!quiet) toast(tr("This phone can't share its location.")); return; }
    const btn = $("sticker-here");
    btn.disabled = true;
    navigator.geolocation.getCurrentPosition(
      (p) => {
        btn.disabled = false;
        // a pin placed by hand in the meantime wins over the automatic one
        if (quiet && draft) return;
        setDraft({ lat: p.coords.latitude, lng: p.coords.longitude });
      },
      (err) => {
        btn.disabled = false;
        if (!quiet) toast(err.code === 1 ? tr("Location access is off for this app.") : tr("Couldn't find where you are."));
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 },
    );
  }

  function openEditor(r = null, at = null) {
    editing = r;
    pickedStatus = r?.status ?? "up";
    placeTouched = !!r?.place;
    geoToken++;
    $("sticker-title").textContent = r ? tr("Sticker") : tr("New sticker");
    $("sticker-place").value = r?.place ?? "";
    $("sticker-note").value = r?.note ?? "";
    $("sticker-date").value = r?.placed_on ?? today();
    $("sticker-date").max = today();
    $("sticker-delete").hidden = !r;
    $("sticker-by").hidden = !r;
    if (r) $("sticker-by").textContent = tr("Added by {name}", { name: nameOf(r.created_by) });
    renderStatusPicker();
    $("sticker-dialog").showModal();
    setDraft(r ? { lat: r.lat, lng: r.lng } : at);
    setupPickMap();
    // a new sticker is usually added standing next to it
    if (!r && !at) locate({ quiet: true });
  }

  function onCoordsInput() {
    const text = $("sticker-coords").value;
    const pos = parseCoords(text);
    $("sticker-coords").classList.toggle("invalid", !!text.trim() && !pos);
    if (pos) setDraft(pos, { from: "input" });
  }

  function save(e) {
    e.preventDefault();
    const pos = draft ?? parseCoords($("sticker-coords").value);
    if (!pos) {
      toast(tr("Place the pin first: tap the map, use 📍 Here, or type coordinates."));
      return $("sticker-coords").focus();
    }
    const placed = $("sticker-date").value || today();
    const row = {
      lat: Math.round(pos.lat * 1e6) / 1e6,
      lng: Math.round(pos.lng * 1e6) / 1e6,
      placed_on: placed,
      place: $("sticker-place").value.trim().slice(0, 120) || null,
      note: $("sticker-note").value.trim().slice(0, 500) || null,
      status: pickedStatus,
    };
    let id;
    if (editing) {
      id = editing.id;
      if (pickedStatus !== editing.status) row.status_on = today();
      rows.set(id, { ...(rows.get(id) ?? editing), ...row });
      offline.update("stickers", { id }, row);
    } else {
      if (pickedStatus !== "up") row.status_on = today();
      const local = offline.insert("stickers", { ...row, created_by: getMe().id }, { status_on: null });
      id = local.id;
      rows.set(id, local);
      toast(navigator.onLine ? tr("Sticker added ✨") : tr("Saved on this phone. It syncs when you're back online."));
    }
    // the place name gets looked up later if it couldn't be now
    if (!row.place) geocoded.delete(id);
    focusId = id;
    $("sticker-dialog").close();
    if (view !== "map") view = "map";
    render();
  }

  function remove() {
    if (!editing || !confirm(tr("Delete this sticker from the map?"))) return;
    offline.remove("stickers", { id: editing.id });
    rows.delete(editing.id);
    $("sticker-dialog").close();
    render();
  }

  // ---------- wiring ----------
  $("sticker-add").addEventListener("click", () => openEditor());
  $("sticker-views").addEventListener("click", (e) => {
    const v = e.target.closest("button")?.dataset.view;
    if (v) setView(v);
  });
  $("sticker-form").addEventListener("submit", save);
  $("sticker-delete").addEventListener("click", remove);
  $("sticker-here").addEventListener("click", () => locate());
  $("sticker-coords").addEventListener("input", onCoordsInput);
  $("sticker-place").addEventListener("input", () => { placeTouched = !!$("sticker-place").value.trim(); });
  $("sticker-dialog").addEventListener("close", () => { geoToken++; clearTimeout(placeTimer); editing = null; });

  return { open, stop, load: () => (window.appPageOpen?.("stickers") ? load() : null) };
}
