// =============================================================================
// Mail tab: send each other postcards.
// A postcard has a front and a back (photo and/or text on each), a stamp, and
// takes 2 to 15 days to arrive. The delivery date is picked by the database
// (see postcard_post() in schema.sql), so nobody can choose it or peek early:
// the recipient simply can't read the row until it has arrived.
// Works offline: the mailbox is saved on the phone, and a postcard written
// offline (photos and all) waits on the phone and is posted once there's a
// connection. Its 2 to 15 days start from then.
// =============================================================================

import { tr, locale } from "./i18n.js";
import { cachedQuery, kvGet, kvSet, isNetworkError } from "./offline.js";
import { newCrop, isDefaultCrop, cropStyle, panCrop, zoomCrop, gestures, cropBar, bakeCrop } from "./crop.js";

const $ = (id) => document.getElementById(id);
const DAY = 86_400_000;
const POLL_MS = 60_000; // arrivals aren't a database event, so check now and then
const RETRY_MS = 30_000; // postcards waiting to be posted: try again this often

export const STAMPS = [
  { id: "heart",  emoji: "💌", label: tr("Love"),       value: "1.20", color: "#d9506a" },
  { id: "alps",   emoji: "🏔️", label: tr("Alpine"),     value: "1.00", color: "#4b7bb5" },
  { id: "snail",  emoji: "🐌", label: tr("Snail mail"), value: "0.50", color: "#6f9a4f" },
  { id: "tulip",  emoji: "🌷", label: tr("Spring"),     value: "0.90", color: "#c9628e" },
  { id: "sun",    emoji: "🌞", label: tr("Summer"),     value: "1.10", color: "#e39a2d" },
  { id: "moon",   emoji: "🌙", label: tr("Night post"), value: "1.40", color: "#3b3f7a" },
  { id: "coffee", emoji: "☕", label: tr("Café"),       value: "0.80", color: "#8a5a3c" },
  { id: "wave",   emoji: "🌊", label: tr("Seaside"),    value: "1.30", color: "#2a8fa3" },
  { id: "cat",    emoji: "🐈", label: tr("Cat post"),   value: "2.00", color: "#8467bf" },
];
const STAMP_COLORS = [...new Set(STAMPS.map((s) => s.color))];
const CUSTOM_KEY = "duo-mail-stamp"; // last home-made stamp (not the picture), to reuse next time
const SWATCHES =["#ffd6a5", "#fdffb6", "#caffbf", "#9bf6ff", "#bdb2ff", "#ffadad", "#fbf7ef", "#1f2a44"];
const FRONT_BG = SWATCHES[0];
const BACK_BG = "#fbf7ef";
const LIMITS = { front: 200, back: 500 };

// ---------- small helpers ----------
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
function inkFor(hex) {
  const n = parseInt((hex || BACK_BG).slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 140 ? "#2a2420" : "#fbf7ef";
}
function fmtDate(ts) {
  const d = new Date(ts);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(locale, { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) });
}
function since(ts) {
  const d = Math.floor((Date.now() - Date.parse(ts)) / DAY);
  return d <= 0 ? tr("today") : d === 1 ? tr("yesterday") : tr("{n} days ago", { n: d });
}
const daysInPost = (c) => Math.max(1, Math.round((Date.parse(c.delivers_at) - Date.parse(c.sent_at)) / DAY));

// ---------- drawing a postcard ----------
function imgEl(ref, cls = "pc-img") {
  const img = el("img", cls);
  img.alt = "";
  img.decoding = "async";
  if (/^(blob|data):/.test(ref)) img.src = ref; // unsent draft
  else img.dataset.path = ref;                   // stored photo, signed URL fetched later
  return img;
}

/** The photo of a side. A draft's photo sits in a frame so it can be moved and zoomed (side.crop). */
function sideImg(side) {
  if (!side.crop) return imgEl(side.img);
  const frame = el("div", "pc-img pc-frame");
  const img = imgEl(side.img, "pc-frame-img");
  img.draggable = false;
  cropStyle(img, side.crop);
  frame.append(img);
  return frame;
}

/** spec = a preset id, or a home-made { emoji, label, value, color, img } */
function stampEl(spec) {
  const s = spec && typeof spec === "object" ? spec : STAMPS.find((x) => x.id === spec) ?? STAMPS[0];
  const stamp = el("div", "stamp");
  stamp.style.setProperty("--sc", s.color || STAMPS[0].color);
  const art = el("div", "stamp-art");
  if (s.img) { art.classList.add("has-img"); art.append(imgEl(s.img, "stamp-img")); }
  else if (s.emoji) art.append(el("span", "stamp-emoji", s.emoji));
  if (s.value) art.append(el("span", "stamp-value", s.value));
  if (s.label) art.append(el("span", "stamp-label", s.label));
  stamp.append(art);
  return stamp;
}

