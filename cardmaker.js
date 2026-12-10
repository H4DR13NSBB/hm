// =============================================================================
// Card maker (dock drawer, and "✨ Card maker" on the front of a postcard in
// Mail): pick an era, fill in its fields, add photos, and get a print-ready
// postcard front.
//  - 1930s "Big letters": linen card, the place name in giant letters with a
//    photo inside them, "Greetings from" in red script. The letters can arch,
//    wave, sit flat, climb on a diagonal or overlap, on 1 line or 2; behind
//    them a sky, or a photo of the place printed the 1930s way.
//  - 1970s "Photochrome": one photo with forced, saturated film colours, a
//    scalloped white mat and a script caption.
//  - 2000s "Multi-view": up to 6 photos in a grid, the place name stacked down
//    the side on a coloured frame.
// Everything is drawn on a canvas at 1750 × 1250 px (A6 at about 300 dpi, the
// same 1.4 shape as the postcards in Mail). Save it as a JPEG to print, print
// it at real size to cut out, or put it on the front of a Duo postcard.
// The draft (fields and photos) is kept on the phone until you clear it.
// =============================================================================

import { tr } from "./i18n.js";
import { kvGet, kvSet } from "./offline.js";
import { cropRect, gestures, panCrop, zoomCrop, newCrop, readCrop, cropBar } from "./crop.js";

const $ = (id) => document.getElementById(id);
export const W = 1750, H = 1250;
const MAX_SIDE = 1800;       // px, photos are scaled down to this when added
const MAX_PHOTOS = 12;
const FONT_CSS = "https://fonts.googleapis.com/css2?family=Anton&family=Bowlby+One&family=Lobster&family=Yellowtail&display=swap";
const F = {
  block: '"Bowlby One", "Arial Black", Impact, sans-serif',
  script: 'Lobster, "Brush Script MT", cursive',
  retro: 'Yellowtail, "Brush Script MT", cursive',
  tall: 'Anton, Impact, "Arial Narrow", sans-serif',
};

const SKIES = {
  blue:   ["#3f8fcf", "#9fd0ea", "#e9f2dc"],
  sunset: ["#e2603f", "#f6a85b", "#fbe3a6"],
  mint:   ["#2f9c8f", "#8fd6c2", "#eef3d6"],
};
const FRAMES00 = { red: "#c8102e", blue: "#1f4e9c", green: "#1d7a46", black: "#1c1b1a" }; // cards saved before the colour picker
// 2000s background quick picks: [name, colours]
const PRESETS00 = [
  ["Red", ["#c8102e"]], ["Blue", ["#1f4e9c"]], ["Green", ["#1d7a46"]], ["Black", ["#1c1b1a"]],
  ["Sunset", ["#ff5f6d", "#ffc371"]], ["Ocean", ["#1a6dd6", "#5fd3f3"]], ["Y2K", ["#ff2fb9", "#7b2ff7", "#2b6bff"]],
  ["Lime", ["#2f9e44", "#c6f04a"]], ["Candy", ["#ff9ad5", "#ffd86b", "#7ee8fa"]],
];
const INK_YELLOW = "#ffd83d", INK_DARK = "#1c1b2e";
const INKS00 = [["Yellow", INK_YELLOW], ["White", "#ffffff"], ["Dark", INK_DARK], ["Red", "#c8102e"], ["Pink", "#ff4fb8"], ["Sky", "#5fd3f3"]];
const DIRS00 = [["down", "Top to bottom"], ["across", "Left to right"], ["diagonal", "Diagonal"], ["radial", "From the centre"]];
const luma = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
};
function hexToHsv(hex) {
  const n = parseInt((hex || "#000000").slice(1), 16);
  const r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, max ? d / max : 0, max];
}
function hsvToHex(h, s, v) {
  const f = (k0) => { const k = (k0 + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return "#" + [f(5), f(3), f(1)].map((x) => Math.round(x * 255).toString(16).padStart(2, "0")).join("");
}
const colours00 = (st) => (st.colors00?.length ? st.colors00 : [FRAMES00[st.frame00] ?? FRAMES00.red]).slice(0, 3);
const PATCH = ["#ec9fb6", "#9fd8c8", "#f3d873", "#59b3b5", "#c9b65c", "#f4b47e", "#a8c98a", "#e7e1a8"];

export const ERAS = [
  { id: "1930", label: "1930s", name: "Big letters",
    blurb: "A linen card: the place in giant letters with your photos inside them." },
  { id: "1970", label: "1970s", name: "Photochrome",
    blurb: "One photo in the loud colours of 70s film, with a caption." },
  { id: "2000", label: "2000s", name: "Multi-view",
    blurb: "Up to 6 photos in a grid, with the name of the place down the side." },
];

const DEFAULTS = {
  era: "1930",
  greeting: "Greetings from", place: "", tagline: "", sky: "blue", // sky "photo": the background photo
  layout30: "arch", lines30: "1",
  caption: "", credit: "", frame70: "patch",
  region: "", colors00: ["#c8102e"], grad00: "down", ink00: "", numbers: false, // ink00 "": yellow, or dark on a light background
  seed: 1,
};
const fresh = () => ({ ...DEFAULTS, colors00: [...DEFAULTS.colors00] }); // its own colour list, never the defaults'
// shown in the preview while a required field is still empty
const FALLBACK = { place: "Switzerland", caption: "Lake Geneva, Switzerland" };

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvas(w, h) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

// full-size scratch canvases, reused between renders (phones run out of canvas memory otherwise)
const pool = new Map();
function layer(name) {
  let c = pool.get(name);
  if (!c) pool.set(name, (c = canvas(W, H)));
  const ctx = c.getContext("2d", { willReadFrequently: name === "photos" });
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";
  ctx.clearRect(0, 0, W, H);
  return [c, ctx];
}

function rr(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** Draw `src` so it fills the box, cropped; crop = { x, y, z } (see crop.js), x / y: which part stays, z: zoom. */
function cover(ctx, src, x, y, w, h, crop) {
  const r = cropRect(src.width, src.height, w, h, crop);
  ctx.drawImage(src, r.sx, r.sy, r.sw, r.sh, x, y, w, h);
}

// where each photo landed on the last card drawn, for moving it with a finger: { x, y, w, h, i, dx }
let hits = [];
const hit = (x, y, w, h, i, dx = 0) => hits.push({ x, y, w, h, i, dx });
const cropOf = (pic) => pic.crop ?? newCrop();

/** Same shape as `mask`, filled with one colour. */
function tint(name, mask, color) {
  const [c, ctx] = layer(name);
  ctx.drawImage(mask, 0, 0);
  ctx.globalCompositeOperation = "source-in";
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, W, H);
  return c;
}

/** `mask` grown by r px all round, in one colour (a round outline for any shape). */
function dilate(name, mask, color, r) {
  const t = tint("tint", mask, color); // only needed until it's spread out below, so one scratch layer serves all
  const [c, ctx] = layer(name);
  const steps = Math.max(12, Math.round(r * 1.6));
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    ctx.drawImage(t, Math.cos(a) * r, Math.sin(a) * r);
  }
  ctx.drawImage(t, 0, 0);
  return c;
}

/** Run fn(data, rand) over the pixels of a box of a canvas. */
function filterBox(ctx, x, y, w, h, fn, seed = 7) {
  x = Math.max(0, Math.floor(x)); y = Math.max(0, Math.floor(y));
  w = Math.min(W - x, Math.ceil(w)); h = Math.min(H - y, Math.ceil(h));
  if (w <= 0 || h <= 0) return;
  const img = ctx.getImageData(x, y, w, h);
  fn(img.data, mulberry(seed));
  ctx.putImageData(img, x, y);
}

// --- the looks. Uint8ClampedArray rounds and clamps on its own ---

/** 1930s: hand-tinted printing. Flat, warm, a little posterised. */
function handTinted(d) {
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3]) continue;
    let r = d[i], g = d[i + 1], b = d[i + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    r = l + (r - l) * 1.4; g = l + (g - l) * 1.4; b = l + (b - l) * 1.4;
    r = 128 + (r - 128) * 0.82 + 22; g = 128 + (g - 128) * 0.82 + 16; b = 128 + (b - 128) * 0.82 + 2;
    d[i] = r * 0.65 + Math.round(r / 36) * 36 * 0.35;
    d[i + 1] = g * 0.65 + Math.round(g / 36) * 36 * 0.35;
    d[i + 2] = b * 0.65 + Math.round(b / 36) * 36 * 0.35;
  }
}

