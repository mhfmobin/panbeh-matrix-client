// Deleting: the message turns to dust (Telegram's). Each bubble becomes a grid of particles in its own colours (its text
// in the text colour, photos from their pixels), is hidden, and blows away on one canvas over the screen while its row
// folds shut underneath, so the redaction that follows removes a row of no height. Any number of messages share the loop.
import { rtl } from "../i18n.ts";
import { reducedMotion } from "./useDismiss.ts";

const D = 650, CAP = 1200, FOLD = 200; // ms the dust lives; particles per delete; ms the row takes to fold (= the delete's wait)
type Dot = { x: number; y: number; vx: number; vy: number; at: number; c: string; s: number };
let dots: Dot[] = [], cv: HTMLCanvasElement | null = null;

/** Small copies of the bubble's pictures to read colours from; cross-origin ones (tainted) are left to the bubble colour. */
function pictures(b: HTMLElement) {
  return [...b.querySelectorAll<HTMLImageElement | HTMLCanvasElement | HTMLVideoElement>("img, canvas, video")].flatMap((el) => {
    const r = el.getBoundingClientRect(), w = Math.min(64, Math.ceil(r.width)), h = Math.ceil(w * r.height / r.width);
    if (!w || !h) return [];
    try {
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      const x = c.getContext("2d", { willReadFrequently: true })!;
      x.drawImage(el, 0, 0, w, h);
      return [{ r, w, h, px: x.getImageData(0, 0, w, h).data }];
    } catch { return []; }
  });
}

/** Dust the bubbles of these .msg rows and fold the rows. Returns the undo, for a delete that failed. */
export function dust(msgs: HTMLElement[]): () => void {
  if (reducedMotion()) return () => {};
  const W = innerWidth, H = innerHeight;
  const bubbles = msgs.flatMap((m) => [...m.querySelectorAll<HTMLElement>(".bubble")])
    .map((b) => ({ b, R: b.getBoundingClientRect() })).filter(({ R }) => R.bottom > 0 && R.top < H && R.width > 0);
  const S = Math.max(2.5, Math.sqrt(bubbles.reduce((a, { R }) => a + R.width * R.height, 0) / CAP)); // grid step: the cap scales it
  const now = performance.now(), dir = rtl ? 1 : -1; // it blows from the reading start: the right in RTL
  for (const { b, R } of bubbles) {
    const cs = getComputedStyle(b), rad = Math.min(parseFloat(cs.borderTopLeftRadius) || 0, R.width / 2, R.height / 2);
    const fill = cs.backgroundColor === "rgba(0, 0, 0, 0)" ? cs.color : cs.backgroundColor, lines: { r: DOMRect; ink: string }[] = [];
    for (const t of b.querySelectorAll<HTMLElement>(".msg-text")) {
      const rng = document.createRange(), ink = getComputedStyle(t).color;
      rng.selectNodeContents(t);
      for (const r of rng.getClientRects()) lines.push({ r, ink });
    }
    const pics = pictures(b);
    const outside = (x: number, y: number) => { // in a rounded corner
      const cx = Math.min(Math.max(x, rad), R.width - rad), cy = Math.min(Math.max(y, rad), R.height - rad);
      return (x - cx) ** 2 + (y - cy) ** 2 > rad * rad;
    };
    for (let y = 0; y < R.height; y += S) for (let x = 0; x < R.width; x += S) {
      if (outside(x, y)) continue;
      const ax = R.left + x, ay = R.top + y;
      const p = pics.find(({ r }) => ax >= r.left && ax < r.right && ay >= r.top && ay < r.bottom);
      const l = lines.find(({ r }) => ax >= r.left && ax <= r.right && ay >= r.top + r.height * 0.2 && ay <= r.bottom - r.height * 0.2);
      let c = l && Math.random() < 0.45 ? l.ink : fill;
      if (p) {
        const i = (Math.floor((ay - p.r.top) / p.r.height * p.h) * p.w + Math.floor((ax - p.r.left) / p.r.width * p.w)) * 4;
        if (p.px[i + 3]) c = `rgb(${p.px[i]},${p.px[i + 1]},${p.px[i + 2]})`;
      }
      const k = x / R.width; // reading start first
      dots.push({ x: ax, y: ay, vx: dir * (30 + Math.random() * 70), vy: -(20 + Math.random() * 70), c, s: S,
        at: now + ((rtl ? 1 - k : k) * 0.4 + Math.random() * 0.05) * D });
    }
  }
  const hidden = msgs.flatMap((m) => [...m.querySelectorAll<HTMLElement>(".bubble, .reactions")]);
  hidden.forEach((e) => { e.style.visibility = "hidden"; });
  const folds = msgs.map((m) => { const row = m.closest<HTMLElement>(".row") ?? m, h = row.offsetHeight + "px";
    return row.animate([{ height: h, overflow: "hidden" }, { height: "0px", overflow: "hidden" }], { duration: FOLD, easing: "ease-in-out", fill: "forwards" }); });
  if (!cv) {
    cv = document.createElement("canvas");
    cv.className = "dust";
    document.body.append(cv);
    requestAnimationFrame(frame);
  }
  const dpr = devicePixelRatio || 1;
  if (cv.width !== W * dpr || cv.height !== H * dpr) { cv.width = W * dpr; cv.height = H * dpr; }
  return () => { hidden.forEach((e) => { e.style.visibility = ""; }); folds.forEach((f) => f.cancel()); };
}

const LIFE = 0.55 * D;
function frame(now: number) {
  const ctx = cv!.getContext("2d")!, dpr = cv!.width / innerWidth;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, innerWidth, innerHeight);
  dots = dots.filter((p) => now - p.at < LIFE);
  for (const p of dots) {
    const e = Math.max(0, (now - p.at) / LIFE), ee = e * (2 - e), s = p.s * (1 - e * 0.5);
    ctx.globalAlpha = 1 - e;
    ctx.fillStyle = p.c;
    ctx.fillRect(p.x + p.vx * ee, p.y + p.vy * ee - 10 * e * e, s, s);
  }
  if (dots.length) requestAnimationFrame(frame);
  else { cv!.remove(); cv = null; }
}
