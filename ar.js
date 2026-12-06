// =============================================================================
// AR photos: save something "on" a photo (a note, plus a photo, drawing, GIF,
// voice note, video or link). Scanning that photo with the camera brings it up:
// either right on top of the photo (AR, the default) or full screen
// (switch in Settings, per phone).
//
// Recognising a photo uses MindAR (loaded from the CDN only when needed). Each
// AR photo's "fingerprint" (MindAR's compiled target data) is worked out once,
// on the phone that makes it, and kept in the database row (ar_photos.mind).
// Phones cache fingerprints in IndexedDB, and a scan merges them all into one
// target list, so any of your AR photos is recognised.
// =============================================================================

import { tr, locale } from "./i18n.js";
import { pickFile, stopAll } from "./media.js";

const MINDAR = "https://cdn.jsdelivr.net/npm/mind-ar@1.2.5/dist/";
const TARGET_SIDE = 640;     // px, longest side of the image the fingerprint is made from
const MIN_FEATURES = 40;     // fewer than this and the photo will be hard to recognise
const OVERLAY_W = 1000;      // MindAR's CSS anchors: 1000px = the photo's width
const DRAW_SIDE = 1200;      // px, longest side of a drawing made on the photo
const OVERLAY_KEY = "duo-ar-overlay";
const COLS = "id, author_id, image_path, aspect, note, kind, body, media_path, media_aspect, duration, hidden, found_at, created_at";
const KIND_EMOJI = { photo: "📷", drawing: "🖍️", gif: "🎞️", sticker: "✨", audio: "🎙️", video: "🎥", link: "🔗", note: "💌" };

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const isDrawingPath = (p) => /\.png$/.test(p ?? "");
const kindOf = (r) => (!r.kind ? "note" : r.kind === "photo" && isDrawingPath(r.media_path) ? "drawing" : r.kind);
const overlayOn = () => { try { return localStorage.getItem(OVERLAY_KEY) !== "0"; } catch { return true; } };

