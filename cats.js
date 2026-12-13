// =============================================================================
// Cats (inside the Games tab): Battleship, but with cats. Each of you hides
// five cats in an 8×8 garden: a kitten, a cat, a loaf, a long cat and a very
// long cat. Then you take turns tapping the other one's garden to find and pet
// them. Pet a cat and you go again; pet all five and you win.
//
// One row per game in `cat_games` (whose turn, where each of you has petted,
// the cats petted all over). Where the cats are hiding is in `cat_hides`, which
// the database only lets their owner read until the game is over, so nobody
// can peek. Hiding and petting go through cat_hide() and cat_pet(), which check
// the rules (see schema.sql). The rules below are the same, for the demo.
// =============================================================================

import { tr } from "./i18n.js";

const $ = (id) => document.getElementById(id);

// ---------- rules (also used by mock-supabase.js) ----------
export const N = 8;
const CATS = ["longer", "long", "loaf", "cat", "kitten"];
// Toys, one square each, dropped at random on empty squares of both gardens once the
// game starts: nobody knows where, not even the garden's owner. Finding one gives you another go, and:
//   yarn     rolls to a cat: one square of a cat you haven't found yet gets petted
//   feather  the four squares around it get petted too
//   mouse    just the other go
// In the pets string a found toy is its letter.
export const TOYS = { yarn: "y", feather: "f", mouse: "r" };
const ORDER = CATS;
const LEN = { kitten: 2, cat: 3, long: 4, longer: 5 };
const NAMES = {
  kitten: "Kitten", cat: "Cat|cats game", loaf: "Chonky cat", long: "Long cat", longer: "Very long cat",
  yarn: "Yarn ball", feather: "Feather", mouse: "Toy mouse",
};
const DOG_TOY_NAMES = { yarn: "Tennis ball", feather: "Bone", mouse: "Stuffed animal" };
const DOG_NAMES = { kitten: "Puppy", cat: "Wiener dog", loaf: "Chonky wiener dog", long: "Long wiener dog", longer: "Very long wiener dog" };
const TOY_OF = Object.fromEntries(Object.entries(TOYS).map(([k, ch]) => [ch, k])); // pets letter -> toy
export const EMPTY_PETS = "-".repeat(N * N);
const isToy = (x) => x.k in TOYS;
const same = (a, b) => a.k === b.k && a.r === b.r && a.c === b.c && !!a.v === !!b.v;

/** Rows × columns a cat takes up. The chonky one ("loaf"), curled in a C, is 2×2; a toy is 1×1. */
export function catBox(cat) {
  if (cat.k === "loaf") return { h: 2, w: 2 };
  if (cat.k in TOYS) return { h: 1, w: 1 };
  const l = LEN[cat.k];
  return cat.v ? { h: l, w: 1 } : { h: 1, w: l };
}

/** The squares a cat or toy lies on (row * 8 + column), or null if it isn't one or sticks out of the garden. */
export function catCells(cat) {
  if (!cat || !(cat.k in LEN || cat.k === "loaf" || cat.k in TOYS)) return null;
  const { h, w } = catBox(cat);
  if (!Number.isInteger(cat.r) || !Number.isInteger(cat.c) || cat.r < 0 || cat.c < 0 || cat.r + h > N || cat.c + w > N) return null;
  const out = [];
  for (let i = 0; i < h; i++) for (let j = 0; j < w; j++) out.push((cat.r + i) * N + cat.c + j);
  return out;
}

/** One of each cat, all inside the garden, none lying on another. */
export function validLayout(cats) {
  if (!Array.isArray(cats) || cats.length !== ORDER.length) return false;
  if (cats.map((c) => c?.k).sort().join() !== [...ORDER].sort().join()) return false;
  const seen = new Set();
  for (const cat of cats) {
    const cells = catCells(cat);
    if (!cells || cells.some((x) => seen.has(x))) return false;
    cells.forEach((x) => seen.add(x));
  }
  return true;
}

export function randomLayout() {
  for (;;) {
    const cats = [], seen = new Set();
    for (const k of ORDER) {
      for (let t = 0; t < 200; t++) {
        const cat = { k, v: k in LEN && Math.random() < 0.5, r: 0, c: 0 };
        const { h, w } = catBox(cat);
        cat.r = Math.floor(Math.random() * (N - h + 1));
        cat.c = Math.floor(Math.random() * (N - w + 1));
        const cells = catCells(cat);
        if (cells.some((x) => seen.has(x))) continue;
        cells.forEach((x) => seen.add(x));
        cats.push(cat);
        break;
      }
    }
    if (cats.length === ORDER.length) return cats;
  }
}

/** The three toys on random empty squares of a garden where `cats` hide. Same as cat_hide() in schema.sql. */
export function dropToys(cats, rand = Math.random) {
  const taken = new Set(cats.flatMap(catCells));
  const free = [...Array(N * N).keys()].filter((i) => !taken.has(i));
  return Object.keys(TOYS).map((k) => {
    const i = free.splice(Math.floor(rand() * free.length), 1)[0];
    return { k, r: Math.floor(i / N), c: i % N, v: false };
  });
}

/**
 * Pet square `cell` of a garden where `things` (cats and toys) hide. Same rules as cat_pet() in schema.sql.
 * pets: '-' not tried, 'm' just grass, 'h' petted, or a toy's letter. found: the cats petted all over so far.
 * result: "miss", "pet", "whole" (that finished a cat), or the toy found.
 */
export function petCell(things, pets, cell, found = [], rand = Math.random) {
  const at = (i) => things.find((x) => catCells(x).includes(i));
  const set = (i, ch) => { pets = pets.slice(0, i) + ch + pets.slice(i + 1); };
  const x = at(cell);
  let result;
  if (!x) {
    set(cell, "m");
    result = "miss";
  } else if (isToy(x)) {
    set(cell, TOYS[x.k]);
    result = x.k;
    if (x.k === "yarn") {
      const left = things.filter((t) => !isToy(t)).flatMap(catCells).filter((i) => pets[i] === "-");
      if (left.length) set(left[Math.floor(rand() * left.length)], "h");
    } else if (x.k === "feather") {
      for (const i of [cell - N, cell + N, cell % N > 0 ? cell - 1 : -1, cell % N < N - 1 ? cell + 1 : -1]) {
        if (i < 0 || i >= N * N || pets[i] !== "-") continue;
        const y = at(i);
        if (!y) set(i, "m");
        else if (!isToy(y)) set(i, "h"); // toys it lands next to stay hidden
      }
    }
  } else {
    set(cell, "h");
    result = "pet";
  }
  const got = [...found];
  for (const c of things) {
    if (isToy(c) || got.some((f) => same(f, c)) || !catCells(c).every((i) => pets[i] === "h")) continue;
    got.push(c);
    if (result === "pet") result = "whole";
  }
  return { pets, result, found: got, won: got.length === CATS.length };
}

