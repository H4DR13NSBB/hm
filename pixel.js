// =============================================================================
// Pixel codec: turn a photo into pixel art and then into plain text (a PNG in
// base64) short enough to paste in a WhatsApp message, and turn that text back
// into the picture. Same format as the standalone pixel_codec.html, so codes
// made with either one open in the other.
// =============================================================================

import { tr } from "./i18n.js";

const TEXT_LIMIT = 65536;   // WhatsApp's message length
const MAX_SOURCE_PX = 1200; // shrink big phone photos before working on them

export function createPixel({ toast }) {
  const $ = (id) => document.getElementById(id);
  let image = null;

  // ---------- encode / decode toggle ----------
  function showMode(mode) {
    for (const b of $("px-segs").querySelectorAll("[data-pxseg]")) {
      b.setAttribute("aria-selected", String(b.dataset.pxseg === mode));
    }
    $("px-encode").hidden = mode !== "encode";
    $("px-decode").hidden = mode !== "decode";
  }
  $("px-segs").addEventListener("click", (e) => {
    const mode = e.target.closest("[data-pxseg]")?.dataset.pxseg;
    if (mode) showMode(mode);
  });

  // ---------- picking a photo ----------
  $("px-pick").addEventListener("click", () => $("px-file").click());
  $("px-file").addEventListener("change", () => {
    const file = $("px-file").files[0];
    $("px-file").value = "";
    if (!file || !file.type.startsWith("image/")) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { image = img; render(); URL.revokeObjectURL(url); };
    img.onerror = () => { toast(tr("Couldn't open that picture.")); URL.revokeObjectURL(url); };
    img.src = url;
  });

  // ---------- block size ----------
  const blockSize = () => parseInt($("px-size").value, 10);
  function syncSize() {
    const v = blockSize();
    $("px-size-val").textContent = v;
    for (const b of $("px-presets").querySelectorAll("button")) {
      b.setAttribute("aria-selected", String(+b.dataset.size === v));
    }
  }
  $("px-presets").addEventListener("click", (e) => {
    const size = e.target.closest("[data-size]")?.dataset.size;
    if (!size) return;
    $("px-size").value = size;
    syncSize();
    if (image) render();
  });
  $("px-size").addEventListener("input", () => { syncSize(); if (image) render(); });

  function scaled(source, maxPx) {
    let W = source.naturalWidth || source.width;
    let H = source.naturalHeight || source.height;
    if (Math.max(W, H) > maxPx) {
      const r = maxPx / Math.max(W, H);
      W = Math.max(1, Math.round(W * r));
      H = Math.max(1, Math.round(H * r));
    }
    const c = document.createElement("canvas");
    c.width = W; c.height = H;
    c.getContext("2d").drawImage(source, 0, 0, W, H);
    return c;
  }

  const wrap = (b64) => b64.match(/.{1,76}/g).join("\n");

  // ---------- pixelate + encode ----------
  function render() {
    const bs = blockSize();
    const src = scaled(image, MAX_SOURCE_PX);
    const W = src.width, H = src.height;
    const data = src.getContext("2d").getImageData(0, 0, W, H).data;

    const pix = document.createElement("canvas");
    pix.width = W; pix.height = H;
    const ctx = pix.getContext("2d");
    for (let y = 0; y < H; y += bs) {
      for (let x = 0; x < W; x += bs) {
        let r = 0, g = 0, b = 0, a = 0, n = 0;
        for (let dy = 0; dy < bs && y + dy < H; dy++) {
          for (let dx = 0; dx < bs && x + dx < W; dx++) {
            const i = ((y + dy) * W + (x + dx)) * 4;
            r += data[i]; g += data[i + 1]; b += data[i + 2]; a += data[i + 3];
            n++;
          }
        }
        ctx.fillStyle = `rgba(${Math.round(r / n)},${Math.round(g / n)},${Math.round(b / n)},${a / n / 255})`;
        ctx.fillRect(x, y, Math.min(bs, W - x), Math.min(bs, H - y));
      }
    }

    // shrink until the text fits in one message
    let out = pix, scale = 1, text;
    for (;;) {
      text = wrap(out.toDataURL("image/png").split(",")[1]);
      if (text.length <= TEXT_LIMIT || scale < 0.1) break;
      scale *= Math.sqrt(TEXT_LIMIT / text.length) * 0.9;
      out = scaled(pix, Math.max(1, Math.round(Math.max(W, H) * scale)));
    }

    const preview = $("px-preview");
    preview.width = out.width; preview.height = out.height;
    preview.getContext("2d").drawImage(out, 0, 0);

    $("px-result").hidden = false;
    $("px-pick").textContent = tr("Pick another photo");
    $("px-text").value = text;
    const count = $("px-count");
    count.textContent = tr("{n} / {max} characters", {
      n: text.length.toLocaleString(), max: TEXT_LIMIT.toLocaleString(),
    });
    count.classList.toggle("over", text.length > TEXT_LIMIT);
    $("px-note").textContent = scale < 0.99
      ? tr("Shrunk to {p}% so it fits in one WhatsApp message.", { p: Math.round(scale * 100) })
      : "";
  }

  // ---------- copy / share the text ----------
  $("px-copy").addEventListener("click", async () => {
    const ta = $("px-text");
    try {
      await navigator.clipboard.writeText(ta.value);
      toast(tr("Copied ✓"));
    } catch {
      ta.select();
      ta.setSelectionRange(0, ta.value.length); // iOS needs this
      try { document.execCommand("copy"); toast(tr("Copied ✓")); }
      catch { toast(tr("Couldn't copy. Select the text and copy it yourself.")); }
    }
  });
  if (navigator.share) {
    $("px-share").hidden = false;
    $("px-share").addEventListener("click", () => {
      navigator.share({ text: $("px-text").value }).catch(() => {});
    });
  }

  // ---------- decode ----------
  $("px-paste").addEventListener("click", async () => {
    try {
      $("px-input").value = await navigator.clipboard.readText();
      decode();
    } catch {
      toast(tr("Can't paste from here. Tap the box and paste."));
    }
  });
  $("px-decode-btn").addEventListener("click", decode);

  function decode() {
    const b64 = $("px-input").value.replace(/^data:image\/\w+;base64,/, "").replace(/\s+/g, "");
    const status = $("px-status");
    status.classList.remove("err");
    if (!b64) {
      status.textContent = tr("Paste the text first.");
      status.classList.add("err");
      return;
    }
    const url = "data:image/png;base64," + b64;
    const img = new Image();
    img.onload = () => {
      $("px-decoded").src = url;
      $("px-decoded-wrap").hidden = false;
      status.textContent = tr("Here it is: {w} × {h} px", { w: img.naturalWidth, h: img.naturalHeight });
    };
    img.onerror = () => {
      $("px-decoded-wrap").hidden = true;
      status.textContent = tr("That didn't work. Make sure you pasted all of the text.");
      status.classList.add("err");
    };
    img.src = url;
  }

  $("px-save").addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = $("px-decoded").src;
    a.download = "pixel.png";
    a.click();
  });

  return {
    open() {
      showMode("encode");
      syncSize();
      window.openAppPage("pixel");
    },
  };
}
