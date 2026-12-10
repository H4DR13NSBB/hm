// =============================================================================
// Moving and zooming a photo inside its frame (Card maker, postcards).
// A crop is { x, y, z }: x / y pick which part of the photo stays in view
// (0 = left / top edge, 1 = right / bottom edge), z zooms in (1 = just fills the frame).
// The point at x / y of the photo stays at x / y of the frame, whatever the zoom,
// so the canvas (cardmaker.js) and CSS (object-position + scale) agree.
// =============================================================================
import { tr } from "./i18n.js";

export const MAX_ZOOM = 5;
export const newCrop = () => ({ x: 0.5, y: 0.5, z: 1 });
export const isDefaultCrop = (c) => !c || (Math.abs(c.x - 0.5) < 1e-3 && Math.abs(c.y - 0.5) < 1e-3 && Math.abs(c.z - 1) < 1e-3);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** A saved crop, checked. */
export function readCrop(c) {
  const ok = (v) => typeof v === "number" && Number.isFinite(v);
  return c && ok(c.x) && ok(c.y) && ok(c.z)
    ? { x: clamp(c.x, 0, 1), y: clamp(c.y, 0, 1), z: clamp(c.z, 1, MAX_ZOOM) }
    : newCrop();
}

/** Scale and source rectangle that show `crop` of a pw × ph photo in a w × h frame. */
export function cropRect(pw, ph, w, h, crop) {
  const c = crop ?? newCrop();
  const s = Math.max(w / pw, h / ph) * c.z;
  const sw = w / s, sh = h / s;
  return { s, sx: (pw - sw) * c.x, sy: (ph - sh) * c.y, sw, sh };
}

/** Slide the photo by dx / dy (frame units: the same units as w / h). */
export function panCrop(crop, dx, dy, pw, ph, w, h) {
  const { s, sw, sh } = cropRect(pw, ph, w, h, crop);
  if (pw - sw > 0.5) crop.x = clamp(crop.x - dx / s / (pw - sw), 0, 1);
  if (ph - sh > 0.5) crop.y = clamp(crop.y - dy / s / (ph - sh), 0, 1);
}

export function zoomCrop(crop, factor) {
  crop.z = clamp(crop.z * factor, 1, MAX_ZOOM);
}

/** The CSS for an <img> (object-fit: cover, in a frame with overflow: hidden) showing `crop`. */
export function cropStyle(img, crop) {
  const c = crop ?? newCrop();
  const pos = `${(c.x * 100).toFixed(2)}% ${(c.y * 100).toFixed(2)}%`;
  img.style.objectPosition = pos;
  img.style.transformOrigin = pos;
  img.style.transform = c.z > 1.001 ? `scale(${c.z})` : "";
}

/**
 * Drag with one finger / the mouse, pinch with two, or use the wheel.
 * onPan(dx, dy) in CSS pixels, onZoom(factor). active() says whether to react.
 * Returns a function that stops listening. After a drag, the click that browsers fire
 * on release is swallowed, so it doesn't count as a tap.
 */
export function gestures(target, { active = () => true, onStart, onPan, onZoom, onEnd }) {
  const pts = new Map();
  let last = null; // { x, y, d }: midpoint and spread of the fingers at the last move
  let travel = 0, swallow = false;
  const state = () => {
    const p = [...pts.values()];
    const x = p.reduce((a, q) => a + q.x, 0) / p.length, y = p.reduce((a, q) => a + q.y, 0) / p.length;
    const d = p.length > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0;
    return { x, y, d };
  };
  const down = (e) => {
    if (!active(e)) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    try { target.setPointerCapture(e.pointerId); } catch {}
    if (!pts.size) { travel = 0; onStart?.(e); }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    last = state();
  };
  const move = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const now = state();
    if (last) {
      travel += Math.abs(now.x - last.x) + Math.abs(now.y - last.y);
      onPan?.(now.x - last.x, now.y - last.y);
      if (now.d && last.d) onZoom?.(now.d / last.d);
    }
    last = now;
  };
  const up = (e) => {
    if (!pts.delete(e.pointerId)) return;
    last = pts.size ? state() : null;
    if (!pts.size) {
      if (travel > 6) { swallow = true; setTimeout(() => { swallow = false; }, 300); }
      onEnd?.();
    }
  };
  const click = (e) => { if (swallow) { swallow = false; e.stopImmediatePropagation(); e.preventDefault(); } };
  const wheel = (e) => {
    if (!active(e)) return;
    e.preventDefault();
    onZoom?.(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015)));
    onEnd?.();
  };
  target.addEventListener("pointerdown", down);
  target.addEventListener("pointermove", move);
  target.addEventListener("pointerup", up);
  target.addEventListener("pointercancel", up);
  target.addEventListener("wheel", wheel, { passive: false });
  target.addEventListener("click", click, true);
  return () => {
    target.removeEventListener("click", click, true);
    target.removeEventListener("pointerdown", down);
    target.removeEventListener("pointermove", move);
    target.removeEventListener("pointerup", up);
    target.removeEventListener("pointercancel", up);
    target.removeEventListener("wheel", wheel);
  };
}

/** The bar under a card while a photo is being moved: zoom slider, Reset, Done. */
export function cropBar({ onZoom, onReset, onDone }) {
  const bar = document.createElement("div");
  bar.className = "crop-bar";
  bar.hidden = true;
  const hint = document.createElement("p");
  hint.className = "muted small-note crop-hint";
  hint.textContent = tr("Drag the photo to move it. Pinch, scroll or use the slider to zoom.");
  const row = document.createElement("div");
  row.className = "crop-row";
  const zoom = document.createElement("input");
  zoom.type = "range";
  zoom.min = "1";
  zoom.max = String(MAX_ZOOM);
  zoom.step = "0.01";
  zoom.setAttribute("aria-label", tr("Zoom"));
  zoom.addEventListener("input", () => onZoom(Number(zoom.value)));
  const reset = document.createElement("button");
  reset.type = "button";
  reset.className = "ghost small";
  reset.textContent = tr("Reset|crop");
  reset.addEventListener("click", onReset);
  const done = document.createElement("button");
  done.type = "button";
  done.className = "small primary";
  done.textContent = tr("Done|crop");
  done.addEventListener("click", onDone);
  row.append(el("span", "crop-icon", "🔍"), zoom, reset, done);
  bar.append(hint, row);
  return Object.assign(bar, { setZoom: (z) => { zoom.value = String(z); } });
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  e.className = cls;
  e.textContent = text;
  return e;
}

/** Bake `crop` into the picture: what the frame (aspect w / h) shows, as a JPEG. */
export async function bakeCrop(blob, crop, aspect, maxSide = 1600) {
  const src = await createImageBitmap(blob);
  const ph = src.height, pw = src.width;
  const r = cropRect(pw, ph, aspect, 1, crop);
  const k = Math.min(1, maxSide / Math.max(r.sw, r.sh));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(r.sw * k));
  c.height = Math.max(1, Math.round(r.sh * k));
  const ctx = c.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, r.sx, r.sy, r.sw, r.sh, 0, 0, c.width, c.height);
  src.close?.();
  return new Promise((res) => c.toBlob(res, "image/jpeg", 0.88));
}