// ---------- drawings ----------
// White cats with irregular patches in their owner's colour. Each drawing is a
// silhouette (painted white, and used again as a mask so the patches stay on the
// cat), the patches, and the face on top. "F" in a silhouette stands for its paint.
const INK = "#4a3428";
const PINK = "#f59bb1";
const FUR = "#fffdf9";
let uid = 0;

/** Seeded random numbers, so a cat keeps the same patches from one render to the next. */
function rng(seed) {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let x = Math.imul(t ^ (t >>> 15), t | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
const seedOf = (cat) => [...`${cat.k}:${cat.r}:${cat.c}`].reduce((h, ch) => Math.imul(h ^ ch.charCodeAt(0), 16777619), 2166136261);

/** An irregular blob about `r` across, around (x, y). */
function blob(rand, x, y, r) {
  const n = 7, pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + rand() * 0.6;
    const d = r * (0.55 + rand() * 0.6);
    pts.push([x + Math.cos(a) * d, y + Math.sin(a) * d * (0.7 + rand() * 0.5)]);
  }
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const f = (q) => `${q[0].toFixed(1)} ${q[1].toFixed(1)}`;
  let d = `M${f(mid(pts[n - 1], pts[0]))}`;
  for (let i = 0; i < n; i++) d += ` Q${f(pts[i])} ${f(mid(pts[i], pts[(i + 1) % n]))}`;
  return d + "Z";
}

/** Patches over a w × h drawing, often one on the head at (hx, hy), sometimes a coloured tail tip. */
function patches(rand, w, h, hx, hy, s, tip) {
  const out = [];
  const n = 2 + Math.floor(rand() * 2) + Math.floor(Math.max(w, h) / 130);
  for (let i = 0; i < n; i++) {
    // on a long cat, mostly down its sides (the tummy stays white)
    const x = w <= 100 ? (rand() < 0.5 ? 8 + rand() * 18 : 74 + rand() * 18) : 15 + rand() * (w - 30);
    out.push(blob(rand, x, 60 + rand() * (h - 90), (20 + rand() * 22) * s));
  }
  if (rand() < 0.8) out.push(blob(rand, hx + (rand() < 0.5 ? -1 : 1) * 18 * s, hy - 22 * s, 20 * s)); // over an ear and eye
  if (tip && rand() < 0.6) out.push(blob(rand, tip[0], tip[1], 13));
  return out.join(" ");
}

/** Head silhouette: a wide head and two ears, centred at (x, y), `s` = size. f = paint, o = extra outline width. */
function headShape(f, o, x, y, s) {
  const p = (n) => +(n * s).toFixed(1);
  const a = `fill="${f}" stroke="${f}" stroke-width="${o + 2}" stroke-linejoin="round"`;
  return `<path d="M${x - p(36)} ${y - p(6)} Q${x - p(38)} ${y - p(36)} ${x - p(30)} ${y - p(37)} Q${x - p(22)} ${y - p(37)} ${x - p(8)} ${y - p(22)}Z" ${a}/>` +
    `<path d="M${x + p(36)} ${y - p(6)} Q${x + p(38)} ${y - p(36)} ${x + p(30)} ${y - p(37)} Q${x + p(22)} ${y - p(37)} ${x + p(8)} ${y - p(22)}Z" ${a}/>` +
    `<ellipse cx="${x}" cy="${y}" rx="${p(38)}" ry="${p(29)}" fill="${f}" stroke="${f}" stroke-width="${o}"/>`;
}

/** The face: eyes ("open", "happy" or "sleep"), inside of the ears, an ω mouth, blush, whiskers. */
function headFace(x, y, s, eyes) {
  const p = (n) => +(n * s).toFixed(1);
  const line = (w) => `fill="none" stroke="${INK}" stroke-width="${p(w)}" stroke-linecap="round" stroke-linejoin="round"`;
  const inner = `<path d="M${x - p(31)} ${y - p(12)} Q${x - p(32)} ${y - p(30)} ${x - p(28)} ${y - p(30)} Q${x - p(22)} ${y - p(29)} ${x - p(15)} ${y - p(21)}Z M${x + p(31)} ${y - p(12)} Q${x + p(32)} ${y - p(30)} ${x + p(28)} ${y - p(30)} Q${x + p(22)} ${y - p(29)} ${x + p(15)} ${y - p(21)}Z" fill="${PINK}" opacity=".9"/>`;
  const look =
    eyes === "happy"
      ? `<path d="M${x - p(22)} ${y + p(4)} l${p(5)} ${-p(6)} l${p(5)} ${p(6)} M${x + p(12)} ${y + p(4)} l${p(5)} ${-p(6)} l${p(5)} ${p(6)}" ${line(3.2)}/>`
      : eyes === "sleep"
        ? `<path d="M${x - p(23)} ${y + p(1)} q${p(6)} ${p(5)} ${p(12)} 0 M${x + p(11)} ${y + p(1)} q${p(6)} ${p(5)} ${p(12)} 0" ${line(3.2)}/>`
        : `<circle cx="${x - p(17)}" cy="${y + p(1)}" r="${p(4.4)}" fill="${INK}"/><circle cx="${x + p(17)}" cy="${y + p(1)}" r="${p(4.4)}" fill="${INK}"/>` +
          `<circle cx="${x - p(15.6)}" cy="${y - p(0.6)}" r="${p(1.4)}" fill="#fff"/><circle cx="${x + p(18.4)}" cy="${y - p(0.6)}" r="${p(1.4)}" fill="#fff"/>`;
  const blush = `<ellipse cx="${x - p(25)}" cy="${y + p(11)}" rx="${p(6)}" ry="${p(3.4)}" fill="${PINK}" opacity=".75"/><ellipse cx="${x + p(25)}" cy="${y + p(11)}" rx="${p(6)}" ry="${p(3.4)}" fill="${PINK}" opacity=".75"/>`;
  const nose = `<ellipse cx="${x}" cy="${y + p(6)}" rx="${p(2.6)}" ry="${p(1.8)}" fill="${INK}"/>`;
  const mouth = eyes === "happy"
    ? `<path d="M${x - p(6)} ${y + p(9)} q${p(6)} ${p(9)} ${p(12)} 0Z" fill="#e8667e" stroke="${INK}" stroke-width="${p(2)}" stroke-linejoin="round"/>`
    : `<path d="M${x - p(6)} ${y + p(9)} q${p(3)} ${p(4)} ${p(6)} 0 q${p(3)} ${p(4)} ${p(6)} 0" ${line(2)}/>`;
  const whiskers = `<path d="M${x - p(37)} ${y + p(4)} l${-p(9)} ${-p(2)} M${x - p(37)} ${y + p(9)} l${-p(9)} ${p(2)} M${x + p(37)} ${y + p(4)} l${p(9)} ${-p(2)} M${x + p(37)} ${y + p(9)} l${p(9)} ${p(2)}" ${line(1.6)}/>`;
  return inner + blush + look + nose + mouth + whiskers;
}

/** A long cat stretched out on its back, head at the top, in a 100 × len*100 box. */
function longCat(len, happy, rand, L) {
  const H = len * 100;
  const feet = H - 28;
  const shape = (f, o) =>
    `<path d="M50 ${H - 36} C47 ${H - 8} 62 ${H - 3} 78 ${H - 10}" fill="none" stroke="${f}" stroke-width="${L.tail + o}" stroke-linecap="round"/>` +
    `<rect x="15" y="42" width="70" height="${feet - 42}" rx="30" fill="${f}" stroke="${f}" stroke-width="${o}"/>` +
    `<ellipse cx="35" cy="${feet}" rx="13" ry="11" fill="${f}" stroke="${f}" stroke-width="${o}"/><ellipse cx="65" cy="${feet}" rx="13" ry="11" fill="${f}" stroke="${f}" stroke-width="${o}"/>` +
    L.headShape(f, o, 50, 42, 1);
  const paw = (x, y, turn) =>
    `<path d="M${x - turn * 14} ${y + 34} Q${x - turn * 13} ${y + 12} ${x - turn * 4} ${y + 6}" fill="none" stroke="${INK}" stroke-width="2.4" stroke-linecap="round"/>` +
    `<g transform="rotate(${turn * 22} ${x} ${y})"><path d="M${x - 8} ${y + 8} V${y - 3} a8 8 0 0 1 16 0 V${y + 8}" fill="${L.paw}" stroke="${INK}" stroke-width="2.6" stroke-linejoin="round"/>` +
    `<path d="M${x - 2.6} ${y - 10} v4 M${x + 2.6} ${y - 10} v4" stroke="${INK}" stroke-width="1.8" stroke-linecap="round"/></g>`;
  const beans = (x, y) => `<ellipse cx="${x}" cy="${y + 2}" rx="5" ry="4" fill="${L.pad}"/><circle cx="${x - 6}" cy="${y - 4}" r="2.3" fill="${L.pad}"/><circle cx="${x}" cy="${y - 6}" r="2.3" fill="${L.pad}"/><circle cx="${x + 6}" cy="${y - 4}" r="2.3" fill="${L.pad}"/>`;
  return {
    shape,
    spots: L.spots(rand, 100, H, 50, 42, 1, [76, H - 10]),
    // a soft oval tummy and a chest patch, like a dapple's tan points
    belly: `<ellipse cx="50" cy="${(96 + feet - 14) / 2}" rx="12" ry="${(feet - 14 - 96) / 2}" fill="currentColor"/>` +
      `<ellipse cx="50" cy="80" rx="20" ry="12" fill="currentColor"/>`,
    face:
      // where the legs meet the tummy
      `<path d="M22 ${feet - 22} q6 5 7 13 M78 ${feet - 22} q-6 5 -7 13" ${`fill="none" stroke="${INK}" stroke-width="2" stroke-linecap="round" opacity=".6"`}/>` +
      `<ellipse cx="35" cy="${feet}" rx="13" ry="11" fill="${L.paw}" stroke="${INK}" stroke-width="2.6"/><ellipse cx="65" cy="${feet}" rx="13" ry="11" fill="${L.paw}" stroke="${INK}" stroke-width="2.6"/>` +
      beans(35, feet) + beans(65, feet) +
      L.headFace(50, 42, 1, happy ? "happy" : "open") +
      paw(37, 84, 1) + paw(63, 84, -1),
  };
}

/** A long cat curled into a boxy C on its back, asleep: head at the top end, back feet and tail at the bottom end. 200 × 200 box. */
function curledCat(happy, rand, L) {
  const band = "M128 46 H92 Q46 46 46 92 V108 Q46 154 92 154 H140";
  const tilt = (x) => `<g transform="rotate(90 140 50)">${x}</g>`; // head turned to the right
  const tail = "M168 156 C184 154 192 164 192 180";
  // a paw raised towards the face (pointing right)
  const paw = (x, y) =>
    `<path d="M${x - 30} ${y + (y < 46 ? -4 : 4)} Q${x - 16} ${y} ${x - 6} ${y}" fill="none" stroke="${INK}" stroke-width="2.4" stroke-linecap="round"/>` +
    `<g transform="rotate(90 ${x} ${y})"><path d="M${x - 8} ${y + 8} V${y - 3} a8 8 0 0 1 16 0 V${y + 8}" fill="${L.paw}" stroke="${INK}" stroke-width="2.6" stroke-linejoin="round"/>` +
    `<path d="M${x - 2.6} ${y - 10} v4 M${x + 2.6} ${y - 10} v4" stroke="${INK}" stroke-width="1.8" stroke-linecap="round"/></g>`;
  // a back foot pointing right, toe beans showing
  const foot = (x, y) =>
    `<ellipse cx="${x}" cy="${y}" rx="12" ry="11" fill="${L.paw}" stroke="${INK}" stroke-width="2.6"/>` +
    `<ellipse cx="${x - 2}" cy="${y}" rx="4" ry="5" fill="${L.pad}"/><circle cx="${x + 4}" cy="${y - 6}" r="2.2" fill="${L.pad}"/><circle cx="${x + 6}" cy="${y}" r="2.2" fill="${L.pad}"/><circle cx="${x + 4}" cy="${y + 6}" r="2.2" fill="${L.pad}"/>`;
  return {
    shape: (f, o) =>
      `<path d="${tail}" fill="none" stroke="${f}" stroke-width="${L.tail + o}" stroke-linecap="round"/>` +
      `<path d="${band}" fill="none" stroke="${f}" stroke-width="${64 + o}" stroke-linecap="round" stroke-linejoin="round"/>` +
      `<ellipse cx="166" cy="137" rx="12" ry="11" fill="${f}" stroke="${f}" stroke-width="${o}"/><ellipse cx="166" cy="171" rx="12" ry="11" fill="${f}" stroke="${f}" stroke-width="${o}"/>` +
      tilt(L.headShape(f, o, 140, 50, 1)),
    spots: L.spots(rand, 200, 200, 140, 50, 1.2, [192, 180]),
    belly: `<path d="M110 46 H92 Q46 46 46 92 V108 Q46 154 92 154 H140" fill="none" stroke="currentColor" stroke-width="20" stroke-linecap="round" stroke-linejoin="round"/>`,
    face:
      // where the back legs meet the tummy
      `<path d="M132 126 q8 4 18 4 M132 182 q8 -4 18 -4" fill="none" stroke="${INK}" stroke-width="2" stroke-linecap="round" opacity=".6"/>` +
      foot(166, 137) + foot(166, 171) +
      tilt(L.headFace(140, 50, 1, happy ? "happy" : "sleep")) +
      paw(98, 34) + paw(98, 64),
  };
}

/** Dog head silhouette (dachshund): a rounded head and two long floppy ears, centred at (x, y). */
function dogHeadShape(f, o, x, y, s) {
  const p = (n) => +(n * s).toFixed(1);
  const a = `fill="${f}" stroke="${f}" stroke-width="${o}" stroke-linejoin="round"`;
  return `<path d="${dogEars(x, y, s)}" ${a}/>` +
    `<ellipse cx="${x}" cy="${y}" rx="${p(33)}" ry="${p(30)}" fill="${f}" stroke="${f}" stroke-width="${o}"/>`;
}
function dogEars(x, y, s) {
  const p = (n) => +(n * s).toFixed(1);
  return `M${x - p(24)} ${y - p(22)} C${x - p(48)} ${y - p(22)} ${x - p(54)} ${y + p(18)} ${x - p(44)} ${y + p(32)} C${x - p(36)} ${y + p(40)} ${x - p(26)} ${y + p(24)} ${x - p(22)} ${y}Z ` +
    `M${x + p(24)} ${y - p(22)} C${x + p(48)} ${y - p(22)} ${x + p(54)} ${y + p(18)} ${x + p(44)} ${y + p(32)} C${x + p(36)} ${y + p(40)} ${x + p(26)} ${y + p(24)} ${x + p(22)} ${y}Z`;
}

/** Dachshund face: floppy ears, tan eyebrows, a long tan muzzle with a big nose. */
function dogHeadFace(x, y, s, eyes) {
  const p = (n) => +(n * s).toFixed(1);
  const line = (w) => `fill="none" stroke="${INK}" stroke-width="${p(w)}" stroke-linecap="round" stroke-linejoin="round"`;
  const ears = `<path d="${dogEars(x, y, s)}" fill="rgba(0,0,0,.22)" stroke="${INK}" stroke-width="${p(2.4)}" stroke-linejoin="round"/>`;
  const brows = `<ellipse cx="${x - p(13)}" cy="${y - p(12)}" rx="${p(4.5)}" ry="${p(3)}" fill="currentColor"/><ellipse cx="${x + p(13)}" cy="${y - p(12)}" rx="${p(4.5)}" ry="${p(3)}" fill="currentColor"/>`;
  const look =
    eyes === "happy"
      ? `<path d="M${x - p(18)} ${y - p(1)} l${p(4.5)} ${-p(5)} l${p(4.5)} ${p(5)} M${x + p(9)} ${y - p(1)} l${p(4.5)} ${-p(5)} l${p(4.5)} ${p(5)}" ${line(3)}/>`
      : eyes === "sleep"
        ? `<path d="M${x - p(19)} ${y - p(3)} q${p(5)} ${p(5)} ${p(10)} 0 M${x + p(9)} ${y - p(3)} q${p(5)} ${p(5)} ${p(10)} 0" ${line(3)}/>`
        : `<circle cx="${x - p(13)}" cy="${y - p(3)}" r="${p(4.4)}" fill="${INK}"/><circle cx="${x + p(13)}" cy="${y - p(3)}" r="${p(4.4)}" fill="${INK}"/>` +
          `<circle cx="${x - p(11.6)}" cy="${y - p(4.6)}" r="${p(1.4)}" fill="#fff"/><circle cx="${x + p(14.4)}" cy="${y - p(4.6)}" r="${p(1.4)}" fill="#fff"/>`;
  const muzzle = `<ellipse cx="${x}" cy="${y + p(14)}" rx="${p(16)}" ry="${p(13)}" fill="currentColor" stroke="${INK}" stroke-width="${p(2.2)}"/>`;
  const nose = `<ellipse cx="${x}" cy="${y + p(8)}" rx="${p(7)}" ry="${p(4.8)}" fill="${INK}"/><ellipse cx="${x - p(2)}" cy="${y + p(6.5)}" rx="${p(2)}" ry="${p(1.2)}" fill="#fff" opacity=".7"/>`;
  const mouth = (eyes === "happy" ? `<path d="M${x - p(4.5)} ${y + p(18)} q${p(4.5)} ${p(10)} ${p(9)} 0Z" fill="#e8667e" stroke="${INK}" stroke-width="${p(1.8)}"/>` : "") +
    `<path d="M${x} ${y + p(13)} v${p(4)} M${x - p(7)} ${y + p(17)} q${p(3.5)} ${p(4)} ${p(7)} 0 q${p(3.5)} ${p(4)} ${p(7)} 0" ${line(2)}/>`;
  const blush = `<ellipse cx="${x - p(22)}" cy="${y + p(8)}" rx="${p(5)}" ry="${p(3)}" fill="${PINK}" opacity=".7"/><ellipse cx="${x + p(22)}" cy="${y + p(8)}" rx="${p(5)}" ry="${p(3)}" fill="${PINK}" opacity=".7"/>`;
  return ears + brows + blush + look + muzzle + nose + mouth;
}

/** Dapple: dark blotches of all sizes, some in little clusters, over a silver-grey coat. */
function dapple(rand, w, h, hx, hy, s) {
  const out = [];
  const n = Math.round((w * h) / 1300);
  for (let i = 0; i < n; i++) {
    const x = 8 + rand() * (w - 16), y = 8 + rand() * (h - 16), r = (6 + rand() * 13) * s;
    out.push(blob(rand, x, y, r));
    if (rand() < 0.45) out.push(blob(rand, x + (rand() - 0.5) * r * 2.2, y + (rand() - 0.5) * r * 2.2, r * 0.55));
  }
  out.push(blob(rand, hx + (rand() < 0.5 ? -1 : 1) * 30 * s, hy + 4 * s, 12 * s)); // one on an ear
  return out.join(" ");
}


// how the pieces are drawn: white cats with patches, or dapple wiener dogs in your colour
const LOOKS = {
  cats: { body: FUR, paw: FUR, pad: PINK, tail: 11, headShape, headFace, spots: patches, spotFill: "currentColor" },
  // dapple: silver-grey with dark blotches; tummy, muzzle, eyebrows and paws in your colour
  dogs: { body: "#8b9099", paw: "currentColor", pad: "#5b4038", tail: 8, headShape: dogHeadShape, headFace: dogHeadFace, spots: dapple, spotFill: "#3c4049", belly: true },
};
let skin = "cats";
try { if (localStorage.getItem("duo-cats-skin") === "dogs") skin = "dogs"; } catch {}
// how to say "their" for each of you (anyone else: "their")
const POSSESSIVE = { Hadrien: ["his", "his"], Maddy: ["her", "hers"] };
const kindName = (k) => tr((skin === "dogs" && (DOG_NAMES[k] || DOG_TOY_NAMES[k])) || NAMES[k]);
const animals = () => tr(skin === "dogs" ? "wiener dogs" : "cats");

/** A toy, in a 100 × 100 box, outlined like the cats. */
function toySvg(k) {
  const o = `stroke="${INK}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"`;
  const art = {
    yarn:
      `<path d="M66 72 C82 82 86 92 74 96 C64 99 60 90 70 88" fill="none" stroke="#d9506a" stroke-width="4" stroke-linecap="round"/>` +
      `<circle cx="48" cy="48" r="32" fill="#ee7d93" ${o}/>` +
      `<path d="M22 36 C40 44 58 62 64 78 M28 24 C48 34 68 52 76 66 M42 17 C58 26 74 40 80 52 M18 54 C30 58 42 68 48 80" fill="none" stroke="#c43d5a" stroke-width="3" stroke-linecap="round"/>` +
      `<path d="M30 70 C38 56 56 40 74 34" fill="none" stroke="#fbd3dc" stroke-width="3" stroke-linecap="round"/>`,
    feather:
      `<path d="M24 86 L50 54" ${o} stroke-width="6"/><path d="M24 86 L50 54" stroke="#d9a066" stroke-width="2.5" stroke-linecap="round"/>` +
      `<path d="M50 54 C44 34 58 12 82 10 C88 30 76 52 50 54Z" fill="#5bb6c9" ${o}/>` +
      `<path d="M50 54 C60 40 70 26 80 14 M58 44 l-6 -8 M64 36 l-5 -9 M60 44 l9 1 M67 35 l9 0" fill="none" stroke="#2f7d8f" stroke-width="2.4" stroke-linecap="round"/>`,
    mouse:
      `<path d="M22 66 C8 64 8 48 18 44" fill="none" stroke="${INK}" stroke-width="7" stroke-linecap="round"/><path d="M22 66 C8 64 8 48 18 44" fill="none" stroke="#f59bb1" stroke-width="3" stroke-linecap="round"/>` +
      `<path d="M20 68 C20 44 44 32 70 42 C80 46 88 56 90 66 C70 74 40 76 20 68Z" fill="#b9aea6" ${o}/>` +
      `<circle cx="62" cy="38" r="11" fill="#b9aea6" ${o}/><circle cx="62" cy="38" r="5.5" fill="#f59bb1"/>` +
      `<circle cx="76" cy="56" r="3.6" fill="${INK}"/><circle cx="90" cy="66" r="4" fill="#f59bb1" ${o} stroke-width="3"/>` +
      `<path d="M84 62 l10 -6 M84 66 l12 0" stroke="${INK}" stroke-width="1.6" stroke-linecap="round"/>`,
  }[k];
  return `<svg viewBox="0 0 100 100" aria-hidden="true">${skin === "dogs" ? DOG_TOYS(o)[k] : art}</svg>`;
}

/** For the wiener dogs, the toys are a tennis ball (does what the yarn ball does), a bone (the feather) and a stuffed animal (the mouse). */
const DOG_TOYS = (o) => ({
  yarn:
    `<circle cx="50" cy="50" r="34" fill="#cfe23a" ${o}/>` +
    `<path d="M22 32 C38 40 38 60 22 68 M78 32 C62 40 62 60 78 68" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round"/>` +
    `<path d="M30 30 C40 24 50 24 58 28" fill="none" stroke="#eef6a8" stroke-width="3" stroke-linecap="round"/>`,
  feather:
    `<g transform="rotate(-30 50 50)"><path d="M26 42 C14 30 4 44 16 50 C4 56 14 70 26 58 H74 C86 70 96 56 84 50 C96 44 86 30 74 42Z" fill="#fbf4e6" ${o}/></g>`,
  mouse:
    `<circle cx="30" cy="26" r="10" fill="#b07a4f" ${o}/><circle cx="70" cy="26" r="10" fill="#b07a4f" ${o}/>` +
    `<ellipse cx="50" cy="74" rx="26" ry="20" fill="#b07a4f" ${o}/>` +
    `<circle cx="50" cy="42" r="24" fill="#b07a4f" ${o}/>` +
    `<circle cx="30" cy="26" r="4.5" fill="#e3b98f"/><circle cx="70" cy="26" r="4.5" fill="#e3b98f"/>` +
    `<ellipse cx="50" cy="50" rx="10" ry="7.5" fill="#e3b98f"/><ellipse cx="50" cy="47" rx="3.6" ry="2.6" fill="${INK}"/>` +
    `<circle cx="41" cy="38" r="3" fill="${INK}"/><circle cx="59" cy="38" r="3" fill="${INK}"/>` +
    `<ellipse cx="50" cy="76" rx="12" ry="9" fill="#e3b98f"/>`,
});

/** The <svg> for a cat (or wiener dog) as it lies, outlined like a sticker, in `currentColor`. */
export function catSvg(cat, happy = false) {
  if (cat.k in TOYS) return toySvg(cat.k);
  const rand = rng(seedOf(cat));
  const L = LOOKS[skin];
  let box, parts, wrap = (x) => x;
  if (cat.k === "loaf") {
    box = "0 0 200 200";
    parts = curledCat(happy, rand, L);
  } else {
    const len = LEN[cat.k], W = len * 100;
    parts = longCat(len, happy, rand, L);
    box = cat.v ? `0 0 100 ${W}` : `0 0 ${W} 100`;
    // lying sideways: (x, y) -> (W - y, x), so the head ends up on the right
    if (!cat.v) wrap = (x) => `<g transform="translate(${W} 0) rotate(90)">${x}</g>`;
  }
  const id = `ct-m${++uid}`;
  return `<svg viewBox="${box}" aria-hidden="true">` +
    `<defs><mask id="${id}" maskUnits="userSpaceOnUse">${wrap(parts.shape("#fff", 0))}</mask></defs>` +
    wrap(parts.shape(INK, 6)) +
    wrap(parts.shape(L.body, 0)) +
    `<g mask="url(#${id})">${wrap(`<path d="${parts.spots}" fill="${L.spotFill}"/>` + (L.belly ? parts.belly : ""))}</g>` +
    wrap(parts.face) +
    `</svg>`;
}

const HEART = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5s-7.6-4.5-9.6-9.1C.9 7.9 3.2 4.5 6.6 4.5c2.1 0 3.7 1.2 5.4 3.2 1.7-2 3.3-3.2 5.4-3.2 3.4 0 5.7 3.4 4.2 6.9-2 4.6-9.6 9.1-9.6 9.1z" fill="currentColor"/></svg>`;
const GRASS = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 19c0-4-1-7-3.5-9.5M12 19V7.5M17 19c0-4 1-7 3.5-9.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>`;

// ---------- the game ----------
/**
 * @param deps.sb          Supabase (or demo) client
 * @param deps.getMe       () => { id } of the signed-in user
 * @param deps.getMembers  () => [{ user_id, display_name }]
 * @param deps.colorOf     Map user id -> CSS colour
 * @param deps.toast       (message) => void
 * @param deps.onChange    called when whose turn it is may have changed (for the tab badge)
 */
export function createCats({ sb, getMe, getMembers, colorOf, toast, onChange }) {
  const games = new Map(); // id -> cat_games row
  const hides = new Map(); // "gameId:userId" -> cats (mine, and both once a game is over)
  const toys = new Map();  // "gameId:userId" -> the toys in that garden (your own once dropped, theirs once a game is over)
  let channel = null;
  let missing = false;
  let busy = false;
  let draft = randomLayout(); // my cats while I'm still hiding them
  let sel = null;             // index in draft of the cat picked up
  let pending = null;         // square being petted right now
  const lastSeen = new Map(); // "gameId:userId" -> pets shown last time (to pop the new mark)

  // ---------- lifecycle ----------
  async function start() {
    await load();
    channel = sb
      .channel("cat_games")
      .on("postgres_changes", { event: "*", schema: "public", table: "cat_games" }, (p) => {
        if (p.eventType === "DELETE") games.delete(p.old.id);
        else {
          const was = games.get(p.new.id);
          games.set(p.new.id, p.new);
          if (p.new.winner && !was?.winner) loadHides(); // both gardens can be seen now
          else if (p.new.a_ready && p.new.b_ready && !(was?.a_ready && was?.b_ready)) loadHides(); // the toys were just dropped
        }
        changed();
      })
      .subscribe();
  }

  function stop() {
    if (channel) sb.removeChannel(channel);
    channel = null;
    games.clear();
    hides.clear();
    toys.clear();
    lastSeen.clear();
    changed();
  }

  async function load() {
    const { data, error } = await sb.from("cat_games").select("*").order("id");
    missing = !!error && /does not exist|schema cache|unknown table/i.test(error.message);
    if (error && !missing) toast(tr("Couldn't load games: ") + error.message);
    if (!error) {
      games.clear();
      data.forEach((g) => games.set(g.id, g));
      await loadHides();
    }
    changed();
  }

  async function loadHides() {
    const { data, error } = await sb.from("cat_hides").select("*");
    if (error) return;
    hides.clear();
    data.forEach((h) => hides.set(`${h.game_id}:${h.owner_id}`, h.cats));
    const t = await sb.from("cat_toys").select("*");
    toys.clear();
    (t.data ?? []).forEach((x) => toys.set(`${x.game_id}:${x.owner_id}`, x.toys));
    render();
  }

  async function reloadGame(id) {
    const { data } = await sb.from("cat_games").select("*").eq("id", id).maybeSingle();
    if (data) games.set(id, data);
    changed();
  }

  function changed() {
    render();
    onChange?.();
  }

  // ---------- helpers ----------
  const meId = () => getMe()?.id;
  const otherId = () => getMembers().find((m) => m.user_id !== meId())?.user_id;
  const nameOf = (id) => getMembers().find((m) => m.user_id === id)?.display_name ?? "?";
  const current = () => [...games.values()].sort((a, b) => a.id - b.id).at(-1) ?? null;
  const isA = (g, id) => id === g.a_id;
  const readyOf = (g, id) => (isA(g, id) ? g.a_ready : g.b_ready);
  const petsBy = (g, id) => (isA(g, id) ? g.a_pets : g.b_pets);
  const foundBy = (g, id) => (isA(g, id) ? g.a_found : g.b_found) ?? [];
  const hideOf = (g, id) => hides.get(`${g.id}:${id}`) ?? null;
  const rival = (g) => (g.a_id === meId() ? g.b_id : g.a_id);

  function phaseOf(g) {
    if (!g) return "hide";
    if (g.winner) return "over";
    if (!readyOf(g, meId())) return "hide";
    if (!readyOf(g, rival(g))) return "wait";
    return "play";
  }

  /** 1 when the game is waiting on me (to hide my cats, or to pet), for the badge. */
  function myTurns() {
    const g = current();
    if (missing || !g || g.winner || !meId()) return 0;
    const p = phaseOf(g);
    return p === "hide" || (p === "play" && g.next_id === meId()) ? 1 : 0;
  }

  // ---------- rendering ----------
  /**
   * Draws a garden into `el`.
   * cats:  [{ cat, happy, ghost, sel }] drawn in `catColor`
   * pets:  the pets string shown on top ('h' as hearts in `petColor`, 'm' as grass)
   * onTap: (square) => void, or null for a garden you only look at
   */
  function garden(el, { cats = [], catColor, pets = EMPTY_PETS, petColor, onTap = null, canTap = () => true, seenKey = null }) {
    const before = seenKey ? lastSeen.get(seenKey) : null;
    if (seenKey) lastSeen.set(seenKey, pets);
    el.style.setProperty("--cc", catColor ?? "var(--muted)");
    el.style.setProperty("--pc", petColor ?? "var(--muted)");
    el.classList.toggle("tappable", !!onTap);

    const covered = new Set(cats.filter((x) => x.happy).flatMap((x) => catCells(x.cat)));
    const occupied = new Set(cats.flatMap((x) => catCells(x.cat)));
    const tiles = document.createElement("div");
    tiles.className = "ct-layer ct-tiles";
    const cl = document.createElement("div");
    cl.className = "ct-layer ct-cats";
    const marks = document.createElement("div");
    marks.className = "ct-layer ct-marks";

    for (let i = 0; i < N * N; i++) {
      const t = document.createElement(onTap ? "button" : "span");
      t.className = "ct-tile";
      if (onTap) {
        t.type = "button";
        t.setAttribute("aria-label", tr("Row {r}, column {c}", { r: Math.floor(i / N) + 1, c: (i % N) + 1 }));
        t.disabled = !canTap(i);
        t.addEventListener("click", () => onTap(i));
      }
      if (i === pending) t.classList.add("pending");
      if (occupied.has(i)) t.classList.add("occ");
      tiles.append(t);

      const m = document.createElement("span");
      m.className = "ct-mark";
      const p = pets[i];
      if (p === "h" && !covered.has(i)) m.innerHTML = HEART, m.classList.add("heart");
      else if (p === "m") m.innerHTML = GRASS, m.classList.add("grass");
      else if (TOY_OF[p]) m.innerHTML = catSvg({ k: TOY_OF[p] }), m.classList.add("toy");
      if (p !== "-" && before && before[i] === "-") m.classList.add("new");
      marks.append(m);
    }

    for (const [n, { cat, happy, ghost, sel: picked }] of cats.entries()) {
      const { h, w } = catBox(cat);
      const d = document.createElement("div");
      d.className = "ct-cat" + (happy ? " happy" : "") + (ghost ? " ghost" : "") + (picked ? " sel" : "") + (cat.v ? " v" : "");
      d.style.gridArea = `${cat.r + 1} / ${cat.c + 1} / span ${h} / span ${w}`;
      d.dataset.n = n;
      d.innerHTML = catSvg(cat, happy);
      cl.append(d);
    }
    el.replaceChildren(tiles, cl, marks);
  }

  function renderScore() {
    const wins = new Map();
    for (const g of games.values()) if (g.winner) wins.set(g.winner, (wins.get(g.winner) ?? 0) + 1);
    $("ct-score").replaceChildren(...getMembers().map((m) => {
      const s = document.createElement("span");
      s.className = "g-score-person";
      s.style.setProperty("--c", colorOf.get(m.user_id));
      s.innerHTML = "<b></b><span></span>";
      s.querySelector("b").textContent = wins.get(m.user_id) ?? 0;
      s.querySelector("span").textContent = m.display_name;
      return s;
    }));
  }

  /** The five cats and three toys in the other garden, the ones found ticked off. */
  function renderLeft(g) {
    const found = foundBy(g, meId()).map((c) => c.k);
    const pets = petsBy(g, meId());
    $("ct-left").replaceChildren(...[...ORDER, ...Object.keys(TOYS)].map((k) => {
      const done = k in TOYS ? pets.includes(TOYS[k]) : found.includes(k);
      const s = document.createElement("span");
      s.className = "ct-chip" + (done ? " done" : "");
      s.style.setProperty("--c", colorOf.get(rival(g)));
      if (k === "loaf") s.classList.add("loaf");
      else if (k in TOYS) s.classList.add("toy");
      else s.style.setProperty("--len", LEN[k]);
      s.innerHTML = `<i>${catSvg({ k, v: false, r: 0, c: 0 }, done)}</i><span></span>`;
      s.querySelector("span").textContent = kindName(k);
      return s;
    }));
  }

  function setStatus(text, color) {
    $("ct-status").textContent = text;
    $("ct-status").style.setProperty("--c", color ?? "var(--muted)");
  }

  function render() {
    if (!meId() || !$("ct-body")) return;
    $("ct-missing").hidden = !missing;
    $("ct-body").hidden = missing;
    if (missing) return;

    const g = current();
    const phase = phaseOf(g);
    const me = meId();
    const myColor = colorOf.get(me);
    renderScore();
    $("ct-skin").setAttribute("aria-checked", String(skin === "dogs"));
    $("ct-mine-title").textContent = tr("Your {animals}", { animals: animals() });

    $("ct-ready").hidden = $("ct-shuffle").hidden = phase !== "hide";
    $("ct-again").hidden = phase !== "over";
    $("ct-restart").hidden = !(phase === "play" || phase === "wait") || !g;
    $("ct-left").hidden = !(phase === "play" || phase === "over");
    $("ct-mine-wrap").hidden = !(phase === "play" || phase === "over");
    const hint = $("ct-hint");
    hint.hidden = phase !== "hide";
    $("ct-garden-title").hidden = phase !== "play" && phase !== "over";

    $("ct-garden").classList.toggle("placing", phase === "hide");
    if (phase === "hide") {
      setStatus(tr("Hide your {animals}", { animals: animals() }), myColor);
      hint.textContent = tr("Drag one to move it, or tap it then tap a square. Tap it again to turn it.") + " " +
        (skin === "dogs"
          ? tr("Once you've both hidden yours, 3 toys get dropped at random in each garden. Find one and you get another turn, plus: 🎾 the tennis ball rolls to one of them and pets it, 🦴 the bone pets the squares around it too, 🧸 the stuffed animal is just the extra turn.")
          : tr("Once you've both hidden yours, 3 toys get dropped at random in each garden. Find one and you get another turn, plus: 🧶 the yarn ball rolls to one of them and pets it, 🪶 the feather pets the squares around it too, 🐭 the mouse is just the extra turn.")) +
        (g && readyOf(g, rival(g)) ? " " + tr("{name} has hidden {theirs} already.", { name: nameOf(rival(g)), theirs: tr(POSSESSIVE[nameOf(rival(g))]?.[1] ?? "theirs") }) : "");
      $("ct-ready").disabled = busy || !otherId();
      garden($("ct-garden"), {
        cats: draft.map((cat, i) => ({ cat, sel: i === sel })),
        catColor: myColor,
        onTap: placeTap,
      });
      return;
    }

    const mine = hideOf(g, me) ?? [];
    if (phase === "wait") {
      setStatus(tr("Waiting for {name} to hide {their} {animals}", { name: nameOf(rival(g)), their: tr(POSSESSIVE[nameOf(rival(g))]?.[0] ?? "their"), animals: animals() }), colorOf.get(rival(g)));
      garden($("ct-garden"), { cats: mine.map((cat) => ({ cat })), catColor: myColor });
      return;
    }

    // play / over: their garden on top, mine below
    const other = rival(g);
    const myPets = petsBy(g, me);
    const found = foundBy(g, me);
    if (phase === "over") {
      setStatus(g.winner === me
        ? tr("You petted all of {name}'s {animals}! 🎉", { name: nameOf(other), animals: animals() })
        : tr("{name} petted all your {animals}", { name: nameOf(other), animals: animals() }), colorOf.get(g.winner));
    } else if (g.next_id === me) {
      setStatus(tr("Your turn: find {name}'s {animals}", { name: nameOf(other), animals: animals() }), myColor);
    } else {
      setStatus(tr("{name} is looking for your {animals}", { name: nameOf(other), animals: animals() }), colorOf.get(other));
    }
    $("ct-garden-title").textContent = tr("{name}'s garden", { name: nameOf(other) });
    renderLeft(g);

    const theirs = phase === "over" ? [
      ...(hideOf(g, other) ?? []),
      ...(toys.get(`${g.id}:${other}`) ?? []).filter((t) => myPets[catCells(t)[0]] === "-"),
    ] : [];
    const myTurn = phase === "play" && g.next_id === me && !busy;
    garden($("ct-garden"), {
      cats: [
        ...found.map((cat) => ({ cat, happy: true })),
        ...theirs.filter((c) => !found.some((f) => same(f, c))).map((cat) => ({ cat, ghost: true })),
      ],
      catColor: colorOf.get(other),
      pets: myPets,
      petColor: myColor,
      onTap: phase === "play" ? tapPet : null,
      canTap: (i) => myTurn && myPets[i] === "-",
      seenKey: `${g.id}:${me}`,
    });
    $("ct-garden").classList.toggle("waiting", !myTurn);

    const petted = foundBy(g, other);
    const theirPets = petsBy(g, other);
    garden($("ct-mine"), {
      cats: [
        ...mine.map((cat) => ({ cat, happy: petted.some((f) => same(f, cat)) })),
        // my toys they haven't found yet (faded once it's over)
        ...(toys.get(`${g.id}:${me}`) ?? []).filter((t) => theirPets[catCells(t)[0]] === "-").map((cat) => ({ cat, ghost: phase === "over" })),
      ],
      catColor: myColor,
      pets: theirPets,
      petColor: colorOf.get(other),
      seenKey: `${g.id}:${other}`,
    });
  }

  // ---------- hiding ----------
  function fits(cat, skip) {
    const cells = catCells(cat);
    if (!cells) return false;
    const taken = new Set(draft.flatMap((x, j) => (j === skip ? [] : catCells(x))));
    return cells.every((x) => !taken.has(x));
  }

  /** Keeps a cat inside the garden: pushed back in if it would stick out. */
  function clamp(cat) {
    const { h, w } = catBox(cat);
    return { ...cat, r: Math.min(cat.r, N - h), c: Math.min(cat.c, N - w) };
  }

  function placeTap(i) {
    if (dragged) return; // that click ended a drag
    const at = draft.findIndex((x) => catCells(x).includes(i));
    if (at >= 0 && at !== sel) {
      sel = at;
    } else if (at >= 0) {
      const cat = draft[at];
      if (cat.k in LEN) {
        const turned = clamp({ ...cat, v: !cat.v });
        if (fits(turned, at)) draft[at] = turned;
        else toast(tr("No room to turn it there"));
      }
    } else if (sel != null) {
      const moved = clamp({ ...draft[sel], r: Math.floor(i / N), c: i % N });
      if (fits(moved, sel)) draft[sel] = moved;
      else toast(tr("No room there"));
    }
    if (navigator.vibrate) navigator.vibrate(8);
    render();
  }

  // ---------- dragging (as well as tap, then tap) ----------
  let drag = null;     // { n, dr, dc, x, y, moved, to }
  let dragged = false; // a drag just ended: ignore the click that follows

  /** The square under a point of the screen, or -1. */
  function cellAt(x, y) {
    const box = $("ct-garden").querySelector(".ct-tiles")?.getBoundingClientRect();
    if (!box) return -1;
    const c = Math.floor(((x - box.left) / box.width) * N), r = Math.floor(((y - box.top) / box.height) * N);
    return r < 0 || c < 0 || r >= N || c >= N ? -1 : r * N + c;
  }

  $("ct-garden").addEventListener("pointerdown", (e) => {
    if (!$("ct-garden").classList.contains("placing") || busy) return;
    const i = cellAt(e.clientX, e.clientY);
    const n = draft.findIndex((x) => catCells(x).includes(i));
    if (n < 0) return;
    drag = { n, dr: Math.floor(i / N) - draft[n].r, dc: (i % N) - draft[n].c, x: e.clientX, y: e.clientY, moved: false, to: null };
  });

  $("ct-garden").addEventListener("pointermove", (e) => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 8) return;
    if (!drag.moved) {
      drag.moved = true;
      // only now, so a plain tap still reaches the square's button
      try { $("ct-garden").setPointerCapture(e.pointerId); } catch {}
      sel = drag.n;
      render(); // show it picked up
    }
    const i = cellAt(e.clientX, e.clientY);
    if (i < 0) return;
    const to = clamp({ ...draft[drag.n], r: Math.floor(i / N) - drag.dr, c: (i % N) - drag.dc });
    to.r = Math.max(0, to.r);
    to.c = Math.max(0, to.c);
    drag.to = to;
    const el = $("ct-garden").querySelector(`.ct-cat[data-n="${drag.n}"]`);
    if (el) {
      const { h, w } = catBox(to);
      el.style.gridArea = `${to.r + 1} / ${to.c + 1} / span ${h} / span ${w}`;
      el.classList.add("dragging");
      el.classList.toggle("blocked", !fits(to, drag.n));
    }
  });

  function endDrag() {
    if (!drag) return;
    const { n, moved, to } = drag;
    drag = null;
    if (!moved) return; // a plain tap: the click handles it
    dragged = true;
    setTimeout(() => (dragged = false), 0);
    if (to && fits(to, n)) {
      draft[n] = to;
      if (navigator.vibrate) navigator.vibrate(8);
    } else if (to) {
      toast(tr("No room there"));
    }
    render();
  }
  $("ct-garden").addEventListener("pointerup", endDrag);
  $("ct-garden").addEventListener("pointercancel", () => {
    drag = null;
    render();
  });

  function shuffle() {
    draft = randomLayout();
    sel = null;
    render();
  }

  /** Inserts a new game where `aId` pets first. */
  async function newGame(aId) {
    const bId = getMembers().find((m) => m.user_id !== aId)?.user_id;
    if (!bId) return null;
    busy = true;
    const { data, error } = await sb.from("cat_games")
      .insert({ a_id: aId, b_id: bId, next_id: aId }).select().single();
    busy = false;
    if (error) {
      toast(tr("Couldn't start a game: ") + error.message);
      render();
      return null;
    }
    games.set(data.id, data);
    changed();
    return data;
  }

  async function ready() {
    if (busy || !validLayout(draft)) return;
    let g = current();
    if (!g || g.winner) g = await newGame(meId()); // first one hiding pets first
    if (!g) return;
    busy = true;
    render();
    const cats = draft.map(({ k, r, c, v }) => ({ k, r, c, v: !!v }));
    const { error } = await sb.rpc("cat_hide", { g_id: g.id, g_cats: cats });
    busy = false;
    if (error) {
      toast(tr("Couldn't hide your {animals}: ", { animals: animals() }) + error.message);
      return load();
    }
    hides.set(`${g.id}:${meId()}`, cats);
    draft = randomLayout();
    sel = null;
    await reloadGame(g.id);
  }

  // ---------- petting ----------
  async function tapPet(i) {
    const g = current();
    if (busy || !g || g.winner || g.next_id !== meId() || petsBy(g, meId())[i] !== "-") return;
    busy = true;
    pending = i;
    render();
    const { data, error } = await sb.rpc("cat_pet", { g_id: g.id, cell: i });
    busy = false;
    pending = null;
    if (error) {
      toast(tr("Couldn't pet: ") + error.message);
      return load();
    }
    if (navigator.vibrate) navigator.vibrate(data === "miss" ? 10 : [15, 50, 15]);
    const before = foundBy(g, meId()).length;
    await reloadGame(g.id);
    const now = games.get(g.id);
    const finished = foundBy(now, meId()).slice(before).map((c) => kindName(c.k));
    const done = finished.length && !now.winner ? " " + tr("{cat} petted all over! 💕", { cat: finished.join(", ") }) : "";
    const msg = (skin === "dogs" ? {
      yarn: tr("🎾 A tennis ball! It rolled to one of them."),
      feather: tr("🦴 A bone! The squares around it got petted too."),
      mouse: tr("🧸 A stuffed animal!"),
    } : {
      yarn: tr("🧶 A yarn ball! It rolled to one of them."),
      feather: tr("🪶 A feather! The squares around it got petted too."),
      mouse: tr("🐭 A toy mouse!"),
    })[data];
    if (msg) toast(msg + done + " " + tr("Have another turn"));
    else if (data === "whole" && done) toast(done.trim() + " " + tr("Have another turn"));
    else if (data === "pet") toast(tr("Found one! Pet it some more 🐾"));
  }

  // last game's second player pets first next time
  const again = () => newGame(current()?.b_id ?? meId());

  // ---------- buttons ----------
  $("ct-skin").addEventListener("click", () => {
    const v = skin === "dogs" ? "cats" : "dogs";
    skin = v;
    try { localStorage.setItem("duo-cats-skin", v); } catch {}
    lastSeen.clear();
    render();
  });
  $("ct-ready").addEventListener("click", ready);
  $("ct-shuffle").addEventListener("click", shuffle);
  $("ct-again").addEventListener("click", again);
  $("ct-restart").addEventListener("click", () => {
    if (confirm(tr("Give up this {game} game and start a new one? It won't count.", { game: "Pets" }))) again();
  });

  return { start, stop, load, render, myTurns };
}
