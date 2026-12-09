// =============================================================================
// Export (dock drawer): save one day or a range of days from the board as a file.
//  - Web page (.html): one self-contained file, photos, voice notes and videos
//    embedded, so it opens in any browser (even offline) and the media plays.
//  - PDF: the same layout goes to the print sheet ("Save as PDF"). Videos are a
//    still frame there, voice notes a label.
// =============================================================================

import { tr, locale } from "./i18n.js";
import { fmtDuration } from "./media.js";

const $ = (id) => document.getElementById(id);
const PRINT_W = 680;          // px, board width on paper (fits A4 and Letter)
const TEXT_SIZE = 34;         // same default as the board
const CONCURRENCY = 4;        // media downloads at a time

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function localDay(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function addDays(day, n) {
  const d = new Date(day + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const longDay = (day) => new Date(day + "T12:00:00Z").toLocaleDateString(locale,
  { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const shortDay = (day) => new Date(day + "T12:00:00Z").toLocaleDateString(locale,
  { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

const isDrawing = (it) => it.kind === "photo" && /\.png$/.test(it.image_path ?? "");
const isBare = (it) => isDrawing(it) || it.kind === "sticker";

function mb(bytes) {
  return bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} KB` : `${(bytes / 1e6).toFixed(1)} MB`;
}

/** Notes: text with web addresses as links (same rule as the board). */
function linkHtml(text) {
  const re = /\b(?:https?:\/\/|www\.)[^\s<>"]+/gi;
  let out = "", last = 0;
  for (const m of text.matchAll(re)) {
    const url = m[0].replace(/[.,;:!?)\]}'"]+$/, "");
    out += esc(text.slice(last, m.index));
    const href = /^www\./i.test(url) ? "https://" + url : url;
    out += `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>`;
    last = m.index + url.length;
  }
  return out + esc(text.slice(last));
}

/** Rough height of an item in board units, so the file looks right even before (or without) its script. */
function estBottom(it) {
  if (it.kind === "text") {
    const fs = it.size ?? TEXT_SIZE;
    const perLine = Math.max(4, (it.w || 1000 - it.x) / (fs * 0.56));
    const lines = String(it.body ?? "").split("\n").reduce((n, p) => n + Math.max(1, Math.ceil(p.length / perLine)), 0);
    return it.y + lines * fs * 1.25 + 8;
  }
  return it.y + (it.w || 400) / (it.aspect || 1);
}

// --- these two run inside the exported file too (stringified), so they use nothing from outside ---

/** Fit each day's height to what's on it. */
function fitCanvases(root) {
  for (const c of root.querySelectorAll(".xp-canvas")) {
    const u = c.clientWidth / 1000;
    if (!u) continue;
    let bottom = 0;
    for (const el of c.children) bottom = Math.max(bottom, (el.offsetTop + el.offsetHeight) / u);
    c.style.setProperty("--h", Math.ceil(bottom + 30));
  }
}

function xpRuntime() {
  const fit = () => fitCanvases(document);
  addEventListener("load", fit);
  addEventListener("resize", fit);
  for (const img of document.images) img.addEventListener("load", fit);
  fit();
  // big data: links seek badly in some browsers: swap them for blob: links
  for (const m of document.querySelectorAll("audio[src^='data:'], video[src^='data:']")) {
    fetch(m.src).then((r) => r.blob()).then((b) => { m.src = URL.createObjectURL(b); }).catch(() => {});
  }
  // voice notes: tap to play / pause
  for (const el of document.querySelectorAll(".xp-it.audio")) {
    const a = el.querySelector("audio");
    const btn = el.querySelector("button");
    btn.addEventListener("click", () => {
      if (a.paused) {
        for (const o of document.querySelectorAll("audio, video")) if (o !== a) o.pause();
        a.play();
      } else a.pause();
    });
    a.addEventListener("play", () => el.classList.add("playing"));
    a.addEventListener("pause", () => el.classList.remove("playing"));
    a.addEventListener("ended", () => { el.classList.remove("playing"); a.currentTime = 0; });
  }
  for (const v of document.querySelectorAll("video")) {
    v.addEventListener("play", () => { for (const o of document.querySelectorAll("audio, video")) if (o !== v) o.pause(); });
  }
  // photos: tap to see full screen
  const zoom = document.getElementById("xp-zoom");
  for (const img of document.querySelectorAll(".xp-it.photo:not(.bare) img")) {
    img.addEventListener("click", () => { zoom.querySelector("img").src = img.src; zoom.hidden = false; });
  }
  zoom.addEventListener("click", () => { zoom.hidden = true; });
}

// --- styles shared by the file and the print ---
function styles(print) {
  const css = getComputedStyle(document.documentElement);
  const c1 = css.getPropertyValue("--c1").trim() || "#FF7E27";
  const c2 = css.getPropertyValue("--c2").trim() || "#FD5FF2";
  const u = print ? `${PRINT_W / 1000}px` : "calc(min(100vw - 32px, 760px) / 1000)";
  return `
.xp { --bg:#f6f3ef; --surface:#fff; --day:#fffdfa; --text:#1f1c1a; --muted:#7a726b; --border:#e4ddd5;
  --c1:${c1}; --c2:${c2}; --u:${u};
  color:var(--text); font:16px/1.4 -apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,"Segoe UI",Roboto,sans-serif; }
${print ? "" : `@media (prefers-color-scheme: dark) { .xp { --bg:#161413; --surface:#221f1d; --day:#1d1a19; --text:#f1ece7; --muted:#a39a92; --border:#36312d; } }`}
.xp-board { width:calc(1000 * var(--u)); margin:0 auto; }
.xp-head { margin:8px 0 18px; }
.xp-head h1 { margin:0; font-size:1.5rem; }
.xp-head p { margin:4px 0 0; color:var(--muted); font-size:.9rem; }
.xp-who { display:inline-flex; align-items:center; gap:6px; margin-right:14px; font-weight:600; }
.xp-who i { width:10px; height:10px; border-radius:50%; background:var(--c); }
.xp-day { background:var(--day); border:1px solid var(--border); border-radius:14px; margin:0 0 16px; overflow:hidden; break-inside:avoid; }
.xp-day h2 { margin:0; padding:10px 14px 0; font-size:.85rem; color:var(--muted); font-weight:600; }
.xp-canvas { position:relative; height:calc(var(--h, 300) * var(--u)); }
.xp-it { position:absolute; left:calc(var(--x) * var(--u)); top:calc(var(--y) * var(--u)); break-inside:avoid; }
.xp-it.text { font-size:calc(var(--fs) * var(--u)); max-width:calc((1000 - var(--x)) * var(--u) - 6px); color:var(--c);
  font-weight:600; line-height:1.25; white-space:pre-wrap; overflow-wrap:anywhere; padding:2px 4px; }
.xp-it.text.sized { width:calc(var(--w) * var(--u)); }
.xp-it.text a { color:inherit; }
.xp-it.photo, .xp-it.video, .xp-it.audio { width:calc(var(--w) * var(--u)); aspect-ratio:var(--ar); border-radius:12px; overflow:hidden;
  background:var(--border); box-shadow:0 0 0 3px var(--c), 0 6px 16px rgba(0,0,0,.14); }
.xp-it.photo img, .xp-it.video video, .xp-it.video img { width:100%; height:100%; object-fit:cover; display:block; }
.xp-it.photo:not(.bare) img { cursor:zoom-in; }
.xp-it.photo.bare { background:none; box-shadow:none; border-radius:0; }
.xp-it.photo.bare img { object-fit:contain; }
.xp-it.video { background:#000; }
.xp-it.video .xp-play { position:absolute; left:50%; top:50%; translate:-50% -50%; width:24%; aspect-ratio:1; border-radius:50%;
  background:rgba(0,0,0,.45); box-shadow:0 0 0 2px rgba(255,255,255,.85); display:grid; place-items:center; }
.xp-it.video .xp-play::before { content:""; margin-left:12%; border-style:solid; border-color:transparent transparent transparent #fff;
  border-width:calc(var(--w) * var(--u) * .045) 0 calc(var(--w) * var(--u) * .045) calc(var(--w) * var(--u) * .075); }
.xp-it.video .xp-dur { position:absolute; right:6px; bottom:5px; padding:1px 6px; border-radius:8px; background:rgba(0,0,0,.55); color:#fff; font-size:.72rem; font-weight:600; }
.xp-it.video .xp-missing { color:#fff; display:grid; place-items:center; height:100%; font-size:.85rem; }
.xp-it.audio { background:var(--surface); display:flex; align-items:center; gap:4%; padding:0 6% 0 4%;
  font-size:calc(var(--w) * var(--u) / var(--ar) * .24); font-weight:600; }
.xp-it.audio button { flex:none; height:68%; aspect-ratio:1; border:none; border-radius:50%; padding:0; background:var(--c); color:#fff;
  display:grid; place-items:center; cursor:pointer; font-size:inherit; }
.xp-it.audio button::before { content:""; margin-left:12%; border-style:solid; border-width:.5em 0 .5em .85em; border-color:transparent transparent transparent currentColor; }
.xp-it.audio.playing button::before { margin:0; width:.8em; height:1em; border:none; background:linear-gradient(90deg,currentColor 0 33%,transparent 33% 67%,currentColor 67%); }
.xp-it.audio .xp-bars { flex:1; align-self:stretch; margin:9% 0; background:repeating-linear-gradient(90deg,var(--c) 0 3px,transparent 3px 7px); opacity:.55; border-radius:4px; }
.xp-it.audio.playing .xp-bars { opacity:1; }
.xp-it.audio .xp-label { flex:1; color:var(--text); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.xp-it.audio audio { display:none; }
.xp-foot { text-align:center; color:var(--muted); font-size:.8rem; margin:20px 0 8px; }
#xp-zoom { position:fixed; inset:0; background:rgba(0,0,0,.92); display:grid; place-items:center; z-index:10; cursor:zoom-out; }
#xp-zoom[hidden] { display:none; }
#xp-zoom img { max-width:100vw; max-height:100vh; object-fit:contain; }
${print ? `.xp-day { break-inside:auto; } .xp-day h2 { break-after:avoid; }` : ""}
`;
}

export function createExport({ sb, getMembers, colorOf, toast, photos }) {
  let mode = "day";       // "day" | "range"
  let format = "html";    // "html" | "pdf"
  let busy = false;
  let ready = null;       // { kind: "html", blob, name } | { kind: "pdf" }
  let countSeq = 0;
  let printUrls = [];     // blob: links used by the print copy, freed afterwards

  // ---------- form ----------
  function range() {
    let from = $("ex-from").value, to = mode === "range" ? $("ex-to").value || from : from;
    if (from && to && to < from) [from, to] = [to, from];
    return { from, to };
  }

  function setMode(m) {
    mode = m;
    for (const b of $("ex-range").querySelectorAll("[data-exrange]")) b.setAttribute("aria-selected", String(b.dataset.exrange === m));
    $("ex-to-wrap").hidden = m !== "range";
    $("ex-from-label").textContent = m === "range" ? tr("From") : tr("Day");
    changed();
  }
  function setFormat(f) {
    format = f;
    for (const b of $("ex-formats").querySelectorAll("[data-exfmt]")) b.setAttribute("aria-pressed", String(b.dataset.exfmt === f));
    changed();
  }

  $("ex-range").addEventListener("click", (e) => {
    const m = e.target.closest("[data-exrange]")?.dataset.exrange;
    if (m) setMode(m);
  });
  $("ex-formats").addEventListener("click", (e) => {
    const f = e.target.closest("[data-exfmt]")?.dataset.exfmt;
    if (f) setFormat(f);
  });
  $("ex-quick").addEventListener("click", (e) => {
    const q = e.target.closest("[data-exquick]")?.dataset.exquick;
    if (!q) return;
    const today = localDay();
    if (q === "today") { $("ex-from").value = today; setMode("day"); return; }
    const from = q === "week" ? addDays(today, -6) : q === "month" ? today.slice(0, 8) + "01" : today.slice(0, 5) + "01-01";
    $("ex-from").value = from;
    $("ex-to").value = today;
    setMode("range");
  });
  $("ex-from").addEventListener("change", changed);
  $("ex-to").addEventListener("change", changed);
  $("ex-go").addEventListener("click", run);
  $("ex-save").addEventListener("click", save);

  /** Anything changed: forget the file made before and recount what's in the range. */
  function changed() {
    ready = null;
    $("ex-save").hidden = true;
    $("ex-status").textContent = "";
    count();
  }

  async function fetchItems(from, to) {
    const { data, error } = await sb.from("items").select("*").gte("day", from).lte("day", to).order("created_at");
    if (error) throw error;
    return data;
  }

  async function count() {
    const { from, to } = range();
    const seq = ++countSeq;
    if (!from) { $("ex-summary").textContent = ""; $("ex-go").disabled = true; return; }
    $("ex-summary").textContent = tr("Counting…");
    try {
      const rows = await fetchItems(from, to);
      if (seq !== countSeq) return;
      $("ex-go").disabled = !rows.length;
      $("ex-summary").textContent = rows.length ? describe(rows) : tr("Nothing on the board on those days.");
    } catch (err) {
      if (seq !== countSeq) return;
      $("ex-go").disabled = false;
      $("ex-summary").textContent = tr("Couldn't count what's there: ") + (err.message ?? err);
    }
  }

  function describe(rows) {
    const days = new Set(rows.map((r) => r.day)).size;
    const n = { text: 0, photo: 0, drawing: 0, gif: 0, audio: 0, video: 0 };
    for (const r of rows) {
      if (isDrawing(r)) n.drawing++;
      else if (r.kind === "sticker") n.gif++;
      else if (n[r.kind] != null) n[r.kind]++;
    }
    const parts = [tr(days === 1 ? "1 day" : "{n} days", { n: days })];
    const label = { text: ["note", "notes"], photo: ["photo", "photos"], drawing: ["drawing", "drawings"],
      gif: ["GIF", "GIFs"], audio: ["voice note", "voice notes"], video: ["video", "videos"] };
    for (const [k, v] of Object.entries(n)) {
      if (v) parts.push(v === 1 ? tr("1 " + label[k][0]) : tr("{n} " + label[k][1], { n: v }));
    }
    return parts.join(" · ");
  }

  // ---------- media ----------
  /** Downloads every photo, drawing, GIF, voice note and video. Returns Map<item id, Blob>. */
  async function download(rows, onProgress) {
    const want = rows.filter((r) => r.image_path || ((r.kind === "gif" || r.kind === "sticker") && r.body));
    const urls = new Map();
    const paths = want.filter((r) => r.image_path).map((r) => r.image_path);
    for (let i = 0; i < paths.length; i += 400) {
      for (const [p, u] of await photos.urls(paths.slice(i, i + 400))) urls.set(p, u);
    }
    const out = new Map();
    let done = 0, next = 0;
    onProgress(0, want.length);
    async function worker() {
      while (next < want.length) {
        const r = want[next++];
        const url = r.image_path ? urls.get(r.image_path) : r.body;
        for (let attempt = 0; attempt < 2 && !out.has(r.id); attempt++) {
          try {
            if (!url) throw new Error("no link");
            // "reload": the board's <img> copies were cached without CORS headers
            const res = await fetch(url, { cache: "reload" });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            out.set(r.id, await res.blob());
          } catch (err) {
            if (r.image_path) out.firstError ??= `${err.message || err} (${location.origin})`;
          }
        }
        onProgress(++done, want.length);
      }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    return out;
  }

  const dataUrl = (blob) => new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });

  /** A JPEG of the video's first moments, or null. */
  function videoStill(blob) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(blob);
      const v = document.createElement("video");
      let t = 0;
      const done = (x) => {
        clearTimeout(t);
        v.removeAttribute("src");
        v.load();
        URL.revokeObjectURL(url);
        resolve(x);
      };
      t = setTimeout(() => done(null), 8000);
      v.muted = true;
      v.playsInline = true;
      v.preload = "auto";
      v.addEventListener("loadedmetadata", () => { v.currentTime = Math.min(0.1, (v.duration || 1) / 2); }, { once: true });
      v.addEventListener("seeked", () => {
        try {
          const s = Math.min(1, 900 / Math.max(v.videoWidth, v.videoHeight, 1));
          const c = document.createElement("canvas");
          c.width = Math.max(1, Math.round(v.videoWidth * s));
          c.height = Math.max(1, Math.round(v.videoHeight * s));
          c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
          done(c.toDataURL("image/jpeg", 0.8));
        } catch { done(null); }
      }, { once: true });
      v.addEventListener("error", () => done(null), { once: true });
      v.src = url;
    });
  }

  // ---------- building the page ----------
  function itemHtml(it, src, still, print) {
    const c = colorOf.get(it.author_id) ?? "var(--muted)";
    const pos = `--x:${it.x};--y:${it.y};--c:${c};`;
    if (it.kind === "text") {
      const sized = it.w ? " sized" : "";
      return `<div class="xp-it text${sized}" style="${pos}--fs:${it.size ?? TEXT_SIZE};${it.w ? `--w:${it.w};` : ""}">${linkHtml(it.body ?? "")}</div>`;
    }
    const box = `${pos}--w:${it.w};--ar:${it.aspect || 1};`;
    if (it.kind === "audio") {
      const dur = it.duration ? fmtDuration(it.duration) : "";
      if (print || !src) {
        return `<div class="xp-it audio" style="${box}"><span class="xp-label">🎙️ ${esc(tr("Voice note"))}${dur ? " · " + dur : ""}</span></div>`;
      }
      return `<div class="xp-it audio" style="${box}"><button type="button" aria-label="${esc(tr("Play"))}"></button><span class="xp-bars"></span><span>${dur}</span><audio preload="metadata" src="${src}"></audio></div>`;
    }
    if (it.kind === "video") {
      const dur = it.duration ? `<span class="xp-dur">${fmtDuration(it.duration)}</span>` : "";
      if (print || !src) {
        const inner = still ? `<img src="${still}" alt=""><span class="xp-play"></span>` : `<span class="xp-missing">🎥 ${esc(tr("Video"))}</span>`;
        return `<div class="xp-it video" style="${box}">${inner}${dur}</div>`;
      }
      return `<div class="xp-it video" style="${box}"><video controls playsinline preload="metadata" ${still ? `poster="${still}" ` : ""}src="${src}"></video></div>`;
    }
    // photo, drawing, GIF, sticker (a GIF that couldn't be downloaded keeps its GIPHY link)
    const url = src || (it.kind !== "photo" ? esc(it.body) : "");
    const alt = isDrawing(it) ? tr("Drawing") : it.kind === "photo" ? tr("Photo") : it.kind === "gif" ? "GIF" : "Sticker";
    return `<div class="xp-it photo${isBare(it) ? " bare" : ""}" style="${box}">${url ? `<img src="${url}" alt="${esc(alt)}">` : ""}</div>`;
  }

  function bodyHtml(rows, srcs, stills, print, from, to) {
    const byDay = new Map();
    for (const r of rows) {
      if (!byDay.has(r.day)) byDay.set(r.day, []);
      byDay.get(r.day).push(r);
    }
    const days = [...byDay.keys()].sort(); // oldest first, like a diary
    const title = from === to ? shortDay(from) : `${shortDay(from)} – ${shortDay(to)}`;
    const who = (getMembers() ?? []).map((m) =>
      `<span class="xp-who" style="--c:${colorOf.get(m.user_id)}"><i></i>${esc(m.display_name)}</span>`).join("");
    const sections = days.map((d) => {
      const list = byDay.get(d);
      const h = Math.ceil(Math.max(...list.map(estBottom)) + 30);
      return `<section class="xp-day"><h2>${esc(longDay(d))}</h2><div class="xp-canvas" style="--h:${h}">${
        list.map((it) => itemHtml(it, srcs.get(it.id), stills.get(it.id), print)).join("")}</div></section>`;
    }).join("\n");
    const made = new Date().toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric" });
    return { title, html: `<div class="xp-board">
<header class="xp-head"><h1>Duo · ${esc(title)}</h1><p>${who}</p></header>
${sections}
<p class="xp-foot">${esc(tr("Exported from Duo on {date}", { date: made }))}</p>
</div>` };
  }

  // ---------- run ----------
  async function run() {
    if (busy) return;
    const { from, to } = range();
    if (!from) return;
    busy = true;
    ready = null;
    $("ex-go").disabled = true;
    $("ex-save").hidden = true;
    const status = (s) => { $("ex-status").textContent = s; };
    try {
      status(tr("Getting the board…"));
      const rows = await fetchItems(from, to);
      if (!rows.length) { status(tr("Nothing on the board on those days.")); return; }

      const blobs = await download(rows, (d, n) => n && status(tr("Getting photos and videos… {d}/{n}", { d, n })));
      const stills = new Map();
      const videos = rows.filter((r) => r.kind === "video" && blobs.has(r.id));
      for (const [i, r] of videos.entries()) {
        status(tr("Preparing videos… {d}/{n}", { d: i + 1, n: videos.length }));
        const s = await videoStill(blobs.get(r.id));
        if (s) stills.set(r.id, s);
      }
      const missing = rows.filter((r) => r.image_path && !blobs.has(r.id)).length;
      const missingNote = missing ? " · " + tr("{n} couldn't be downloaded", { n: missing }) + (blobs.firstError ? ` (${blobs.firstError})` : "") : "";

      if (format === "html") {
        status(tr("Putting the page together…"));
        const srcs = new Map();
        for (const [id, b] of blobs) srcs.set(id, await dataUrl(b));
        const { title, html } = bodyHtml(rows, srcs, stills, false, from, to);
        const doc = `<!doctype html>
<html lang="${locale.slice(0, 2)}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Duo · ${esc(title)}</title>
<style>html,body{margin:0}body{padding:16px;background:var(--bg)}${styles(false)}</style>
</head><body class="xp">
${html}
<div id="xp-zoom" hidden><img alt=""></div>
<script>${fitCanvases.toString()}
(${xpRuntime.toString()})();</script>
</body></html>`;
        const blob = new Blob([doc], { type: "text/html" });
        const name = from === to ? `duo-${from}.html` : `duo-${from}_${to}.html`;
        ready = { kind: "html", blob, name };
        status(tr("Ready: {name} ({size})", { name, size: mb(blob.size) }) + missingNote);
        $("ex-save").textContent = tr("Save the file");
      } else {
        status(tr("Laying out the pages…"));
        clearPrint();
        const srcs = new Map();
        for (const [id, b] of blobs) {
          const r = rows.find((x) => x.id === id);
          if (r.kind === "audio" || r.kind === "video") continue; // labels and stills on paper
          const u = URL.createObjectURL(b);
          printUrls.push(u);
          srcs.set(id, u);
        }
        const { html } = bodyHtml(rows, srcs, stills, true, from, to);
        const root = document.createElement("div");
        root.id = "xp-print";
        root.className = "xp";
        root.innerHTML = `<style>${styles(true)}</style>${html}`;
        document.body.append(root);
        await Promise.all([...root.querySelectorAll("img")].map((img) => img.decode().catch(() => {})));
        fitCanvases(root);
        ready = { kind: "pdf" };
        status(tr("Ready. In the print sheet, pick “Save as PDF” (on iPhone: share ↗ › Save to Files).") + missingNote);
        $("ex-save").textContent = tr("Print / Save as PDF");
      }
      $("ex-save").hidden = false;
    } catch (err) {
      status(tr("Export failed: ") + (err.message ?? err));
    } finally {
      busy = false;
      $("ex-go").disabled = false;
    }
  }

  // A tap of its own: sharing and printing need a fresh tap, and the downloads took a while
  async function save() {
    if (!ready) return;
    if (ready.kind === "pdf") {
      document.documentElement.classList.add("xp-printing");
      window.print();
      return;
    }
    const file = new File([ready.blob], ready.name, { type: "text/html" });
    if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return; }
      catch (e) { if (e.name === "AbortError") return; }
    }
    const url = URL.createObjectURL(ready.blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = ready.name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    toast(tr("Saved {name}", { name: ready.name }));
  }

  function clearPrint() {
    $("xp-print")?.remove();
    for (const u of printUrls) URL.revokeObjectURL(u);
    printUrls = [];
  }
  // keep the print copy until they leave Export (the iPhone print sheet reads it after print() returns)
  addEventListener("afterprint", () => document.documentElement.classList.remove("xp-printing"));

  function open() {
    window.openAppPage("export");
    if (!$("ex-from").value) $("ex-from").value = localDay();
    $("ex-from").max = $("ex-to").max = localDay();
    changed();
  }

  return { open, stop: () => { clearPrint(); ready = null; } };
}