function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromBase64(str) {
  const s = atob(str);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
function niceUrl(raw) {
  const s = (raw || "").trim();
  if (!s) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`);
    return /^https?:$/.test(u.protocol) && u.hostname.includes(".") ? u.href : null;
  } catch { return null; }
}
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; } };

// ---------- fingerprint cache (IndexedDB, per phone) ----------
let dbp = null;
function db() {
  dbp ??= new Promise((ok, fail) => {
    const req = indexedDB.open("duo-ar", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("minds");
    req.onsuccess = () => ok(req.result);
    req.onerror = () => fail(req.error);
  });
  return dbp;
}
async function cacheOp(mode, fn) {
  try {
    const d = await db();
    return await new Promise((ok, fail) => {
      const tx = d.transaction("minds", mode);
      const req = fn(tx.objectStore("minds"));
      tx.oncomplete = () => ok(req?.result);
      tx.onerror = () => fail(tx.error);
    });
  } catch { return undefined; }
}
const cacheGet = (id) => cacheOp("readonly", (s) => s.get(id));
const cachePut = (id, mind) => cacheOp("readwrite", (s) => s.put(mind, id));
const cacheDel = (id) => cacheOp("readwrite", (s) => s.delete(id));

// ---------- MindAR, loaded on first use ----------
let mindarMods = null;
function loadMindAR() {
  mindarMods ??= Promise.all([
    import(MINDAR + "mindar-image.prod.js"),
    import(MINDAR + "mindar-image-three.prod.js"),
    import("three/addons/renderers/CSS3DRenderer.js"),
  ]).then(([image, three, css]) => ({ Compiler: image.Compiler, MindARThree: three.MindARThree, CSS3DObject: css.CSS3DObject }))
    .catch((err) => { mindarMods = null; throw err; });
  return mindarMods;
}

export function createAR({ sb, getMe, getMembers, toast, photos, compressImage, pick, friendly }) {
  let rows = [];            // AR photos, newest first (without the fingerprints)
  let loaded = false;
  let missing = false;      // the AR photos part of schema.sql hasn't been run yet
  let draft = null;         // the one being made: { target, item, link }
  let viewing = null;       // the row open in the viewer
  let session = null;       // the running scan: { mindar, urls, shown }
  let starting = false;

  const meId = () => getMe()?.id;
  const nameOf = (id) => getMembers().find((m) => m.user_id === id)?.display_name ?? "?";
  // made hidden by the other one and not found by scanning yet: kept out of my list
  const secret = (r) => r.hidden && !r.found_at && r.author_id !== meId();

  // ---------- data ----------
  async function load() {
    const { data, error } = await sb.from("ar_photos").select(COLS).order("created_at", { ascending: false });
    if (error) {
      missing = /ar_photos|relation|schema cache/i.test(error.message || "");
      if (!missing) throw error;
      rows = [];
    } else {
      missing = false;
      rows = data ?? [];
    }
    loaded = true;
    return rows;
  }

  async function mindsFor(list) {
    const out = new Map();
    const need = [];
    for (const r of list) {
      const m = await cacheGet(r.id);
      if (m) out.set(r.id, m);
      else need.push(r.id);
    }
    if (need.length) {
      const { data, error } = await sb.from("ar_photos").select("id, mind").in("id", need);
      if (error) throw error;
      for (const r of data ?? []) {
        if (!r.mind) continue;
        out.set(r.id, r.mind);
        cachePut(r.id, r.mind);
      }
    }
    return out;
  }

  const signed = async (paths) => {
    const p = paths.filter(Boolean);
    return p.length ? photos.urls(p) : new Map();
  };

  // ---------- the list ----------
  async function openList() {
    window.openAppPage("ar");
    $("ar-grid").replaceChildren();
    $("ar-empty").hidden = true;
    $("ar-missing").hidden = true;
    $("ar-loading").hidden = false;
    try {
      await load();
    } catch (err) {
      toast(tr("Couldn't load AR photos: ") + friendly(err));
    }
    $("ar-loading").hidden = true;
    renderList();
  }

  async function renderList() {
    const shown = rows.filter((r) => !secret(r));
    const secrets = rows.length - shown.length;
    $("ar-missing").hidden = !missing;
    $("ar-empty").hidden = missing || rows.length > 0;
    $("ar-secret").hidden = missing || !secrets;
    $("ar-secret").textContent = secrets === 1
      ? tr("🔍 1 hidden AR photo is waiting to be found. Scan your photos!")
      : tr("🔍 {n} hidden AR photos are waiting to be found. Scan your photos!", { n: secrets });
    $("ar-scan").disabled = missing || !rows.length;
    $("ar-new").disabled = missing;
    const urls = await signed(shown.map((r) => r.image_path)).catch(() => new Map());
    $("ar-grid").replaceChildren(...shown.map((r) => {
      const b = el("button", "ar-tile");
      b.type = "button";
      b.style.setProperty("--ar", r.aspect || 1);
      const img = el("img");
      img.alt = "";
      img.loading = "lazy";
      img.src = urls.get(r.image_path) ?? "";
      b.append(img, el("span", "ar-tile-kind", KIND_EMOJI[kindOf(r)]));
      if (r.hidden && !r.found_at) {
        const h = el("span", "ar-tile-hidden", "🙈");
        h.title = tr("Hidden until they find it");
        b.append(h);
      }
      b.addEventListener("click", () => openView(r));
      return b;
    }));
  }

  $("ar-new").addEventListener("click", openNew);
  $("ar-scan").addEventListener("click", () => scan());

  // ---------- making one ----------
  function openNew() {
    draft = { target: null, item: null, link: "" };
    $("arn-note").value = "";
    $("arn-link").value = "";
    $("arn-hidden").checked = false;
    $("arn-link-field").hidden = true;
    $("arn-progress").hidden = true;
    renderDraft();
    $("ar-make").showModal();
  }

  function renderDraft() {
    const t = draft.target;
    const box = $("arn-photo");
    box.replaceChildren();
    box.classList.toggle("has-photo", !!t);
    if (t) {
      const img = el("img");
      img.alt = "";
      img.src = t.url;
      box.append(img);
    }
    $("arn-pick").textContent = t ? tr("Change the photo") : tr("📷 Choose the photo");

    const prev = $("arn-preview");
    prev.replaceChildren();
    const it = draft.item;
    if (it) {
      if (it.kind === "photo" || it.kind === "gif" || it.kind === "sticker") {
        const wrap = el("div", "arn-stack");
        if (it.onPhoto && t) {
          const bg = el("img");
          bg.alt = "";
          bg.src = t.url;
          wrap.append(bg);
        }
        const img = el("img", it.onPhoto ? "on-photo" : "");
        img.alt = "";
        img.src = it.url ?? it.body;
        wrap.append(img);
        prev.append(wrap);
      } else if (it.kind === "video") {
        const v = el("video");
        v.src = it.url;
        v.controls = true;
        v.playsInline = true;
        prev.append(v);
      } else if (it.kind === "audio") {
        const a = el("audio");
        a.src = it.url;
        a.controls = true;
        prev.append(a);
      }
    }
    prev.hidden = !it;
    $("arn-remove").hidden = !it;
    for (const b of $("arn-kinds").querySelectorAll("[data-ak]")) {
      b.setAttribute("aria-pressed", String(b.dataset.ak === "link" ? !$("arn-link-field").hidden : false));
    }
    updateSave();
  }

  function updateSave() {
    const hasSomething = !!draft?.item || !!$("arn-note").value.trim() || !!niceUrl($("arn-link").value);
    $("arn-save").disabled = !draft?.target || !hasSomething;
  }
  $("arn-note").addEventListener("input", updateSave);
  $("arn-link").addEventListener("input", updateSave);

  $("arn-pick").addEventListener("click", async () => {
    try {
      const file = await pickFile("image/*");
      if (!file) return;
      if (file.type && !file.type.startsWith("image/")) throw new Error(tr("Please pick an image."));
      const photo = await compressImage(file);
      if (draft.target) URL.revokeObjectURL(draft.target.url);
      draft.target = { ...photo, url: URL.createObjectURL(photo.blob) };
      // a drawing made on the old photo wouldn't line up any more
      if (draft.item?.onPhoto) clearItem();
      renderDraft();
    } catch (err) {
      toast(friendly(err));
    }
  });

  function clearItem() {
    if (draft.item?.url) URL.revokeObjectURL(draft.item.url);
    draft.item = null;
  }
  $("arn-remove").addEventListener("click", () => { clearItem(); renderDraft(); });

  $("arn-kinds").addEventListener("click", async (e) => {
    const k = e.target.closest("[data-ak]")?.dataset.ak;
    if (!k) return;
    if (k === "link") {
      $("arn-link-field").hidden = !$("arn-link-field").hidden;
      if (!$("arn-link-field").hidden) $("arn-link").focus();
      renderDraft();
      return;
    }
    if (k === "draw" && !draft.target) return toast(tr("Choose the photo first, then draw on it."));
    try {
      const got = k === "photo" ? await pick.photo()
        : k === "draw" ? await pick.drawingOn(draft.target)
        : k === "gif" ? await pick.gif()
        : await pick.record(k);
      if (!got) return;
      clearItem();
      draft.item = { ...got, url: got.blob ? URL.createObjectURL(got.blob) : null, onPhoto: k === "draw" };
      renderDraft();
    } catch (err) {
      toast(friendly(err));
    }
  });

  function progress(text) {
    $("arn-progress").hidden = false;
    $("arn-progress").textContent = text;
  }

  /** MindAR's fingerprint of the photo, as base64. Warns (and may stop) if there's too little detail. */
  async function fingerprint(target) {
    const { Compiler } = await loadMindAR();
    const bmp = await createImageBitmap(target.blob);
    const scale = Math.min(1, TARGET_SIDE / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close?.();
    const compiler = new Compiler();
    await compiler.compileImageTargets([c], (p) => progress(tr("Learning the photo… {n}%", { n: Math.round(p) })));
    const features = (compiler.data[0]?.matchingData ?? [])
      .reduce((n, s) => n + (s.maximaPoints?.length ?? 0) + (s.minimaPoints?.length ?? 0), 0);
    if (features < MIN_FEATURES &&
        !confirm(tr("This photo doesn't have much detail, so it may be hard to recognise. Use it anyway?"))) {
      return null;
    }
    return toBase64(new Uint8Array(await compiler.exportData()));
  }

  $("arn-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if ($("arn-save").disabled || !draft?.target) return;
    const link = niceUrl($("arn-link").value);
    if (!$("arn-link-field").hidden && $("arn-link").value.trim() && !link) return toast(tr("That link doesn't look right."));
    const it = draft.item;
    if (it && link) return toast(tr("One thing per photo: remove it, or clear the link."));
    $("arn-save").disabled = true;
    const uploaded = [];
    try {
      const mind = await fingerprint(draft.target);
      if (!mind) return;
      progress(tr("Saving…"));
      const imagePath = await photos.upload(meId(), draft.target.blob);
      uploaded.push(imagePath);
      let mediaPath = null;
      if (it?.blob) {
        mediaPath = await photos.upload(meId(), it.blob, it.ext, it.type);
        uploaded.push(mediaPath);
      }
      const row = {
        image_path: imagePath,
        aspect: Math.round(draft.target.aspect * 1000) / 1000,
        mind,
        note: $("arn-note").value.trim() || null,
        kind: it ? it.kind : link ? "link" : null,
        body: it?.body ?? link ?? null,
        media_path: mediaPath,
        media_aspect: it?.aspect ?? null,
        duration: it?.duration ?? null,
        hidden: $("arn-hidden").checked,
      };
      const { data, error } = await sb.from("ar_photos").insert(row).select(COLS).single();
      if (error) throw error;
      cachePut(data.id, mind);
      rows.unshift(data);
      $("ar-make").close();
      toast(data.hidden ? tr("AR photo saved 🙈 Hidden until they scan it.") : tr("AR photo saved ✨ Scan it to try it."));
      if (window.appPageOpen("ar")) renderList();
    } catch (err) {
      for (const p of uploaded) photos.remove(p).catch(() => {});
      toast(tr("Couldn't save the AR photo: ") + friendly(err));
    } finally {
      $("arn-progress").hidden = true;
      updateSave();
    }
  });

  $("ar-make").addEventListener("close", () => {
    stopAll();
    if (draft?.target) URL.revokeObjectURL(draft.target.url);
    if (draft?.item?.url) URL.revokeObjectURL(draft.item.url);
    draft = null;
  });

  // ---------- looking at one (full screen) ----------
  async function openView(r) {
    viewing = r;
    const k = kindOf(r);
    const body = $("arv-content");
    const wrap = el("div", "gv-content");
    const urls = await signed([r.image_path, r.media_path]).catch(() => new Map());
    const photoUrl = urls.get(r.image_path);
    const mediaUrl = urls.get(r.media_path);

    if (k === "drawing") {
      // the drawing was made on the photo: show it there
      const stack = el("div", "arv-stack");
      stack.style.setProperty("--ar", r.aspect || 1);
      const bg = el("img");
      bg.alt = "";
      bg.src = photoUrl ?? "";
      const top = el("img", "on-photo");
      top.alt = "";
      top.src = mediaUrl ?? "";
      stack.append(bg, top);
      wrap.append(stack);
    } else {
      const thumb = el("img", "arv-thumb");
      thumb.alt = "";
      thumb.src = photoUrl ?? "";
      wrap.append(thumb);
      if (k === "photo" || k === "gif" || k === "sticker") {
        const img = el("img", `gv-img ${k}`);
        img.alt = "";
        img.src = k === "photo" ? mediaUrl ?? "" : r.body;
        wrap.append(img);
      } else if (k === "video") {
        const v = el("video");
        v.controls = true;
        v.playsInline = true;
        v.src = mediaUrl ? mediaUrl + "#t=0.1" : "";
        wrap.append(v);
      } else if (k === "audio") {
        const w = el("div", "gv-audio-wrap");
        const a = el("audio");
        a.controls = true;
        a.src = mediaUrl ?? "";
        w.append(el("span", "gv-audio-icon", "🎙️"), a);
        wrap.append(w);
      } else if (k === "link") {
        const a = el("a", "arv-link");
        a.href = r.body;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.append(el("span", "", "🔗"), el("b", "", hostOf(r.body)), el("small", "", tr("Open the link ↗")));
        wrap.append(a);
      }
    }
    if (r.note) wrap.append(el("p", "gv-note", r.note));
    body.replaceChildren(wrap);

    const when = new Date(r.created_at).toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" });
    let meta = `${nameOf(r.author_id)} · ${when}`;
    if (r.hidden && r.author_id === meId()) meta += " · " + (r.found_at ? tr("found 👀") : tr("hidden 🙈 not found yet"));
    $("arv-meta").textContent = meta;
    $("arv-delete").hidden = r.author_id !== meId();
    if (!$("ar-view").open) $("ar-view").showModal();
  }

  $("arv-close").addEventListener("click", () => $("ar-view").close());
  $("ar-view").addEventListener("close", () => {
    stopAll();
    for (const m of $("arv-content").querySelectorAll("video, audio")) m.pause();
    $("arv-content").replaceChildren();
    viewing = null;
  });
  $("arv-delete").addEventListener("click", async () => {
    const r = viewing;
    if (!r || !confirm(tr("Delete this AR photo? Scanning the photo won't bring anything up any more."))) return;
    const { error } = await sb.from("ar_photos").delete().eq("id", r.id);
    if (error) return toast(tr("Couldn't delete it: ") + friendly(error));
    for (const p of [r.image_path, r.media_path]) if (p) photos.remove(p).catch(() => {});
    cacheDel(r.id);
    rows = rows.filter((x) => x.id !== r.id);
    $("ar-view").close();
    if (window.appPageOpen("ar")) renderList();
  });

  // ---------- scanning ----------
  async function scan() {
    if (starting || session) return;
    if (!navigator.mediaDevices?.getUserMedia) return toast(tr("This browser can't use the camera here (it needs the https site)."));
    starting = true;
    $("ar-camera").showModal();
    $("arc-open").hidden = true;
    setHint(tr("Getting ready…"));
    try {
      const list = loaded ? rows : await load();
      if (missing) throw new Error(tr("AR photos need the latest supabase/schema.sql (run it once in Supabase)."));
      if (!list.length) {
        $("ar-camera").close();
        toast(tr("No AR photos yet. Make one first ✨"));
        openList();
        return;
      }
      const [mods, minds, urls] = await Promise.all([
        loadMindAR(),
        mindsFor(list),
        signed(list.map((r) => r.media_path)),
      ]);
      if (!$("ar-camera").open) return; // closed while loading
      const targets = list.filter((r) => minds.has(r.id));
      if (!targets.length) throw new Error(tr("Couldn't load the AR photos."));

      // one target list made of every photo's fingerprint
      const compiler = new mods.Compiler();
      const all = [];
      for (const r of targets) all.push(...compiler.importData(fromBase64(minds.get(r.id)).buffer));
      compiler.data = all;
      const src = URL.createObjectURL(new Blob([await compiler.exportData()]));

      const mindar = new mods.MindARThree({
        container: $("arc-stage"), imageTargetSrc: src, maxTrack: 1,
        uiLoading: "no", uiScanning: "no", uiError: "no",
      });
      session = { mindar, src, shown: null, elements: [] };
      const ar = overlayOn();
      targets.forEach((r, i) => {
        const anchor = mindar.addCSSAnchor(i);
        if (ar) {
          const node = overlayFor(r, urls);
          node.style.visibility = "hidden";
          anchor.group.add(new mods.CSS3DObject(node));
          session.elements[i] = node;
        }
        anchor.onTargetFound = () => found(r, i);
        anchor.onTargetLost = () => lost(r, i);
      });
      await mindar.start();
      if (session?.mindar !== mindar) { // closed while the camera was starting
        try { mindar.stop(); } catch {}
        return;
      }
      mindar.renderer.setAnimationLoop(() => mindar.cssRenderer.render(mindar.cssScene, mindar.camera));
      setHint(tr("Point the camera at an AR photo"));
    } catch (err) {
      stopScan();
      if ($("ar-camera").open) $("ar-camera").close();
      toast(err ? friendly(err) : tr("Couldn't open the camera. Check that Duo may use it."));
    } finally {
      starting = false;
    }
  }

  function setHint(text) {
    $("arc-hint").textContent = text;
    $("arc-hint").hidden = !text;
  }

  function found(r, i) {
    if (!session) return;
    if (secret(r)) markFound(r);
    if (!overlayOn()) {
      // no AR: open it full screen straight away
      $("ar-camera").close();
      openView(r);
      return;
    }
    session.shown = r;
    setHint("");
    $("arc-open").hidden = false;
    const v = session.elements[i]?.querySelector("video");
    v?.play().catch(() => {});
  }

  /** I just found a hidden one by scanning: it shows in my list from now on. */
  async function markFound(r) {
    r.found_at = new Date().toISOString();
    const { error } = await sb.rpc("ar_found", { ar_id: r.id });
    if (error) { r.found_at = null; return; }
    toast(tr("You found a hidden AR photo! 🎉"));
    if (window.appPageOpen("ar")) renderList();
  }

  function lost(r, i) {
    if (!session) return;
    session.elements[i]?.querySelectorAll("video, audio").forEach((m) => m.pause());
    if (session.shown?.id === r.id) {
      session.shown = null;
      $("arc-open").hidden = true;
      setHint(tr("Point the camera at an AR photo"));
    }
  }

  /** What appears on top of the photo: OVERLAY_W px wide = the photo's width. */
  function overlayFor(r, urls) {
    const k = kindOf(r);
    const h = OVERLAY_W / (r.aspect || 1);
    const box = el("div", `ar-ov ar-ov-${k}`);
    box.style.width = `${OVERLAY_W}px`;
    box.style.height = `${h}px`;
    const src = urls.get(r.media_path);
    if (k === "photo" || k === "drawing") {
      const img = el("img");
      img.alt = "";
      img.src = src ?? "";
      box.append(img);
    } else if (k === "gif" || k === "sticker") {
      const img = el("img", "ar-ov-gif");
      img.alt = "";
      img.src = r.body;
      box.append(img);
    } else if (k === "video") {
      const v = el("video");
      v.src = src ?? "";
      v.muted = true;
      v.loop = true;
      v.playsInline = true;
      v.setAttribute("playsinline", "");
      v.preload = "auto";
      const sound = el("button", "ar-ov-btn", "🔇");
      sound.type = "button";
      sound.addEventListener("click", () => {
        v.muted = !v.muted;
        sound.textContent = v.muted ? "🔇" : "🔊";
        v.play().catch(() => {});
      });
      box.append(v, sound);
    } else if (k === "audio") {
      const a = el("audio");
      a.src = src ?? "";
      a.preload = "auto";
      const b = el("button", "ar-ov-pill", tr("🎙️ Play"));
      b.type = "button";
      b.addEventListener("click", () => {
        if (a.paused) { a.play().catch(() => {}); b.textContent = tr("⏸ Pause"); }
        else { a.pause(); b.textContent = tr("🎙️ Play"); }
      });
      a.addEventListener("ended", () => { b.textContent = tr("🎙️ Play"); });
      box.append(a, b);
    } else if (k === "link") {
      const a = el("a", "ar-ov-pill", `🔗 ${hostOf(r.body)}`);
      a.href = r.body;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      box.append(a);
    }
    if (r.note) box.append(el("p", "ar-ov-note", r.note));
    return box;
  }

  function stopScan() {
    const s = session;
    session = null;
    if (!s) return;
    try { s.mindar.renderer.setAnimationLoop(null); } catch {}
    try { s.mindar.stop(); } catch {}
    try { s.mindar.renderer.dispose(); } catch {}
    for (const n of s.elements) n?.querySelectorAll("video, audio").forEach((m) => { m.pause(); m.removeAttribute("src"); });
    URL.revokeObjectURL(s.src);
    $("arc-stage").replaceChildren();
  }

  $("arc-close").addEventListener("click", () => $("ar-camera").close());
  $("ar-camera").addEventListener("close", () => {
    stopScan();
    setHint("");
  });
  $("arc-open").addEventListener("click", () => {
    const r = session?.shown;
    if (!r) return;
    $("ar-camera").close();
    openView(r);
  });

  // ---------- Settings: AR on/off (per phone) ----------
  $("ar-overlay").checked = overlayOn();
  $("ar-overlay").addEventListener("change", (e) => {
    try { localStorage.setItem(OVERLAY_KEY, e.target.checked ? "1" : "0"); } catch {}
  });

  // ---------- lifecycle ----------
  function stop() {
    for (const d of ["ar-camera", "ar-view", "ar-make"]) if ($(d).open) $(d).close();
    rows = [];
    loaded = false;
    missing = false;
  }

  return { openList, scan, stop };
}

/** A drawing made on top of the photo, saved as a transparent PNG the photo's exact shape. */
export async function drawingPNG(list, aspect, paint) {
  const c = document.createElement("canvas");
  c.width = aspect >= 1 ? DRAW_SIDE : Math.round(DRAW_SIDE * aspect);
  c.height = Math.round(c.width / aspect);
  paint(c.getContext("2d"), c.width, 0, 0, list);
  const blob = await new Promise((r) => c.toBlob(r, "image/png"));
  return blob;
}