/** 1970s photochrome: forced, very saturated colours (cyan skies, hot reds), purple shadows, creamy highlights, grainy. */
function photochrome(d, rand) {
  for (let i = 0; i < d.length; i += 4) {
    let r = d[i], g = d[i + 1], b = d[i + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    r = l + (r - l) * 2; g = l + (g - l) * 2; b = l + (b - l) * 2;
    if (b > r) { g += (b - g) * 0.28; r -= (b - r) * 0.18; }          // blues go cyan
    if (r > g && r > b) r += (r - Math.max(g, b)) * 0.25;              // reds and oranges glow
    if (g > r && g > b) { b += (g - b) * 0.2; r -= 10; }               // greens go teal
    const t = Math.min(1, Math.max(0, l / 255));
    const ws = (1 - t) ** 3 * 0.42, wh = t ** 4 * 0.28;
    r += (44 - r) * ws + (255 - r) * wh;
    g += (24 - g) * ws + (238 - g) * wh;
    b += (64 - b) * ws + (200 - b) * wh;
    const n = (rand() - 0.5) * 20;
    d[i] = 10 + r * 0.94 + n;
    d[i + 1] = 7 + g * 0.94 + n;
    d[i + 2] = 12 + b * 0.92 + n;
  }
}

/** Soft focus that works everywhere (Safari's canvas has no blur filter on older iPhones): draw small, scale back up. */
function coverSoft(ctx, src, x, y, w, h, crop, softness = 0.4) {
  const t = canvas(Math.max(1, Math.round(w * softness)), Math.max(1, Math.round(h * softness)));
  const tctx = t.getContext("2d");
  tctx.imageSmoothingQuality = "high";
  cover(tctx, src, 0, 0, t.width, t.height, crop);
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(t, x, y, w, h);
  ctx.restore();
}

/** 2000s: crisp digital, a bit punchy. */
function digital(d) {
  for (let i = 0; i < d.length; i += 4) {
    let r = d[i], g = d[i + 1], b = d[i + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    r = l + (r - l) * 1.2; g = l + (g - l) * 1.2; b = l + (b - l) * 1.2;
    d[i] = 128 + (r - 128) * 1.08 + 3;
    d[i + 1] = 128 + (g - 128) * 1.08 + 2;
    d[i + 2] = 128 + (b - 128) * 1.08;
  }
}

let linen = null;
function linenPattern(ctx) {
  if (!linen) {
    const n = 192, c = canvas(n, n), x = c.getContext("2d");
    const img = x.createImageData(n, n), d = img.data, rand = mulberry(42);
    const rows = Array.from({ length: n }, () => rand() * 2 - 1);
    const cols = Array.from({ length: n }, () => rand() * 2 - 1);
    for (let y = 0; y < n; y++) for (let xx = 0; xx < n; xx++) {
      const weave = ((xx >> 1) + (y >> 1)) % 2 ? 3 : -3;
      const v = 236 + rows[y] * 11 + cols[xx] * 11 + weave + (rand() - 0.5) * 8;
      const i = (y * n + xx) * 4;
      d[i] = v; d[i + 1] = v - 2; d[i + 2] = v - 8; d[i + 3] = 255;
    }
    x.putImageData(img, 0, 0);
    linen = c;
  }
  return ctx.createPattern(linen, "repeat");
}

function age(ctx, strength) {
  const g = ctx.createRadialGradient(W / 2, H / 2, H * 0.35, W / 2, H / 2, W * 0.72);
  g.addColorStop(0, "rgba(255,255,255,0)");
  g.addColorStop(1, `rgba(150,110,50,${strength})`);
  ctx.save();
  ctx.globalCompositeOperation = "multiply";
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
}

/** Fit a single line of text: the largest size (up to max) that keeps it within maxW. */
function fitFont(ctx, text, family, max, maxW, weight = "") {
  let size = max;
  ctx.font = `${weight} ${size}px ${family}`;
  const w = ctx.measureText(text).width;
  if (w > maxW) size = Math.max(10, Math.floor(size * maxW / w));
  ctx.font = `${weight} ${size}px ${family}`;
  return size;
}

// Stand-in pictures, so the preview already looks like a postcard before any photo is added
const demos = new Map();
const DEMO_SCENES = [
  ["#5fa8dc", "#cfe8f3", "#5d7f63", "#88a86a", "#3f7fb0"],
  ["#f08a4b", "#fcd59a", "#7d5a6c", "#b1786e", "#d36d4e"],
  ["#4bb3c7", "#d8f0ea", "#4f7a5a", "#9cbf74", "#2f8fa8"],
  ["#8a7fd6", "#f2d2e6", "#5a5a86", "#9c8bb7", "#6a63b0"],
];
export function demoPhoto(i) {
  const k = i % DEMO_SCENES.length;
  if (demos.has(k)) return demos.get(k);
  const [skyT, skyB, far, near, water] = DEMO_SCENES[k];
  const c = canvas(900, 640), x = c.getContext("2d"), rand = mulberry(k + 3);
  let g = x.createLinearGradient(0, 0, 0, 400);
  g.addColorStop(0, skyT); g.addColorStop(1, skyB);
  x.fillStyle = g; x.fillRect(0, 0, 900, 640);
  x.fillStyle = "rgba(255,250,230,.9)";
  x.beginPath(); x.arc(160 + k * 170, 120, 46, 0, Math.PI * 2); x.fill();
  const ridge = (base, amp, color) => {
    x.fillStyle = color; x.beginPath(); x.moveTo(0, 640);
    for (let xx = 0; xx <= 900; xx += 30) x.lineTo(xx, base - Math.abs(Math.sin(xx / 140 + k + rand())) * amp);
    x.lineTo(900, 640); x.fill();
  };
  ridge(380, 190, far);
  ridge(470, 110, near);
  g = x.createLinearGradient(0, 470, 0, 640);
  g.addColorStop(0, water); g.addColorStop(1, skyB);
  x.fillStyle = g; x.fillRect(0, 500, 900, 140);
  demos.set(k, c);
  return c;
}

// ---------------------------------------------------------------------------
// The three eras. Each draws the whole card on ctx (W × H).
// pics: canvases (the photos, or stand-ins). st: the fields.
// ---------------------------------------------------------------------------
// 1930s letter shapes: [value, label]
export const LAYOUTS30 = [["arch", "Arch"], ["wave", "Wave"], ["flat", "Flat"], ["diagonal", "Diagonal"], ["overlap", "Overlap"]];
const BASE = 400; // the big letters are measured at this size, then stretched to fill the space

/** The place on two lines, split at the space that makes them most even. */
function splitLines(text) {
  const words = text.split(" ").filter(Boolean);
  if (words.length < 2) return [words.join(" ")];
  let best = null;
  for (let k = 1; k < words.length; k++) {
    const a = words.slice(0, k).join(" "), b = words.slice(k).join(" ");
    const score = Math.max([...a].length, [...b].length);
    if (!best || score < best[0]) best = [score, [a, b]];
  }
  return best[1];
}

/** The box (on the card) around a letter drawn with matrix m, accents and outline included. */
function letterBox(m, gw, capH) {
  const [a, b, c, d, e, f] = m;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const u of [-10, gw + 10]) for (const v of [-capH * 1.32, capH * 0.06]) {
    const X = a * u + c * v + e, Y = b * u + d * v + f;
    x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * One line of big letters in the band x0..x1, yTop..yBot. Each letter gets a canvas matrix m that
 * draws its glyph (at BASE px, baseline at 0) in place. align: -1 left … 1 right, within the room left over.
 */
function layoutLine(chars, widths, capH, x0, x1, yTop, yBot, mode, rand, align = 0) {
  const n = chars.length, bandH = yBot - yTop;
  const sumW = widths.reduce((a, b) => a + b, 0), avgW = sumW / n;
  const over = mode === "overlap" ? 0.2 * avgW : 0;      // how far each letter slides over the last (base px)
  const gapPx = mode === "overlap" ? 0 : 8;
  const slope = mode === "diagonal" ? Math.min(0.2, (bandH * 0.4) / (x1 - x0)) : 0; // climbs this much per px across (gentler on 2 lines)
  const amp = mode === "wave" ? bandH * 0.075 : 0;        // how far the wave goes up and down
  const jit = mode === "overlap" ? bandH * 0.05 : 0;      // letters a little up and down
  const arc = mode === "arch" ? 0.2 : 0;                  // letters at the ends this much shorter
  let sx = (x1 - x0 - gapPx * (n - 1)) / Math.max(1, sumW - over * (n - 1)), sy = 0;
  const wordW = () => (sumW - over * (n - 1)) * sx + gapPx * (n - 1);
  for (let k = 0; k < 8; k++) { // a slope eats height: narrow the word until the letters are at least about square
    sy = (bandH - slope * wordW() - 2 * amp - jit) / capH;
    if (sy >= sx * 0.9) break;
    sx *= 0.9;
  }
  sx = Math.min(sx, sy * 1.25);
  sy = Math.min(sy, sx * 2.8);
  const totalW = wordW(), gap = gapPx - over * sx;
  const used = capH * sy + slope * totalW + 2 * amp + jit;
  const base0 = yBot - (bandH - used) * 0.45 - amp; // short words would sit low: keep them in the middle
  const xs = x0 + (x1 - x0 - totalW) * (0.5 + align * 0.4);
  const out = [];
  let x = xs;
  chars.forEach((ch, i) => {
    const w = widths[i] * sx;
    if (ch !== " ") {
      let syi = sy * (1 - arc * (1 - Math.sin(Math.PI * (i + 0.5) / n))), base = base0, shear = 0, rot = 0;
      if (mode === "wave") {
        const ph = (2 * Math.PI * (x + w / 2 - xs)) / totalW;
        shear = (-amp * 2 * Math.PI / totalW) * Math.cos(ph); // follow the slope of the wave
        base = base0 - amp * Math.sin(ph) - shear * w / 2;
      } else if (mode === "diagonal") {
        shear = -slope;
        base = base0 - slope * (x - xs);
      } else if (mode === "overlap") {
        rot = (rand() - 0.5) * 0.16;
        syi *= 1 - rand() * 0.08;
        base -= rand() * jit;
      }
      const cos = Math.cos(rot), sin = Math.sin(rot);
      const m = [sx * cos, sx * sin + shear * sx, -syi * sin, syi * cos, x + (w / 2) * (1 - cos), base - (w / 2) * sin];
      out.push({ ch, m, gw: widths[i], ...letterBox(m, widths[i], capH) });
    }
    x += w + gap;
  });
  return out;
}

const unionBox = (bs) => {
  const x = Math.min(...bs.map((b) => b.x)), y = Math.min(...bs.map((b) => b.y));
  return { x, y, w: Math.max(...bs.map((b) => b.x + b.w)) - x, h: Math.max(...bs.map((b) => b.y + b.h)) - y };
};

/** Draws a set of big letters on ctx: deep shadow, navy outline, cream inline, photos inside. */
function drawLetters(ctx, group, pics, capH, all) {
  const [mask, mctx] = layer("mask");
  mctx.fillStyle = "#fff";
  mctx.font = `${BASE}px ${F.block}`;
  for (const b of group) { mctx.setTransform(...b.m); mctx.fillText(b.ch, 0, 0); }
  mctx.setTransform(1, 0, 0, 1, 0, 0);

  // photos inside the letters: one photo runs through the whole word, several go one per letter
  const [photos, pctx] = layer("photos");
  if (pics.length === 1) cover(pctx, pics[0], all.x, all.y, all.w, all.h, cropOf(pics[0]));
  else {
    // a photo used again further along shows another part of itself
    const FX = [0, -0.3, 0.3, -0.15, 0.15];
    for (const b of group) {
      const pic = pics[b.i % pics.length], c = cropOf(pic), dx = FX[Math.floor(b.i / pics.length) % 5];
      pctx.save();
      pctx.setTransform(...b.m);
      pctx.beginPath(); pctx.rect(-10, -capH * 1.32, b.gw + 20, capH * 1.38); pctx.clip();
      pctx.setTransform(1, 0, 0, 1, 0, 0);
      cover(pctx, pic, b.x, b.y, b.w, b.h, { ...c, x: Math.min(1, Math.max(0, c.x + dx)) });
      pctx.restore();
      hit(b.x, b.y, b.w, b.h, b.i % pics.length, dx);
    }
  }
  const u = unionBox(group);
  filterBox(pctx, u.x - 10, u.y - 10, u.w + 20, u.h + 20, handTinted);
  // a touch of shade at the foot of each letter, like the printed originals
  for (const b of group) {
    pctx.setTransform(...b.m);
    const shade = pctx.createLinearGradient(0, -capH * 0.45, 0, 0);
    shade.addColorStop(0, "rgba(20,30,60,0)"); shade.addColorStop(1, "rgba(20,30,60,.28)");
    pctx.fillStyle = shade;
    pctx.fillRect(-10, -capH * 1.32, b.gw + 20, capH * 1.38);
  }
  pctx.setTransform(1, 0, 0, 1, 0, 0);
  pctx.globalCompositeOperation = "destination-in";
  pctx.drawImage(mask, 0, 0);

  const outline = dilate("outline", mask, "#1d2a4c", 15);
  const deep = tint("deep", outline, "#0e1630");
  for (let k = 22; k >= 1; k -= 1.5) ctx.drawImage(deep, k * 0.55, k);
  ctx.drawImage(outline, 0, 0);
  ctx.drawImage(dilate("inline", mask, "#fbf6e8", 5), 0, 0);
  ctx.drawImage(photos, 0, 0);
}

/**
 * A photo made to look like the printed scenery of a 1930s linen card: soft, posterised,
 * very saturated, navy shadows, creamy highlights and inked edges. Kept until the crop changes.
 */
function vintageScene(src, w, h, crop) {
  const key = `${w}x${h}:${crop.x},${crop.y},${crop.z}`;
  if (src.vintage?.key === key) return src.vintage.c;
  const sw = Math.round(w * 0.45), sh = Math.round(h * 0.45);
  const c = canvas(sw, sh), x = c.getContext("2d", { willReadFrequently: true });
  x.imageSmoothingQuality = "high";
  cover(x, src, 0, 0, sw, sh, crop);
  const img = x.getImageData(0, 0, sw, sh), d = img.data;
  const L = new Float32Array(sw * sh);
  for (let p = 0; p < L.length; p++) L[p] = 0.299 * d[p * 4] + 0.587 * d[p * 4 + 1] + 0.114 * d[p * 4 + 2];
  const cl = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
  const Q = 42; // posterise step
  for (let yy = 0; yy < sh; yy++) for (let xx = 0; xx < sw; xx++) {
    const p = yy * sw + xx, i = p * 4, l = L[p], t = l / 255;
    const gx = L[yy * sw + Math.min(xx + 1, sw - 1)] - L[yy * sw + Math.max(xx - 1, 0)];
    const gy = L[Math.min(yy + 1, sh - 1) * sw + xx] - L[Math.max(yy - 1, 0) * sw + xx];
    let r = cl(l + (d[i] - l) * 1.25), g = cl(l + (d[i + 1] - l) * 1.25), b = cl(l + (d[i + 2] - l) * 1.25);
    if (b > r) g += (b - g) * 0.12;            // skies a touch towards turquoise
    if (r > b) r += (r - b) * 0.15;            // warm things warmer
    r = r * 0.3 + Math.round(r / Q) * Q * 0.7;
    g = g * 0.3 + Math.round(g / Q) * Q * 0.7;
    b = b * 0.3 + Math.round(b / Q) * Q * 0.7;
    const ws = (1 - t) ** 2 * 0.3, wh = t ** 3 * 0.3;
    r += (60 - r) * ws + (255 - r) * wh;
    g += (78 - g) * ws + (240 - g) * wh;
    b += (128 - b) * ws + (200 - b) * wh;
    const ink = Math.min(1, Math.max(0, (Math.hypot(gx, gy) - 26) / 90)) * 0.4;
    r += (70 - r) * ink; g += (62 - g) * ink; b += (84 - b) * ink;
    // faded like old printing ink: lifted towards the cream of the card, so the letters stand out
    const FADE = 0.22;
    d[i] = r + (246 - r) * FADE;
    d[i + 1] = g + (236 - g) * FADE;
    d[i + 2] = b + (212 - b) * FADE;
  }
  x.putImageData(img, 0, 0);
  src.vintage = { key, c };
  return c;
}

function render1930(ctx, st, pics, bg) {
  const B = 46;
  ctx.fillStyle = "#f3ead3";
  ctx.fillRect(0, 0, W, H);

  ctx.save();
  rr(ctx, B, B, W - 2 * B, H - 2 * B, 20);
  ctx.clip();
  if (st.sky === "photo") {
    // a photo of the place, printed the 1930s way (a stand-in until one is picked)
    const src = bg ?? demoPhoto(2);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(vintageScene(src, W - 2 * B, H - 2 * B, cropOf(src)), B, B, W - 2 * B, H - 2 * B);
    if (bg) hit(B, B, W - 2 * B, H - 2 * B, -1);
  } else {
    // sky with soft clouds
    const [s0, s1, s2] = SKIES[st.sky] ?? SKIES.blue;
    const g = ctx.createLinearGradient(0, B, 0, H - B);
    g.addColorStop(0, s0); g.addColorStop(0.55, s1); g.addColorStop(1, s2);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    const rand = mulberry(st.seed);
    for (let i = 0; i < 9; i++) {
      const cx = B + rand() * (W - 2 * B), cy = B + 60 + rand() * H * 0.55, r = 80 + rand() * 130;
      for (let j = 0; j < 4; j++) {
        const px = cx + (j - 1.5) * r * 0.6, py = cy + Math.sin(j * 2) * r * 0.12;
        const cg = ctx.createRadialGradient(px, py, 0, px, py, r * 0.7);
        cg.addColorStop(0, "rgba(255,255,255,.55)"); cg.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = cg;
        ctx.beginPath(); ctx.ellipse(px, py, r * 0.7, r * 0.42, 0, 0, Math.PI * 2); ctx.fill();
      }
    }
  }
  ctx.restore();

  // the big letters, on one line or two
  const text = [...((st.place || tr(FALLBACK.place)).toUpperCase().trim() || "?")].slice(0, 16).join("").replace(/\s+/g, " ");
  const lines = st.lines30 === "2" ? splitLines(text) : [text];
  const mode = LAYOUTS30.some(([v]) => v === st.layout30) ? st.layout30 : "arch";
  const tagline = (st.tagline || "").trim();
  ctx.font = `${BASE}px ${F.block}`;
  const capH = ctx.measureText("H").actualBoundingBoxAscent || BASE * 0.72;
  const x0 = B + 46, x1 = W - B - 46, yTop = H * 0.26, yBot = tagline ? H * 0.8 : H * 0.86;
  const lineGap = 34, bandH = (yBot - yTop - lineGap * (lines.length - 1)) / lines.length;
  const rand = mulberry(st.seed * 31 + 7);
  const boxes = [];
  lines.forEach((line, li) => {
    const chars = [...line];
    const widths = chars.map((ch) => (ch === " " ? BASE * 0.3 : ctx.measureText(ch).width));
    const top = yTop + li * (bandH + lineGap);
    const align = lines.length > 1 ? (li ? 1 : -1) : 0; // two lines are staggered, like the old cards
    boxes.push(...layoutLine(chars, widths, capH, x0, x1, top, top + bandH, mode, rand, align));
  });
  boxes.forEach((b, i) => { b.i = i; });
  const all = unionBox(boxes);
  if (pics.length === 1) hit(all.x, all.y, all.w, all.h, 0);
  // overlapping letters: every other one goes behind, so each keeps its whole outline
  const groups = mode === "overlap" ? [boxes.filter((b) => b.i % 2), boxes.filter((b) => !(b.i % 2))] : [boxes];
  for (const group of groups) if (group.length) drawLetters(ctx, group, pics, capH, all);
  const leftSide = boxes.filter((b) => b.x < W * 0.55);
  const wTop = Math.min(...(leftSide.length ? leftSide : boxes).map((b) => b.y));

  // "Greetings from" in red script
  const greeting = (st.greeting || "").trim();
  if (greeting) {
    ctx.save();
    ctx.translate(B + 70, Math.max(H * 0.2, wTop - 30));
    ctx.rotate(-0.05);
    fitFont(ctx, greeting, F.script, 150, W * 0.6);
    ctx.lineJoin = "round";
    ctx.shadowColor = "rgba(20,25,50,.35)"; ctx.shadowOffsetX = 6; ctx.shadowOffsetY = 6;
    ctx.strokeStyle = "#fffaf0"; ctx.lineWidth = 22;
    ctx.strokeText(greeting, 0, 0);
    ctx.shadowColor = "transparent";
    ctx.fillStyle = "#e0322b";
    ctx.fillText(greeting, 0, 0);
    ctx.restore();
  }
  if (tagline) {
    ctx.save();
    ctx.textAlign = "right";
    fitFont(ctx, tagline, F.script, 78, W * 0.7);
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#fffaf0"; ctx.lineWidth = 12;
    ctx.strokeText(tagline, W - B - 60, H - B - 42);
    ctx.fillStyle = "#1d2a4c";
    ctx.fillText(tagline, W - B - 60, H - B - 42);
    ctx.restore();
  }

  // linen texture over everything, then a thin line inside the border and some age
  ctx.save();
  ctx.globalCompositeOperation = "multiply";
  ctx.fillStyle = linenPattern(ctx);
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
  ctx.strokeStyle = "rgba(90,70,40,.35)"; ctx.lineWidth = 3;
  rr(ctx, B, B, W - 2 * B, H - 2 * B, 20);
  ctx.stroke();
  age(ctx, 0.22);
}

function scallops(ctx, x, y, w, h, r0) {
  const side = (len) => { const n = Math.max(1, Math.round(len / (2 * r0))); return [n, len / (2 * n)]; };
  const [nx, rx] = side(w), [ny, ry] = side(h);
  ctx.beginPath();
  for (let k = 0; k < nx; k++) ctx.arc(x + rx * (2 * k + 1), y, rx, Math.PI, 0);
  for (let k = 0; k < ny; k++) ctx.arc(x + w, y + ry * (2 * k + 1), ry, -Math.PI / 2, Math.PI / 2);
  for (let k = 0; k < nx; k++) ctx.arc(x + w - rx * (2 * k + 1), y + h, rx, 0, Math.PI);
  for (let k = 0; k < ny; k++) ctx.arc(x, y + h - ry * (2 * k + 1), ry, Math.PI / 2, Math.PI * 1.5);
  ctx.closePath();
}

function render1970(ctx, st, pics) {
  const pic = pics[0];
  const caption = (st.caption || tr(FALLBACK.caption)).trim();
  const credit = (st.credit || "").trim();
  const frame = st.frame70;
  let px, py, pw, ph, capY, ink = "#2b2420";

  if (frame === "full") {
    px = 0; py = 0; pw = W; ph = H;
    capY = H - 90;
  } else if (frame === "white") {
    ctx.fillStyle = "#fbf8ef";
    ctx.fillRect(0, 0, W, H);
    px = 58; py = 58; pw = W - 116; ph = H - 58 - 150;
    capY = py + ph + 98;
  } else { // patchwork behind a scalloped white mat
    const rand = mulberry(st.seed), cols = 7, rows = 5, cw = W / cols, ch = H / rows;
    const pt = [];
    for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) {
      const edge = i === 0 || j === 0 || i === cols || j === rows;
      pt.push([i * cw + (edge ? 0 : (rand() - 0.5) * cw * 0.6), j * ch + (edge ? 0 : (rand() - 0.5) * ch * 0.6)]);
    }
    for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
      const p = (a, b) => pt[(j + b) * (cols + 1) + i + a];
      ctx.fillStyle = PATCH[Math.floor(rand() * PATCH.length)];
      ctx.beginPath();
      ctx.moveTo(...p(0, 0)); ctx.lineTo(...p(1, 0)); ctx.lineTo(...p(1, 1)); ctx.lineTo(...p(0, 1));
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 2; ctx.stroke(); // no hairline gaps
    }
    const m = 52;
    ctx.save();
    ctx.shadowColor = "rgba(60,40,20,.25)"; ctx.shadowBlur = 10; ctx.shadowOffsetY = 3;
    ctx.fillStyle = "#fffdf5";
    scallops(ctx, m, m, W - 2 * m, H - 2 * m, 16);
    ctx.fill();
    ctx.restore();
    px = m + 34; py = m + 34; pw = W - 2 * (m + 34); ph = H - 2 * m - 34 - 140;
    capY = py + ph + 92;
  }

  ctx.save();
  if (frame !== "full") { rr(ctx, px, py, pw, ph, 6); ctx.clip(); }
  coverSoft(ctx, pic, px, py, pw, ph, cropOf(pic));
  hit(px, py, pw, ph, 0);
  ctx.restore();
  filterBox(ctx, px, py, pw, ph, photochrome, st.seed);
  if (frame !== "full") {
    ctx.strokeStyle = "rgba(0,0,0,.18)"; ctx.lineWidth = 2;
    rr(ctx, px, py, pw, ph, 6); ctx.stroke();
  } else {
    const g = ctx.createLinearGradient(0, H * 0.65, 0, H);
    g.addColorStop(0, "rgba(0,0,0,0)"); g.addColorStop(1, "rgba(0,0,0,.45)");
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ink = "#fffaf0";
  }

  // caption bottom left in script, credit bottom right (further in on a full-bleed card, so trimming spares them)
  const pad = frame === "full" ? 80 : 26;
  const creditW = credit ? Math.min(pw * 0.32, 520) : 0;
  if (caption) {
    ctx.save();
    fitFont(ctx, caption, F.retro, 82, pw - creditW - 2 * pad - 30);
    ctx.fillStyle = ink;
    if (frame === "full") { ctx.shadowColor = "rgba(0,0,0,.5)"; ctx.shadowBlur = 8; }
    ctx.fillText(caption, px + pad, capY);
    ctx.restore();
  }
  if (credit) {
    ctx.save();
    ctx.textAlign = "right";
    fitFont(ctx, credit, "Georgia, 'Times New Roman', serif", 30, creditW, "italic");
    ctx.fillStyle = frame === "full" ? "rgba(255,250,240,.85)" : "#6a5f55";
    ctx.fillText(credit, px + pw - pad, capY - 6);
    ctx.restore();
  }

  // the card itself has yellowed a little
  ctx.save();
  ctx.globalCompositeOperation = "multiply";
  ctx.fillStyle = "rgba(255,240,212,.35)";
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
  age(ctx, 0.14);
}

// photo layouts for 1 to 6 photos: [x, y, w, h] as parts of the grid area
const GRID = {
  1: [[0, 0, 1, 1]],
  2: [[0, 0, 0.5, 1], [0.5, 0, 0.5, 1]],
  3: [[0, 0, 0.58, 1], [0.58, 0, 0.42, 0.5], [0.58, 0.5, 0.42, 0.5]],
  4: [[0, 0, 0.5, 0.5], [0.5, 0, 0.5, 0.5], [0, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]],
  5: [[0, 0, 1 / 3, 0.5], [1 / 3, 0, 1 / 3, 0.5], [2 / 3, 0, 1 / 3, 0.5], [0, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]],
  6: [[0, 0, 1 / 3, 0.5], [1 / 3, 0, 1 / 3, 0.5], [2 / 3, 0, 1 / 3, 0.5], [0, 0.5, 1 / 3, 0.5], [1 / 3, 0.5, 1 / 3, 0.5], [2 / 3, 0.5, 1 / 3, 0.5]],
};

function render2000(ctx, st, pics) {
  const cols = colours00(st);
  if (cols.length === 1) ctx.fillStyle = cols[0];
  else {
    const g = st.grad00 === "across" ? ctx.createLinearGradient(0, 0, W, 0)
      : st.grad00 === "diagonal" ? ctx.createLinearGradient(0, 0, W, H)
      : st.grad00 === "radial" ? ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, Math.hypot(W, H) / 2)
      : ctx.createLinearGradient(0, 0, 0, H);
    cols.forEach((c, i) => g.addColorStop(i / (cols.length - 1), c));
    ctx.fillStyle = g;
  }
  ctx.fillRect(0, 0, W, H);
  const light = cols.reduce((a, c) => a + luma(c), 0) / cols.length > 165; // yellow letters vanish on a light background
  const m = 36, gap = 16;

  // the name, one upright letter under the other, as big as fits
  const chars = [...((st.place || tr(FALLBACK.place)).toUpperCase().trim() || "?")].slice(0, 14);
  ctx.font = `100px ${F.tall}`;
  const capR = (ctx.measureText("H").actualBoundingBoxAscent || 74) / 100;
  const maxCharW = Math.max(...chars.map((c) => ctx.measureText(c).width)) / 100 || 0.5;
  const lineR = capR * 1.1;
  const size = Math.min((H - 2 * m) / (chars.length * lineR), 250 / maxCharW, 300);
  const colW = Math.max(110, maxCharW * size + 34);
  const cx = W - m - colW / 2;
  const blockH = chars.length * size * lineR - size * (lineR - capR);
  let y = (H - blockH) / 2 + size * capR;
  ctx.save();
  ctx.font = `${size}px ${F.tall}`;
  ctx.textAlign = "center";
  const ink = st.ink00 || (light ? INK_DARK : INK_YELLOW);
  ctx.fillStyle = ink;
  ctx.shadowColor = luma(ink) > 140 ? "rgba(0,0,0,.35)" : "rgba(255,255,255,.5)"; ctx.shadowOffsetX = 3; ctx.shadowOffsetY = 4;
  for (const c of chars) { ctx.fillText(c, cx, y); y += size * lineR; }
  ctx.restore();

  // the photo grid
  const gx = m, gy = m, gw = W - 2 * m - colW - gap / 2, gh = H - 2 * m;
  const shown = pics.slice(0, 6);
  const cells = (GRID[shown.length] ?? GRID[6]).map(([ux, uy, uw, uh], i) => ({
    x: gx + ux * (gw + gap), y: gy + uy * (gh + gap), w: uw * (gw + gap) - gap, h: uh * (gh + gap) - gap, pic: shown[i],
  }));
  const bd = 8;
  for (const c of cells) {
    ctx.fillStyle = "#fff";
    ctx.fillRect(c.x, c.y, c.w, c.h);
    cover(ctx, c.pic, c.x + bd, c.y + bd, c.w - 2 * bd, c.h - 2 * bd, cropOf(c.pic));
    hit(c.x + bd, c.y + bd, c.w - 2 * bd, c.h - 2 * bd, cells.indexOf(c));
    filterBox(ctx, c.x + bd, c.y + bd, c.w - 2 * bd, c.h - 2 * bd, digital);
  }
  if (st.numbers && cells.length > 1) {
    ctx.save();
    ctx.font = `700 30px system-ui, "Helvetica Neue", Arial, sans-serif`;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    cells.forEach((c, i) => {
      ctx.fillStyle = "#fff";
      ctx.fillRect(c.x + bd, c.y + bd, 46, 46);
      ctx.fillStyle = "#1c1b1a";
      ctx.fillText(String(i + 1), c.x + bd + 23, c.y + bd + 24);
    });
    ctx.restore();
  }

  // the region in script, over the top right photo
  const region = (st.region || "").trim();
  if (region) {
    const c = cells.reduce((a, b) => (b.y < a.y - 1 || (Math.abs(b.y - a.y) < 1 && b.x > a.x) ? b : a)); // top right
    ctx.save();
    ctx.translate(c.x + c.w - 30, c.y + 30);
    ctx.rotate(-0.06);
    ctx.textAlign = "right"; ctx.textBaseline = "top";
    fitFont(ctx, region, F.script, 96, c.w - 70);
    ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(0,0,0,.55)"; ctx.lineWidth = 8;
    ctx.strokeText(region, 0, 0);
    ctx.fillStyle = "#fff";
    ctx.fillText(region, 0, 0);
    ctx.restore();
  }

  // a faint gloss
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, "rgba(255,255,255,.12)"); g.addColorStop(0.45, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

/**
 * Draws the card for state `st` on `target` (resized to W × H). pics: photo canvases, each with an
 * optional .crop (empty: stand-ins). bg: the 1930s background photo, if any. Returns where each photo
 * went: [{ x, y, w, h, i, dx }] (i -1: the background; none for stand-ins).
 */
export function renderCard(target, st, pics, bg = null) {
  hits = [];
  target.width = W;
  target.height = H;
  const ctx = target.getContext("2d", { willReadFrequently: true });
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.textBaseline = "alphabetic";
  const need = st.era === "1970" ? 1 : st.era === "2000" ? 6 : 4;
  const use = pics.length ? pics : Array.from({ length: need }, (_, i) => demoPhoto(i));
  if (st.era === "1970") render1970(ctx, st, use);
  else if (st.era === "2000") render2000(ctx, st, use);
  else render1930(ctx, st, use, bg);
  return hits.filter((h) => (h.i < 0 ? !!bg : pics.length > 0));
}

let fontsReady = null;
export function loadFonts() {
  if (fontsReady) return fontsReady;
  fontsReady = (async () => {
    let link = document.querySelector(`link[href="${FONT_CSS}"]`);
    if (!link) {
      link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = FONT_CSS;
      const loaded = new Promise((r) => { link.onload = r; link.onerror = r; setTimeout(r, 5000); });
      document.head.append(link);
      await loaded;
    }
    await Promise.race([
      Promise.all(['100px "Bowlby One"', "100px Lobster", "100px Yellowtail", "100px Anton"].map((f) => document.fonts.load(f))),
      new Promise((r) => setTimeout(r, 5000)),
    ]).catch(() => {});
  })();
  return fontsReady;
}

/** A picked file -> a canvas, upright and at most MAX_SIDE. */
async function loadPhoto(blob) {
  let src;
  try {
    src = await createImageBitmap(blob, { imageOrientation: "from-image" });
  } catch {
    src = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(tr("That file couldn't be read as an image.")));
      img.src = URL.createObjectURL(blob);
    });
  }
  const s = Math.min(1, MAX_SIDE / Math.max(src.width, src.height));
  const c = canvas(Math.round(src.width * s), Math.round(src.height * s));
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(src, 0, 0, c.width, c.height);
  src.close?.();
  return c;
}