function postmarkEl(ts) {
  const d = new Date(ts);
  const day = d.toLocaleDateString(locale, { day: "numeric", month: "short" }).toUpperCase();
  const wrap = el("div", "pc-postmark");
  const waves = [30, 45, 60, 75].map((y) => `<path d="M104 ${y}q12 -7 24 0t24 0t24 0t24 0t24 0t24 0"/>`).join("");
  wrap.innerHTML = `<svg viewBox="0 0 260 110" aria-hidden="true">
    <g fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round">
      <circle cx="55" cy="55" r="46"/><circle cx="55" cy="55" r="37" stroke-width="1.6"/>${waves}
    </g>
    <g fill="currentColor" text-anchor="middle" font-family="system-ui, sans-serif" font-weight="800">
      <text x="55" y="41" font-size="11" letter-spacing="2">DUO POST</text>
      <text x="55" y="62" font-size="17">${day}</text>
      <text x="55" y="79" font-size="12">${d.getFullYear()}</text>
    </g></svg>`;
  return wrap;
}

function sizeTier(len, tiers) {
  for (const [max, name] of tiers) if (len <= max) return name;
  return tiers.at(-1)[1];
}

function fillFront(face, side, { hint = false } = {}) {
  const bg = side.bg || FRONT_BG;
  face.style.setProperty("--pc-bg", bg);
  face.style.setProperty("--pc-ink", inkFor(bg));
  const parts = [];
  const text = (side.text ?? "").trim();
  if (side.img) parts.push(sideImg(side));
  if (text && side.img) parts.push(el("div", "pc-caption", text));
  if (text && !side.img) {
    parts.push(el("div", "pc-big " + sizeTier(text.length, [[14, "xl"], [40, "l"], [100, "m"], [Infinity, "s"]]), text));
  }
  if (!parts.length && hint) parts.push(el("div", "pc-hint", tr("Add a photo or write something big")));
  face.replaceChildren(...parts);
}

function fillBack(face, side, { stamp, toName, postmark, hint = false }) {
  const bg = side.bg || BACK_BG;
  const ink = inkFor(bg);
  face.style.setProperty("--pc-bg", bg);
  face.style.setProperty("--pc-ink", ink);
  face.style.setProperty("--pc-line", ink === "#2a2420" ? "rgba(42,36,32,.28)" : "rgba(251,247,239,.35)");

  const msg = el("div", "pc-msg");
  const text = (side.text ?? "").trim();
  if (side.img) msg.append(sideImg(side));
  if (text) {
    const t = el("div", "pc-msg-text", text);
    t.classList.add(sizeTier(text.length + (side.img ? 150 : 0), [[120, "l"], [260, "m"], [Infinity, "s"]]));
    msg.append(t);
  }
  if (side.img && !text) msg.classList.add("only-img");
  if (!side.img && !text && hint) msg.append(el("div", "pc-msg-text hint", tr("Write your message here…")));

  const stampWrap = el("div", "pc-stamp");
  stampWrap.append(stampEl(stamp));
  const addr = el("div", "pc-addr");
  addr.append(el("span", "", toName), el("span", "", tr("Duo mailbox")), el("span"));

  face.replaceChildren(el("div", "pc-back-title", tr("POST CARD")), msg, el("div", "pc-divider"), stampWrap, addr);
  if (postmark) face.append(postmarkEl(postmark));
}

/** m = { front: {img,text,bg}, back: {img,text,bg}, stamp, toName, postmark } */
function cardEl(m, { frontOnly = false, hint = false } = {}) {
  const card = el("div", "postcard");
  const inner = el("div", "pc-inner");
  const front = el("div", "pc-face pc-front");
  fillFront(front, m.front, { hint });
  inner.append(front);
  if (!frontOnly) {
    const back = el("div", "pc-face pc-back");
    fillBack(back, m.back, { ...m, hint });
    inner.append(back);
  }
  card.append(inner);
  return card;
}

/**
 * @param deps.sb             Supabase (or demo) client
 * @param deps.getMe          () => { id } of the signed-in user
 * @param deps.getMembers     () => [{ user_id, display_name }]
 * @param deps.toast          (message) => void
 * @param deps.photos         photo storage helper from app.js (upload / remove / urls)
 * @param deps.compressImage  (file) => { blob, aspect }
 * @param deps.openMaker      () => void, opens the Card maker (its picture comes back through useFront)
 */
export function createMail({ sb, getMe, getMembers, toast, photos, compressImage, openMaker }) {
  const cards = new Map();      // id -> postcards row (only ones we're allowed to see)
  const announced = new Set();  // inbox ids we've already told the user about
  let channel = null, pollTimer = 0;
  let inTransit = 0;            // postcards on their way to me (count only)
  let loaded = false;
  let seg = "inbox";
  let draft = null;
  // Postcards written offline, oldest first, kept on the phone (photos as blobs):
  // { key, queued_at, to_id, stamp, custom, front: { blob, text, bg }, back: {...} }
  let outbox = [];
  let outboxUser = null;
  let posting = null, retryTimer = 0;
  const outboxUrls = new Map(); // blob -> object URL, for showing waiting cards

  try { if (localStorage.getItem("duo-mail-seg") === "sent") seg = "sent"; } catch {}

  const meId = () => getMe()?.id;
  const nameOf = (id) => getMembers().find((m) => m.user_id === id)?.display_name ?? tr("Someone");
  const recipient = () => getMembers().find((m) => m.user_id !== meId());
  const delivered = (c) => Date.parse(c.delivers_at) <= Date.now();
  const visible = (c) => c.from_id === meId() || (c.to_id === meId() && delivered(c));
  const inbox = () => [...cards.values()].filter((c) => c.to_id === meId() && delivered(c))
    .sort((a, b) => b.delivers_at.localeCompare(a.delivers_at));
  const sent = () => [...outbox.map(waitingRow).reverse(), ...[...cards.values()].filter((c) => c.from_id === meId())
    .sort((a, b) => b.sent_at.localeCompare(a.sent_at))];

  const model = (c) => ({
    front: { img: c.front_image, text: c.front_text, bg: c.front_bg },
    back: { img: c.back_image, text: c.back_text, bg: c.back_bg },
    stamp: c.stamp !== "custom" ? c.stamp
      : { emoji: c.stamp_emoji, label: c.stamp_label, value: c.stamp_value, color: c.stamp_color, img: c.stamp_image },
    toName: nameOf(c.to_id), postmark: c.waiting ? null : c.sent_at, // not stamped until posted
  });

  async function loadImages(root) {
    const imgs = [...root.querySelectorAll("img[data-path]")];
    if (!imgs.length) return;
    try {
      const urls = await photos.urls(imgs.map((i) => i.dataset.path));
      for (const i of imgs) { const u = urls.get(i.dataset.path); if (u) i.src = u; }
    } catch {}
  }

  // ---------- lifecycle ----------
  async function start() {
    await loadOutbox();
    await load();
    channel = sb.channel("mail")
      .on("postgres_changes", { event: "*", schema: "public", table: "postcards" }, (p) => {
        if (p.eventType === "DELETE") cards.delete(p.old.id);
        else if (visible(p.new)) cards.set(p.new.id, p.new);
        else return;
        announce();
        render();
      })
      .subscribe();
    pollTimer = setInterval(load, POLL_MS);
    postWaiting();
  }

  function stop() {
    if (channel) sb.removeChannel(channel);
    channel = null;
    clearInterval(pollTimer);
    clearTimeout(retryTimer);
    outbox = [];
    outboxUser = null;
    for (const u of outboxUrls.values()) URL.revokeObjectURL(u);
    outboxUrls.clear();
    cards.clear();
    announced.clear();
    inTransit = 0;
    loaded = false;
    discardDraft();
    if ($("pc-compose").open) $("pc-compose").close();
    if ($("pc-viewer").open) $("pc-viewer").close();
    render();
  }

  async function load() {
    if (!meId()) return;
    const me = meId();
    // the saved copy when offline
    const [c, t] = await Promise.all([
      cachedQuery(`${me}:mail`, () => sb.from("postcards").select("*").order("sent_at", { ascending: false })),
      cachedQuery(`${me}:mail-transit`, () => sb.rpc("mail_in_transit")),
    ]);
    if (me !== meId()) return;
    if (c.error) {
      if (!loaded && !c.cached) toast(tr("Couldn't load the mailbox: ") + c.error.message);
      if (!loaded) render(); // still show the postcards waiting to be posted
      return;
    }
    cards.clear();
    c.data.filter(visible).forEach((r) => cards.set(r.id, r));
    inTransit = t.error ? 0 : Number(t.data) || 0;
    announce();
    loaded = true;
    render();
    postWaiting();
  }

  // ---------- postcards waiting for a connection ----------
  const outboxKey = () => `${outboxUser}:mail-outbox`;
  const saveOutbox = () => (outboxUser ? kvSet(outboxKey(), outbox) : Promise.resolve());

  async function loadOutbox() {
    const me = meId();
    outboxUser = me;
    const saved = await kvGet(`${me}:mail-outbox`);
    if (outboxUser === me) outbox = Array.isArray(saved) ? saved : [];
  }

  const blobUrl = (b) => {
    if (!b) return null;
    if (!outboxUrls.has(b)) outboxUrls.set(b, URL.createObjectURL(b));
    return outboxUrls.get(b);
  };
  const forgetUrls = (q) => {
    for (const b of [q.front.blob, q.back.blob, q.custom?.blob]) {
      if (b && outboxUrls.has(b)) { URL.revokeObjectURL(outboxUrls.get(b)); outboxUrls.delete(b); }
    }
  };

  /** A waiting postcard, shaped like a postcards row so it shows in Sent. */
  const waitingRow = (q) => ({
    id: q.key, waiting: true, from_id: meId(), to_id: q.to_id, stamp: q.stamp,
    sent_at: q.queued_at, delivers_at: "9999-12-31T00:00:00Z", read_at: null,
    front_image: blobUrl(q.front.blob), front_text: q.front.text, front_bg: q.front.bg,
    back_image: blobUrl(q.back.blob), back_text: q.back.text, back_bg: q.back.bg,
    ...(q.custom && {
      stamp_emoji: q.custom.emoji, stamp_label: q.custom.label, stamp_value: q.custom.value,
      stamp_color: q.custom.color, stamp_image: blobUrl(q.custom.blob),
    }),
  });

  /** Upload the photos and post it. Throws on failure (photos already uploaded are removed). */
  async function post(q) {
    const uploaded = [];
    try {
      const up = async (blob) => {
        if (!blob) return null;
        const path = await photos.upload(meId(), blob);
        uploaded.push(path);
        return path;
      };
      const front_image = await up(q.front.blob);
      const back_image = await up(q.back.blob);
      const stamp_image = q.custom ? await up(q.custom.blob) : null;
      const { data, error } = await sb.from("postcards").insert({
        to_id: q.to_id,
        stamp: q.stamp,
        ...(q.custom && {
          stamp_emoji: q.custom.emoji, stamp_label: q.custom.label,
          stamp_value: q.custom.value, stamp_color: q.custom.color, stamp_image,
        }),
        front_image, front_text: q.front.text, front_bg: q.front.bg,
        back_image, back_text: q.back.text, back_bg: q.back.bg,
      }).select().single();
      if (error) throw error;
      cards.set(data.id, data);
      return data;
    } catch (err) {
      uploaded.forEach((p) => photos.remove(p).catch(() => {}));
      throw err;
    }
  }

  /** Post the waiting postcards, oldest first. Stops at the first network error and retries later. */
  function postWaiting() {
    if (posting || !outbox.length || !navigator.onLine || !meId() || outboxUser !== meId()) return posting;
    const me = meId();
    posting = (async () => {
      while (outbox.length && navigator.onLine && meId() === me) {
        const q = outbox[0];
        try {
          await post(q);
          toast(tr("Posted! It's on its way to {name} 📮", { name: nameOf(q.to_id) }));
        } catch (err) {
          if (isNetworkError(err)) break;
          toast(tr("Couldn't post it: ") + (err.message ?? err));
        }
        if (meId() !== me) break;
        outbox = outbox.filter((o) => o !== q);
        forgetUrls(q);
        await saveOutbox();
        render();
      }
    })().finally(() => {
      posting = null;
      clearTimeout(retryTimer);
      if (outbox.length && meId()) retryTimer = setTimeout(postWaiting, RETRY_MS);
    });
    return posting;
  }

  window.addEventListener("online", () => postWaiting());
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") postWaiting(); });

  /** "You've got mail" for postcards that landed while the app was open. */
  function announce() {
    const fresh = inbox().filter((c) => !announced.has(c.id));
    fresh.forEach((c) => announced.add(c.id));
    if (!loaded) return; // first load: the badge says enough
    const unread = fresh.filter((c) => !c.read_at);
    if (unread.length === 1) toast(tr("📬 A postcard from {name} just arrived!", { name: nameOf(unread[0].from_id) }));
    else if (unread.length > 1) toast(tr("📬 {n} postcards just arrived!", { n: unread.length }));
  }

  // ---------- mailbox ----------
  function render() {
    const unread = inbox().filter((c) => !c.read_at).length;
    $("mail-badge").textContent = unread;
    $("mail-badge").hidden = !unread;

    for (const b of $("mail-segs").querySelectorAll("[data-mseg]")) {
      b.setAttribute("aria-selected", String(b.dataset.mseg === seg));
      if (b.dataset.mseg === "inbox") b.textContent = unread ? `${tr("Inbox")} (${unread})` : tr("Inbox");
    }

    const showTransit = seg === "inbox" && inTransit > 0;
    $("mail-transit").hidden = !showTransit;
    if (showTransit) {
      const from = recipient()?.display_name ?? "someone";
      $("mail-transit-text").textContent = inTransit === 1
        ? tr("A postcard from {name} is somewhere in the post…", { name: from })
        : tr("{n} postcards from {name} are somewhere in the post…", { n: inTransit, name: from });
    }

    const list = seg === "inbox" ? inbox() : sent();
    $("mail-list").replaceChildren(...list.map(itemEl));
    $("mail-list").hidden = !list.length;
    $("mail-empty").hidden = !!list.length;
    $("mail-empty-icon").textContent = seg === "inbox" ? "📭" : "✉️";
    $("mail-empty-text").textContent = seg === "inbox"
      ? (meId() ? tr("Your mailbox is empty. Postcards from {name} land here.", { name: recipient()?.display_name ?? tr("your person") }) : "")
      : tr("You haven't posted anything yet. Tap Write a postcard.");
    $("mail-demo").hidden = !sb.isDemo || !meId();
  }

  function itemEl(c) {
    const isInbox = c.to_id === meId();
    const b = el("button", "mail-item");
    b.type = "button";
    const n = typeof c.id === "number" ? c.id : Number(c.id.slice(-4)) || 0; // waiting cards have a text key
    b.style.setProperty("--tilt", `${(((n * 37) % 7) - 3) * 0.6}deg`);

    const thumb = el("div", "mail-thumb");
    const card = cardEl(model(c), { frontOnly: true });
    thumb.append(card);
    loadImages(card);

    const meta = el("div", "mail-meta");
    if (isInbox) {
      if (!c.read_at) { b.classList.add("unread"); thumb.append(el("span", "mail-new", tr("New"))); }
      meta.append(el("b", "", tr("From {name}", { name: nameOf(c.from_id) })), el("span", "muted", tr("Arrived {date}", { date: fmtDate(c.delivers_at) })));
    } else if (c.waiting) {
      card.classList.add("in-transit");
      thumb.append(el("span", "pc-ribbon", tr("📮 Not posted yet")));
      meta.append(el("b", "", tr("To {name}", { name: nameOf(c.to_id) })), el("span", "muted", tr("Waiting for a connection")));
    } else if (!delivered(c)) {
      card.classList.add("in-transit");
      thumb.append(el("span", "pc-ribbon", tr("🚚 In the post")));
      meta.append(el("b", "", tr("To {name}", { name: nameOf(c.to_id) })), el("span", "muted", tr("Posted {when}", { when: since(c.sent_at) })));
    } else {
      meta.append(el("b", "", tr("To {name}", { name: nameOf(c.to_id) })),
        el("span", "muted", `${tr("Arrived {date}", { date: fmtDate(c.delivers_at) })} · ${c.read_at ? tr("read ✓") : tr("not opened yet|card")}`));
    }
    b.append(thumb, meta);
    b.addEventListener("click", () => openViewer(c));
    return b;
  }

  $("mail-segs").addEventListener("click", (e) => {
    const s = e.target.closest("[data-mseg]")?.dataset.mseg;
    if (!s || s === seg) return;
    seg = s;
    try { localStorage.setItem("duo-mail-seg", s); } catch {}
    render();
  });

  $("mail-demo").addEventListener("click", async () => {
    const n = await sb.demoDeliverMail?.();
    toast(n ? tr(n > 1 ? "Delivered {n} postcards (demo)" : "Delivered 1 postcard (demo)", { n }) : tr("Nothing in the post right now."));
    load();
  });

  // ---------- reading a postcard ----------
  function openViewer(c) {
    const card = cardEl(model(c));
    card.classList.add("flippable");
    card.setAttribute("role", "button");
    card.setAttribute("aria-label", tr("Flip the postcard"));
    card.addEventListener("click", () => card.classList.toggle("flipped"));
    $("pc-viewer-card").replaceChildren(card);
    loadImages(card);

    const isInbox = c.to_id === meId();
    const n = daysInPost(c);
    viewing = c.waiting ? c.id : null;
    $("pc-viewer-unsend").hidden = !c.waiting;
    $("pc-viewer-meta").textContent = c.waiting
      ? tr("To {name} · not posted yet: it goes in the post as soon as this phone is back online", { name: nameOf(c.to_id) })
      : isInbox
      ? tr(n > 1 ? "From {name} · posted {sent} · arrived {arrived} ({n} days in the post)" : "From {name} · posted {sent} · arrived {arrived} (1 day in the post)",
        { name: nameOf(c.from_id), sent: fmtDate(c.sent_at), arrived: fmtDate(c.delivers_at), n })
      : delivered(c)
        ? tr(n > 1 ? "To {name} · arrived {arrived} after {n} days" : "To {name} · arrived {arrived} after 1 day",
          { name: nameOf(c.to_id), arrived: fmtDate(c.delivers_at), n }) + " · " + (c.read_at ? tr("read ✓") : tr("not opened yet|card"))
        : tr("To {name} · posted {sent} · still in the post 🚚", { name: nameOf(c.to_id), sent: fmtDate(c.sent_at) });
    $("pc-viewer").showModal();
    if (isInbox && !c.read_at) markRead(c);
  }

  let viewing = null; // key of the waiting postcard open in the viewer
  $("pc-viewer-unsend").addEventListener("click", async () => {
    const q = outbox.find((o) => o.key === viewing);
    if (!q) return $("pc-viewer").close();
    if (posting && outbox[0] === q) return toast(tr("Too late, it's being posted right now."));
    if (!confirm(tr("Don't send this postcard? It will be thrown away."))) return;
    outbox = outbox.filter((o) => o !== q);
    forgetUrls(q);
    await saveOutbox();
    $("pc-viewer").close();
    render();
  });

  async function markRead(c) {
    c.read_at = new Date().toISOString();
    render();
    const { error } = await sb.rpc("mark_postcard_read", { card_id: c.id });
    if (error) { c.read_at = null; render(); }
  }

  $("pc-viewer-close").addEventListener("click", () => $("pc-viewer").close());
  $("pc-viewer").addEventListener("click", (e) => {
    if (e.target === $("pc-viewer") || e.target.classList.contains("viewer-body")) $("pc-viewer").close();
  });

  // ---------- writing a postcard ----------
  function lastCustom() {
    const c = { emoji: "", label: "", value: "", color: STAMP_COLORS[0], blob: null, img: null };
    try {
      const saved = JSON.parse(localStorage.getItem(CUSTOM_KEY) || "{}");
      for (const k of ["emoji", "label", "value", "color"]) if (typeof saved[k] === "string") c[k] = saved[k];
    } catch {}
    return c;
  }
  function saveCustom() {
    const { emoji, label, value, color } = draft.custom;
    try { localStorage.setItem(CUSTOM_KEY, JSON.stringify({ emoji, label, value, color })); } catch {}
  }

  const newDraft = () => ({
    side: "front",
    stamp: STAMPS[0].id,
    custom: lastCustom(),
    front: { blob: null, img: null, text: "", bg: FRONT_BG },
    back: { blob: null, img: null, text: "", bg: BACK_BG },
  });
  let previewCard = null;
  let fileFor = "side"; // the photo picker is shared: "side" or "stamp"

  /** What goes on the card: a preset id, or the home-made stamp */
  const draftStamp = () => draft.stamp === "custom" ? draft.custom : draft.stamp;
  const customIsBlank = () => { const c = draft.custom; return !c.img && !c.emoji.trim() && !c.label.trim() && !c.value.trim(); };
  const ownTile = () => customIsBlank() ? { emoji: "＋", label: tr("Your own"), color: draft.custom.color } : draft.custom;

  function discardDraft() {
    if (!draft) return;
    for (const s of [draft.front, draft.back, draft.custom]) if (s.img) URL.revokeObjectURL(s.img);
    draft = null;
  }
  const draftIsEmpty = () => !draft || [draft.front, draft.back].every((s) => !s.blob && !s.text.trim());

  $("mail-write").addEventListener("click", () => openCompose());

  function openCompose() {
    const to = recipient();
    if (!to) return toast(tr("There's nobody to send a postcard to yet."));
    draft ??= newDraft();
    $("pc-compose-title").textContent = tr("Postcard to {name}", { name: to.display_name });
    previewCard = cardEl({ ...draft, toName: to.display_name }, { hint: true });
    previewCard.classList.add("flippable");
    previewCard.classList.toggle("flipped", draft.side === "back");
    previewCard.addEventListener("click", (e) => {
      if (e.target.closest(".pc-frame")) return startCrop(); // tap the photo to move / zoom it
      stopCrop();
      setSide(draft.side === "front" ? "back" : "front");
    });
    gestures(previewCard, {
      active: (e) => {
        if (!e.target.closest(`.pc-${draft?.side} .pc-frame`)) return false;
        if (cropping) return true;
        if (e.pointerType === "mouse") { startCrop(); return true; } // a mouse can drag straight away
        return false;
      },
      onPan: (dx, dy) => {
        const f = cropFrame(), img = f?.querySelector("img"), c = draft?.[draft.side].crop;
        if (!img?.naturalWidth || !c) return;
        panCrop(c, dx, dy, img.naturalWidth, img.naturalHeight, f.clientWidth, f.clientHeight);
        cropStyle(img, c);
      },
      onZoom: (k) => {
        const c = draft?.[draft.side].crop;
        if (!c) return;
        zoomCrop(c, k);
        cropBar_.setZoom(c.z);
        restyle();
      },
    });
    stopCrop();
    $("pc-preview").replaceChildren(previewCard);
    renderStamps();
    renderSide();
    $("pc-compose").showModal();
  }

  // ---------- moving / zooming the photo on the side shown ----------
  let cropping = false;
  const cropFrame = () => previewCard?.querySelector(`.pc-${draft?.side} .pc-frame`);
  const restyle = () => { const f = cropFrame(), c = draft?.[draft.side].crop; if (f && c) cropStyle(f.querySelector("img"), c); };
  const cropBar_ = cropBar({
    onZoom: (z) => { const c = draft?.[draft.side].crop; if (c) { c.z = z; restyle(); } },
    onReset: () => { const c = draft?.[draft.side].crop; if (c) { Object.assign(c, newCrop()); cropBar_.setZoom(1); restyle(); } },
    onDone: () => stopCrop(),
  });
  $("pc-preview").after(cropBar_);
  function startCrop() {
    const c = draft?.[draft.side].crop;
    if (!c || !cropFrame()) return;
    cropping = true;
    previewCard.classList.add("cropping");
    cropBar_.setZoom(c.z);
    cropBar_.hidden = false;
  }
  function stopCrop() {
    cropping = false;
    previewCard?.classList.remove("cropping");
    cropBar_.hidden = true;
  }
  $("pc-photo-crop").addEventListener("click", () => (cropping ? stopCrop() : startCrop()));

  /** The side's photo as it shows in its frame on the card (the photo is cut to fit before posting). */
  async function framed(side, face) {
    if (!side.blob || isDefaultCrop(side.crop)) return side.blob;
    const f = previewCard?.querySelector(`.pc-${face} .pc-frame`);
    const aspect = f?.clientWidth && f.clientHeight ? f.clientWidth / f.clientHeight : 1.4;
    return (await bakeCrop(side.blob, side.crop, aspect)) ?? side.blob;
  }

  /** A picture from the Card maker becomes the front of the postcard being written (or of a new one). */
  async function useFront(blob) {
    if (!recipient()) return toast(tr("There's nobody to send a postcard to yet."));
    const { blob: small } = await compressImage(blob);
    draft ??= newDraft();
    const s = draft.front;
    if (s.img) URL.revokeObjectURL(s.img);
    s.blob = small;
    s.img = URL.createObjectURL(small);
    s.crop = newCrop();
    draft.side = "front";
    if ($("pc-compose").open) $("pc-compose").close();
    openCompose();
  }

  $("pc-maker").addEventListener("click", () => {
    $("pc-compose").close(); // keeps the draft
    openMaker?.();
  });

  function refreshPreview() {
    if (!previewCard || !draft) return;
    fillFront(previewCard.querySelector(".pc-front"), draft.front, { hint: true });
    fillBack(previewCard.querySelector(".pc-back"), draft.back,
      { stamp: draftStamp(), toName: recipient()?.display_name ?? "", hint: true });
  }

  function setSide(side) {
    stopCrop();
    draft.side = side;
    previewCard.classList.toggle("flipped", side === "back");
    renderSide();
  }

  function renderSide() {
    const s = draft[draft.side];
    for (const b of $("pc-sides").querySelectorAll("[data-side]")) {
      b.setAttribute("aria-selected", String(b.dataset.side === draft.side));
    }
    const ta = $("pc-text");
    ta.value = s.text;
    ta.maxLength = LIMITS[draft.side];
    ta.placeholder = draft.side === "front"
      ? tr("Big words for the front, or a caption for your photo…")
      : tr("Dear {name},", { name: recipient()?.display_name ?? tr("you") }) + "\n…";
    $("pc-photo").textContent = s.blob ? tr("📷 Change photo") : tr("📷 Add photo");
    $("pc-photo-remove").hidden = !s.blob;
    $("pc-photo-crop").hidden = !s.blob;
    $("pc-maker").hidden = draft.side !== "front";
    $("pc-swatches").replaceChildren(...SWATCHES.map((c) => {
      const b = el("button", "swatch");
      b.type = "button";
      b.style.setProperty("--sw", c);
      b.setAttribute("aria-label", `Background ${c}`);
      b.setAttribute("aria-pressed", String(c === s.bg));
      b.addEventListener("click", () => { s.bg = c; renderSide(); refreshPreview(); });
      return b;
    }));
  }

  function renderStamps() {
    const opt = (id, label, spec) => {
      const b = el("button", "stamp-opt");
      b.type = "button";
      b.setAttribute("aria-label", label);
      b.setAttribute("aria-pressed", String(id === draft.stamp));
      b.append(stampEl(spec));
      b.addEventListener("click", () => {
        draft.stamp = id;
        renderStamps();
        refreshPreview();
        if (draft.side !== "back") setSide("back"); // show where the stamp goes
      });
      return b;
    };
    $("pc-stamps").replaceChildren(opt("custom", tr("Make your own stamp"), ownTile()),
      ...STAMPS.map((st) => opt(st.id, tr("{name} stamp", { name: st.label }), st.id)));
    renderStampEditor();
  }

  function renderStampEditor() {
    const c = draft.custom;
    $("pc-stamp-edit").hidden = draft.stamp !== "custom";
    $("pc-st-emoji").value = c.emoji;
    $("pc-st-label").value = c.label;
    $("pc-st-value").value = c.value;
    $("pc-st-photo").textContent = c.img ? tr("🖼️ Change picture") : tr("🖼️ Use a picture");
    $("pc-st-photo-remove").hidden = !c.img;
    $("pc-st-colors").replaceChildren(...STAMP_COLORS.map((col) => {
      const b = el("button", "swatch");
      b.type = "button";
      b.style.setProperty("--sw", col);
      b.setAttribute("aria-label", `Stamp colour ${col}`);
      b.setAttribute("aria-pressed", String(col === c.color));
      b.addEventListener("click", () => { c.color = col; saveCustom(); renderStamps(); refreshPreview(); });
      return b;
    }));
  }

  // typing only refreshes the stamps, so the input keeps focus
  for (const [id, key] of [["pc-st-emoji", "emoji"], ["pc-st-label", "label"], ["pc-st-value", "value"]]) {
    $(id).addEventListener("input", (e) => {
      if (!draft) return;
      draft.custom[key] = e.target.value;
      saveCustom();
      $("pc-stamps").firstElementChild.replaceChildren(stampEl(ownTile()));
      refreshPreview();
    });
  }

  $("pc-st-photo").addEventListener("click", () => { fileFor = "stamp"; $("pc-file").click(); });
  $("pc-st-photo-remove").addEventListener("click", () => {
    const c = draft.custom;
    if (c.img) URL.revokeObjectURL(c.img);
    c.blob = c.img = null;
    renderStamps();
    refreshPreview();
  });

  $("pc-sides").addEventListener("click", (e) => {
    const side = e.target.closest("[data-side]")?.dataset.side;
    if (side && draft) setSide(side);
  });

  $("pc-text").addEventListener("input", (e) => {
    if (!draft) return;
    draft[draft.side].text = e.target.value;
    refreshPreview();
  });

  $("pc-photo").addEventListener("click", () => { fileFor = "side"; $("pc-file").click(); });
  $("pc-photo-remove").addEventListener("click", () => {
    const s = draft[draft.side];
    if (s.img) URL.revokeObjectURL(s.img);
    s.blob = s.img = null;
    s.crop = null;
    stopCrop();
    renderSide();
    refreshPreview();
  });
  $("pc-file").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !draft) return;
    if (file.type && !file.type.startsWith("image/")) return toast(tr("Please pick an image."));
    const forStamp = fileFor === "stamp";
    const s = forStamp ? draft.custom : draft[draft.side];
    try {
      const { blob } = await compressImage(file);
      if (s.img) URL.revokeObjectURL(s.img);
      s.blob = blob;
      s.img = URL.createObjectURL(blob);
      if (!forStamp) { s.crop = newCrop(); stopCrop(); }
      if (forStamp) renderStamps(); else renderSide();
      refreshPreview();
    } catch (err) {
      toast(err.message ?? tr("Couldn't read that image."));
    }
  });

  $("pc-cancel").addEventListener("click", () => $("pc-compose").close()); // keeps the draft
  $("pc-discard").addEventListener("click", () => {
    if (!draftIsEmpty() && !confirm(tr("Throw this postcard away?"))) return;
    discardDraft();
    $("pc-compose").close();
  });

  $("pc-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const to = recipient();
    if (!draft || !to) return;
    const { front, back } = draft;
    if (!front.blob && !front.text.trim()) {
      setSide("front");
      return toast(tr("The front is empty: add a photo or some words."));
    }
    const custom = draft.stamp === "custom" ? draft.custom : null;
    if (custom && customIsBlank()) {
      setSide("back");
      return toast(tr("Your stamp is blank: give it an emoji, some text or a picture."));
    }
    if (!confirm(tr("Post this to {name}?\nIt will take somewhere between 2 and 15 days to arrive, and once it's in the post you can't get it back.", { name: to.display_name }))) return;

    let frontBlob, backBlob;
    try {
      [frontBlob, backBlob] = await Promise.all([framed(front, "front"), framed(back, "back")]);
    } catch {
      [frontBlob, backBlob] = [front.blob, back.blob];
    }
    const q = {
      key: `q${Date.now()}`,
      queued_at: new Date().toISOString(),
      to_id: to.user_id,
      stamp: draft.stamp,
      custom: custom && {
        emoji: custom.emoji.trim() || null, label: custom.label.trim() || null,
        value: custom.value.trim() || null, color: custom.color, blob: custom.blob,
      },
      front: { blob: frontBlob, text: front.text.trim() || null, bg: front.bg },
      back: { blob: backBlob, text: back.text.trim() || null, bg: back.bg },
    };
    const done = (msg) => {
      discardDraft();
      $("pc-compose").close();
      seg = "sent";
      render();
      toast(msg);
    };
    /** Offline (or the connection dropped): keep it on the phone and post it later. */
    const keep = async () => {
      outbox.push(q);
      await saveOutbox();
      done(navigator.onLine && outbox.length > 1
        ? tr("It goes in the post right after the postcards still waiting 📮")
        : tr("No connection: it's saved on this phone and goes in the post as soon as you're back online 📮"));
      if (navigator.onLine && outbox.length > 1) postWaiting();
      else { clearTimeout(retryTimer); retryTimer = setTimeout(postWaiting, RETRY_MS); }
    };
    if (!navigator.onLine || outbox.length) return keep(); // behind the ones already waiting

    const btn = $("pc-send");
    btn.disabled = true;
    btn.textContent = tr("Posting…");
    try {
      await post(q);
      done(tr("Posted! It's on its way to {name} 📮", { name: to.display_name }));
    } catch (err) {
      if (isNetworkError(err)) await keep();
      else toast(tr("Couldn't post it: ") + (err.message ?? err));
    } finally {
      btn.disabled = false;
      btn.textContent = tr("Post it 📮");
    }
  });

  return { start, stop, load, onShow: render, useFront };
}