const toBlob = (c, type = "image/jpeg", q = 0.92) => new Promise((r) => c.toBlob(r, type, q));

// ---------------------------------------------------------------------------
// The pane
// ---------------------------------------------------------------------------
/**
 * @param deps.getMe       () => { id } of the signed-in user
 * @param deps.toast       (message) => void
 * @param deps.onPostcard  (blob) => void, puts the image on the front of a Duo postcard
 */
export function createCardMaker({ getMe, toast, onPostcard }) {
  let st = fresh();
  let photos = [];          // { blob, canvas, url }
  let bgPhoto = null;       // the 1930s background photo: { blob, canvas, url }
  const picOf = (i) => (i < 0 ? bgPhoto : photos[i]);
  let loadedFor = undefined; // user whose saved draft is in memory
  let busy = false;
  let renderTimer = 0;
  const preview = $("cm-canvas");
  // fetch the fonts once while online, so the maker looks right offline too (the service worker keeps them)
  if (navigator.onLine) setTimeout(() => loadFonts(), 5000);

  const key = () => `${getMe()?.id ?? "anon"}:cardmaker`;
  let saveTimer = 0;
  function save() {
    clearTimeout(saveTimer);
    const k = key();
    saveTimer = setTimeout(() => kvSet(k, {
      st, photos: photos.map((p) => p.blob), crops: photos.map((p) => p.canvas.crop),
      bg: bgPhoto?.blob ?? null, bgCrop: bgPhoto?.canvas.crop ?? null,
    }), 500);
  }

  async function restore() {
    const me = getMe()?.id ?? "anon";
    if (loadedFor === me) return;
    loadedFor = me;
    const saved = await kvGet(key());
    if (loadedFor !== me || !saved) return;
    st = { ...fresh(), ...saved.st };
    st.colors00 = [...colours00(saved.st)]; // a card saved before the colour picker keeps its frame colour
    const list = [];
    for (const [n, blob] of (saved.photos ?? []).entries()) {
      try {
        const c = await loadPhoto(blob);
        c.crop = readCrop(saved.crops?.[n]);
        list.push({ blob, canvas: c, url: URL.createObjectURL(blob) });
      } catch {}
    }
    let bg = null;
    if (saved.bg) {
      try {
        const c = await loadPhoto(saved.bg);
        c.crop = readCrop(saved.bgCrop);
        bg = { blob: saved.bg, canvas: c, url: URL.createObjectURL(saved.bg) };
      } catch {}
    }
    if (loadedFor === me) { photos = list; bgPhoto = bg; }
  }

  let hitsNow = [];  // where each photo is on the preview
  const draw = () => {
    hitsNow = renderCard(preview, st, photos.map((p) => p.canvas), st.sky === "photo" ? bgPhoto?.canvas : null);
    placeSel();
  };
  function redraw(delay = 0) {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(draw, delay);
  }
  function changed(delay = 0) { save(); redraw(delay); }

  // --- moving / zooming a photo on the card: tap it, then drag, pinch or scroll ---
  let sel = null; // { k: index in hitsNow, i: photo index }
  const stage = preview.parentElement;
  const selBox = document.createElement("div");
  selBox.className = "cm-sel";
  selBox.hidden = true;
  stage.append(selBox);
  const bar = cropBar({
    onZoom: (z) => { const c = selCrop(); if (c) { c.z = z; moved(); } },
    onReset: () => { const c = selCrop(); if (c) { Object.assign(c, newCrop()); bar.setZoom(1); moved(); save(); } },
    onDone: () => deselect(),
  });
  stage.after(bar);
  const selRegion = () => sel && (hitsNow[sel.k]?.i === sel.i ? hitsNow[sel.k] : hitsNow.find((h) => h.i === sel.i));
  const selCrop = () => (sel ? picOf(sel.i)?.canvas.crop : null);
  function placeSel() {
    const r = selRegion();
    if (sel && !r) return deselect();
    selBox.hidden = !r;
    if (!r) return;
    Object.assign(selBox.style, {
      left: `${(r.x / W) * 100}%`, top: `${(r.y / H) * 100}%`, width: `${(r.w / W) * 100}%`, height: `${(r.h / H) * 100}%`,
    });
  }
  function select(k) {
    const h = hitsNow[k];
    sel = { k, i: h.i };
    preview.style.touchAction = "none"; // the finger moves the photo, not the page
    bar.hidden = false;
    bar.setZoom(selCrop()?.z ?? 1);
    placeSel();
  }
  function deselect() {
    if (!sel && bar.hidden) return;
    sel = null;
    preview.style.touchAction = "";
    selBox.hidden = true;
    bar.hidden = true;
  }
  /** The photo region under a pointer, as an index in hitsNow (topmost first), or -1. */
  function hitAt(e) {
    const r = preview.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * W, y = ((e.clientY - r.top) / r.height) * H;
    for (let k = hitsNow.length - 1; k >= 0; k--) {
      const h = hitsNow[k];
      if (x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h) return k;
    }
    return -1;
  }
  let frame = 0;
  function moved() {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; draw(); });
  }
  gestures(preview, {
    // a selected photo moves right away; with a mouse, any photo can be dragged (the wheel only zooms a selected one)
    active: (e) => {
      const k = hitAt(e);
      if (k < 0) return false;
      if (sel && hitsNow[k].i === sel.i) return true;
      if (e.pointerType === "mouse") { select(k); return true; }
      return false;
    },
    onPan: (dx, dy) => {
      const r = selRegion(), p = sel && picOf(sel.i);
      if (!r || !p) return;
      const k = W / preview.getBoundingClientRect().width;
      panCrop(p.canvas.crop, dx * k, dy * k, p.canvas.width, p.canvas.height, r.w, r.h);
      moved();
    },
    onZoom: (f) => {
      const c = selCrop();
      if (!c) return;
      zoomCrop(c, f);
      bar.setZoom(c.z);
      moved();
    },
    onEnd: () => save(),
  });
  preview.addEventListener("click", (e) => {
    const k = hitAt(e);
    if (k < 0) return deselect();
    if (!sel || hitsNow[k].i !== sel.i) select(k);
  });

  // --- the form, built for the era picked ---
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  function textField(k, label, { max = 40, placeholder = "", onInput = null } = {}) {
    const wrap = el("label", "field", tr(label));
    const input = el("input");
    input.type = "text";
    input.maxLength = max;
    input.autocomplete = "off";
    input.value = st[k] ?? "";
    input.placeholder = placeholder;
    input.addEventListener("input", () => { st[k] = input.value; onInput?.(); changed(180); });
    wrap.append(input);
    return wrap;
  }
  function chips(k, label, options) {
    const wrap = el("div", "cm-opt");
    wrap.append(el("div", "field-label", tr(label)));
    const row = el("div", "chips");
    for (const [value, text] of options) {
      const b = el("button", "chip", tr(text));
      b.type = "button";
      b.classList.toggle("active", st[k] === value);
      b.setAttribute("aria-pressed", String(st[k] === value));
      b.addEventListener("click", () => { st[k] = value; renderFields(); changed(); });
      row.append(b);
    }
    wrap.append(row);
    return wrap;
  }
  /** An on/off switch that says which it is: ✓ when on, ✕ when off. */
  function check(k, label) {
    const b = el("button", "cm-check");
    b.type = "button";
    const paint = () => {
      b.classList.toggle("on", !!st[k]);
      b.setAttribute("aria-pressed", String(!!st[k]));
      b.replaceChildren(el("span", "cm-check-box", st[k] ? "✓" : "✕"), el("span", "", tr(label)));
    };
    b.addEventListener("click", () => { st[k] = !st[k]; paint(); changed(); });
    paint();
    return b;
  }

  // --- the colour picker: a saturation / brightness square and a hue bar, opened under the colour tapped ---
  let openPick = null; // which colour's picker is open: "bg0", "bg1", "bg2", "ink"

  function colourTile(key, value, label, extra) {
    const item = el("div", "cm-colour");
    const b = el("button", "cm-colour-btn");
    b.type = "button";
    b.style.setProperty("--sw", value);
    b.setAttribute("aria-label", label);
    b.setAttribute("aria-expanded", String(openPick === key));
    b.addEventListener("click", () => { openPick = openPick === key ? null : key; renderFields(); });
    item.append(b);
    if (extra) item.append(extra);
    return [item, b];
  }

  function pickerPanel(value, onPick) {
    let [h, s, v] = hexToHsv(value);
    const panel = el("div", "cm-picker");
    const sv = el("div", "cm-sv"), svDot = el("span", "cm-sv-dot");
    const hue = el("div", "cm-hue"), hueDot = el("span", "cm-hue-dot");
    sv.append(svDot);
    hue.append(hueDot);
    const paint = () => {
      const hex = hsvToHex(h, s, v);
      sv.style.setProperty("--hue", `hsl(${h} 100% 50%)`);
      svDot.style.left = `${s * 100}%`;
      svDot.style.top = `${(1 - v) * 100}%`;
      svDot.style.background = hex;
      hueDot.style.left = `${(h / 360) * 100}%`;
      hueDot.style.background = `hsl(${h} 100% 50%)`;
      return hex;
    };
    const clamp = (x) => Math.min(1, Math.max(0, x));
    const drag = (area, set) => {
      area.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        try { area.setPointerCapture(e.pointerId); } catch {}
        const move = (ev) => {
          const r = area.getBoundingClientRect();
          set(clamp((ev.clientX - r.left) / r.width), clamp((ev.clientY - r.top) / r.height));
          onPick(paint());
        };
        move(e);
        area.onpointermove = move;
        area.onpointerup = area.onpointercancel = () => { area.onpointermove = null; };
      });
    };
    drag(sv, (x, y) => { s = x; v = 1 - y; });
    drag(hue, (x) => { h = Math.min(359.9, x * 360); });
    const done = el("button", "ghost small cm-picker-done", tr("Done|picker"));
    done.type = "button";
    done.addEventListener("click", () => { openPick = null; renderFields(); });
    paint();
    panel.append(sv, hue, done);
    return panel;
  }

  /** 2000s background: 1 to 3 colours, a direction for gradients, and quick picks. */
  function colourField() {
    const cols = (st.colors00 = colours00(st));
    const wrap = el("div", "cm-opt");
    wrap.append(el("div", "field-label", tr("Background")));
    const row = el("div", "cm-colours");
    let panel = null;
    cols.forEach((c, i) => {
      let x = null;
      if (cols.length > 1) {
        x = el("button", "cm-photo-x", "×");
        x.type = "button";
        x.setAttribute("aria-label", tr("Remove this colour"));
        x.addEventListener("click", () => { st.colors00.splice(i, 1); openPick = null; renderFields(); changed(); });
      }
      const [item, tile] = colourTile(`bg${i}`, c, tr("Colour {n}", { n: i + 1 }), x);
      row.append(item);
      if (openPick === `bg${i}`) {
        panel = pickerPanel(c, (hex) => {
          st.colors00[i] = hex;
          tile.style.setProperty("--sw", hex);
          for (const p of picks.children) p.setAttribute("aria-pressed", "false");
          changed(60);
        });
      }
    });
    if (cols.length < 3) {
      const add = el("button", "cm-colour-add", tr("+ Colour"));
      add.type = "button";
      add.addEventListener("click", () => {
        const next = ["#ffc400", "#7b2ff7", "#1fb6ff"].find((c) => !st.colors00.includes(c)) ?? "#ffffff";
        st.colors00.push(next);
        openPick = `bg${st.colors00.length - 1}`;
        renderFields();
        changed();
      });
      row.append(add);
    }
    wrap.append(row);
    if (panel) wrap.append(panel);

    const picks = el("div", "swatches cm-presets");
    for (const [name, pc] of PRESETS00) {
      const b = el("button", "swatch");
      b.type = "button";
      b.style.setProperty("--sw", pc.length > 1 ? `linear-gradient(135deg, ${pc.join(", ")})` : pc[0]);
      b.setAttribute("aria-label", tr(name));
      b.title = tr(name);
      b.setAttribute("aria-pressed", String(pc.join() === cols.join()));
      b.addEventListener("click", () => { st.colors00 = [...pc]; openPick = null; renderFields(); changed(); });
      picks.append(b);
    }
    wrap.append(picks);
    if (cols.length > 1) {
      const dir = chips("grad00", "Direction", DIRS00);
      dir.classList.add("cm-dir");
      wrap.append(dir);
    }
    return wrap;
  }

  /** 2000s letters: Auto, a quick pick, or any colour from the picker. */
  function inkField() {
    const cols = colours00(st);
    const auto = cols.reduce((a, c) => a + luma(c), 0) / cols.length > 165 ? INK_DARK : INK_YELLOW;
    const wrap = el("div", "cm-opt");
    wrap.append(el("div", "field-label", tr("Letters")));
    const row = el("div", "cm-colours cm-ink");
    const autoBtn = el("button", "chip", tr("Auto"));
    autoBtn.type = "button";
    autoBtn.classList.toggle("active", !st.ink00);
    autoBtn.setAttribute("aria-pressed", String(!st.ink00));
    autoBtn.addEventListener("click", () => { st.ink00 = ""; openPick = null; renderFields(); changed(); });
    const [item, tile] = colourTile("ink", st.ink00 || auto, tr("Letter colour"));
    row.append(item, autoBtn);
    const picks = el("div", "swatches");
    for (const [name, c] of INKS00) {
      const b = el("button", "swatch");
      b.type = "button";
      b.style.setProperty("--sw", c);
      b.setAttribute("aria-label", tr(name));
      b.title = tr(name);
      b.setAttribute("aria-pressed", String(st.ink00 === c));
      b.addEventListener("click", () => { st.ink00 = c; openPick = null; renderFields(); changed(); });
      picks.append(b);
    }
    wrap.append(row);
    if (openPick === "ink") {
      wrap.append(pickerPanel(st.ink00 || auto, (hex) => {
        st.ink00 = hex;
        tile.style.setProperty("--sw", hex);
        autoBtn.classList.remove("active");
        autoBtn.setAttribute("aria-pressed", "false");
        for (const p of picks.children) p.setAttribute("aria-pressed", "false");
        changed(60);
      }));
    }
    wrap.append(picks);
    return wrap;
  }

  // the 1930s background photo: its own picker, printed the old way behind the letters
  const bgFile = el("input");
  bgFile.type = "file";
  bgFile.accept = "image/*";
  bgFile.hidden = true;
  $("cm-file").after(bgFile);
  bgFile.addEventListener("change", async () => {
    const file = bgFile.files?.[0];
    bgFile.value = "";
    if (!file) return;
    if (file.type && !file.type.startsWith("image/")) return toast(tr("Please pick an image."));
    try {
      const c = await loadPhoto(file);
      c.crop = newCrop();
      const blob = await toBlob(c, "image/jpeg", 0.9);
      if (bgPhoto) URL.revokeObjectURL(bgPhoto.url);
      bgPhoto = { blob, canvas: c, url: URL.createObjectURL(blob) };
      renderFields();
      changed();
    } catch (err) {
      toast(err.message ?? tr("Couldn't read that image."));
    }
  });

  function bgField() {
    const wrap = el("div", "cm-opt");
    const row = el("div", "cm-photos");
    if (bgPhoto) {
      const t = el("div", "cm-photo");
      const b = el("button", "cm-photo-pick");
      b.type = "button";
      b.setAttribute("aria-label", tr("Change the background photo"));
      const img = el("img");
      img.src = bgPhoto.url;
      img.alt = "";
      b.append(img);
      b.addEventListener("click", () => bgFile.click());
      const x = el("button", "cm-photo-x", "×");
      x.type = "button";
      x.setAttribute("aria-label", tr("Remove the background photo"));
      x.addEventListener("click", () => {
        URL.revokeObjectURL(bgPhoto.url);
        bgPhoto = null;
        renderFields();
        changed();
      });
      t.append(b, x);
      row.append(t);
    } else {
      const add = el("button", "cm-photo-add", tr("+ Photo"));
      add.type = "button";
      add.addEventListener("click", () => bgFile.click());
      row.append(add);
    }
    wrap.append(row, el("p", "muted small-note cm-hint", tr(bgPhoto
      ? "Printed the 1930s way: bold flat colours and inked edges. Tap it on the card to move or zoom it."
      : "A photo of the place, printed the 1930s way behind the letters. The preview uses a stand-in.")));
    return wrap;
  }

  function renderFields() {
    const era = ERAS.find((e) => e.id === st.era) ?? ERAS[0];
    for (const b of $("cm-eras").querySelectorAll("[data-era]")) b.setAttribute("aria-selected", String(b.dataset.era === era.id));
    $("cm-blurb").textContent = tr(era.blurb);
    const f = [];
    if (era.id === "1930") {
      // 1 or 2 lines only means something when the place has two words
      const lines = chips("lines30", "Big letters on", [["1", "1 line"], ["2", "2 lines"]]);
      const twoWords = () => { lines.hidden = !/\S\s+\S/.test((st.place || tr(FALLBACK.place)).trim()); };
      twoWords();
      f.push(textField("greeting", "Small script at the top", { max: 30, placeholder: tr("Greetings from") }),
        textField("place", "Place, in big letters", { max: 16, placeholder: tr(FALLBACK.place), onInput: twoWords }),
        lines,
        chips("layout30", "Letter shape", LAYOUTS30),
        textField("tagline", "Line at the bottom (optional)", { max: 40, placeholder: tr("The land of lakes") }),
        chips("sky", "Background", [["blue", "Blue sky"], ["sunset", "Sunset"], ["mint", "Mint"], ["photo", "Photo"]]));
      if (st.sky === "photo") f.push(bgField());
    } else if (era.id === "1970") {
      f.push(textField("caption", "Caption", { max: 50, placeholder: tr(FALLBACK.caption) }),
        textField("credit", "Small print on the right (optional)", { max: 40, placeholder: tr("Photo by …") }),
        chips("frame70", "Frame", [["patch", "Patchwork"], ["white", "White border"], ["full", "No border"]]));
    } else {
      f.push(textField("place", "Place, down the side", { max: 14, placeholder: tr(FALLBACK.place) }),
        textField("region", "Script over the photos (optional)", { max: 24, placeholder: tr("Tirol") }),
        colourField(),
        inkField(),
        check("numbers", "Number the photos"));
    }
    $("cm-fields").replaceChildren(...f);
    $("cm-shuffle").hidden = !(era.id === "1930" || (era.id === "1970" && st.frame70 === "patch"));
    renderPhotos();
  }

  /** How many photos the era uses, and what to say about it. */
  function photoUse() {
    if (st.era === "1970") return [1, tr("Uses 1 photo: the first one. Tap a photo to put it first.")];
    if (st.era === "2000") return [6, tr("Uses up to 6 photos, in this order. Tap a photo to put it first.")];
    const n = [...(st.place || tr(FALLBACK.place)).replace(/\s/g, "")].length;
    return [n, tr("1 photo runs through the whole word; with more, each letter gets one ({n} letters). Tap a photo to put it first.", { n })];
  }

  function renderPhotos() {
    deselect();
    const [use, hint] = photoUse();
    const tiles = photos.map((p, i) => {
      const t = el("div", "cm-photo");
      t.classList.toggle("unused", i >= use);
      const b = el("button", "cm-photo-pick");
      b.type = "button";
      b.setAttribute("aria-label", i ? tr("Put this photo first") : tr("First photo"));
      const img = el("img");
      img.src = p.url;
      img.alt = "";
      b.append(img, el("span", "cm-photo-n", String(i + 1)));
      b.addEventListener("click", () => {
        if (!i) return;
        photos.unshift(...photos.splice(i, 1));
        renderPhotos();
        changed();
      });
      const x = el("button", "cm-photo-x", "×");
      x.type = "button";
      x.setAttribute("aria-label", tr("Remove this photo"));
      x.addEventListener("click", () => {
        URL.revokeObjectURL(p.url);
        photos.splice(i, 1);
        renderPhotos();
        changed();
      });
      t.append(b, x);
      return t;
    });
    if (photos.length < MAX_PHOTOS) {
      const add = el("button", "cm-photo-add", tr("+ Photos"));
      add.type = "button";
      add.addEventListener("click", () => $("cm-file").click());
      tiles.push(add);
    }
    $("cm-photos").replaceChildren(...tiles);
    $("cm-photo-hint").textContent = photos.length ? `${hint} ${tr("Tap a photo on the card to move or zoom it.")}` : tr("No photos yet: the preview uses stand-ins. Add your own to make the card.");
  }

  $("cm-file").addEventListener("change", async (e) => {
    const files = [...(e.target.files ?? [])].slice(0, MAX_PHOTOS - photos.length);
    e.target.value = "";
    if (!files.length) return;
    for (const file of files) {
      if (file.type && !file.type.startsWith("image/")) { toast(tr("Please pick an image.")); continue; }
      try {
        const c = await loadPhoto(file);
        c.crop = newCrop();
        const blob = await toBlob(c, "image/jpeg", 0.9); // the copy kept on the phone
        photos.push({ blob, canvas: c, url: URL.createObjectURL(blob) });
      } catch (err) {
        toast(err.message ?? tr("Couldn't read that image."));
      }
    }
    renderPhotos();
    changed();
  });

  $("cm-eras").addEventListener("click", (e) => {
    const era = e.target.closest("[data-era]")?.dataset.era;
    if (!era || era === st.era) return;
    st.era = era;
    openPick = null;
    renderFields();
    changed();
  });
  $("cm-shuffle").addEventListener("click", () => { st.seed = (st.seed % 9973) + 1 + Math.floor(Math.random() * 500); changed(); });
  $("cm-clear").addEventListener("click", () => {
    if (!confirm(tr("Start a new card? The photos and text here will be cleared."))) return;
    for (const p of photos) URL.revokeObjectURL(p.url);
    photos = [];
    if (bgPhoto) URL.revokeObjectURL(bgPhoto.url);
    bgPhoto = null;
    st = { ...fresh(), era: st.era };
    renderFields();
    changed();
  });

  // --- getting it out ---
  const slug = () => (st.era === "1970" ? st.caption : st.place).trim().toLowerCase()
    .normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || st.era;

  async function finalImage() {
    if (!photos.length) { toast(tr("Add at least one photo first.")); return null; }
    clearTimeout(renderTimer);
    await loadFonts();
    draw();
    return toBlob(preview);
  }

  function guard(fn) {
    return async () => {
      if (busy) return;
      busy = true;
      try { await fn(); } catch (err) { toast(err.message ?? String(err)); } finally { busy = false; }
    };
  }

  $("cm-save").addEventListener("click", guard(async () => {
    const blob = await finalImage();
    if (!blob) return;
    const name = `postcard-${slug()}.jpg`;
    const file = new File([blob], name, { type: "image/jpeg" });
    if (matchMedia("(pointer: coarse)").matches && navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return; }
      catch (e) { if (e.name === "AbortError") return; }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    toast(tr("Saved {name}", { name }));
  }));

  let printUrl = null;
  $("cm-print").addEventListener("click", guard(async () => {
    const blob = await finalImage();
    if (!blob) return;
    if (printUrl) URL.revokeObjectURL(printUrl);
    printUrl = URL.createObjectURL(blob);
    let root = $("cm-print-sheet");
    if (!root) {
      root = el("div");
      root.id = "cm-print-sheet";
      root.append(el("img"), el("p", "", tr("Cut along the edge: 148 × 105 mm (A6).")));
      document.body.append(root);
    }
    const img = root.querySelector("img");
    img.src = printUrl;
    await img.decode().catch(() => {});
    document.documentElement.classList.add("cm-printing");
    window.print();
  }));
  addEventListener("afterprint", () => document.documentElement.classList.remove("cm-printing"));

  $("cm-use").addEventListener("click", guard(async () => {
    const blob = await finalImage();
    if (blob) await onPostcard(blob);
  }));

  async function open() {
    window.openAppPage("cardmaker");
    await restore();
    renderFields();
    draw();
    loadFonts().then(() => { if (window.appPageOpen("cardmaker")) draw(); });
  }

  function stop() {
    clearTimeout(saveTimer);
    deselect();
    for (const p of photos) URL.revokeObjectURL(p.url);
    photos = [];
    if (bgPhoto) URL.revokeObjectURL(bgPhoto.url);
    bgPhoto = null;
    st = fresh();
    loadedFor = undefined;
    $("cm-print-sheet")?.remove();
    for (const c of pool.values()) c.width = c.height = 0; // hand the canvas memory back
    pool.clear();
  }

  return { open, stop };
}
