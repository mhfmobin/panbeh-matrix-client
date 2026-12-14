// SVG pictures, the parts that need no DOM (svg.ts has the rest). A Matrix server can't make a thumbnail of an SVG (and
// mustn't serve one as a thumbnail), so Panbeh shows the file itself, cleaned first, and sends a PNG preview with it.

export const SVG_TYPE = "image/svg+xml";
export const SVG_NS = "http://www.w3.org/2000/svg";
/** Bigger SVGs wait for a tap instead of showing by themselves: drawing a huge vector can stall the app. */
export const SVG_AUTO_MAX = 1024 * 1024;
/** Shortest the longer side of an SVG is shown at: a 24px icon is a vector, so it's drawn big and sharp, not tiny. */
export const SVG_MIN_SIDE = 512;

export const isSvgType = (t: unknown) => typeof t === "string" && /^image\/svg\+xml\s*(;|$)/i.test(t);

/** A picture message (m.image or sticker) whose file is an SVG: by its stated type, else (none stated) by its name. */
export function isSvgContent(c: { msgtype?: string; info?: Record<string, unknown>; filename?: unknown; body?: unknown }) {
  const type = c.info?.mimetype;
  if (typeof type === "string" && type) return isSvgType(type);
  const name = typeof c.filename === "string" ? c.filename : typeof c.body === "string" ? c.body : "";
  return /\.svg$/i.test(name);
}

/** Whether text starts as an SVG document: maybe a BOM, an XML declaration, comments and a doctype, then <svg. */
export const looksSvg = (head: string) =>
  /^﻿?\s*(<\?xml[^>]*\?>\s*)?((<!--[\s\S]*?-->|<!DOCTYPE\s[^[>]*(\[[\s\S]*?\])?\s*>)\s*)*<svg[\s>/]/i.test(head);

/** The same, from a file's first bytes. */
export const looksSvgBytes = (b: Uint8Array) => looksSvg(new TextDecoder().decode(b.subarray(0, 8192)));

const UNITS: Record<string, number> = { "": 1, px: 1, pt: 4 / 3, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4 };
/** An absolute length in px; null for none, percentages and em-like units (they depend on where it's drawn). */
export function svgLength(v: string | null | undefined): number | null {
  const m = v?.trim().match(/^([+]?\d*\.?\d+(?:e[+-]?\d+)?)\s*(px|pt|pc|in|cm|mm)?$/i);
  if (!m) return null;
  const n = +m[1] * UNITS[(m[2] ?? "").toLowerCase()];
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** The viewBox's width and height; null if it isn't four numbers with a positive size. */
export function viewBoxSize(v: string | null | undefined): { w: number; h: number } | null {
  const n = v?.trim().split(/[\s,]+/).map(Number);
  return n?.length === 4 && n.every(Number.isFinite) && n[2] > 0 && n[3] > 0 ? { w: n[2], h: n[3] } : null;
}

/** An SVG's own size, from its root's width and height, a missing one filled from the viewBox's shape; else the
 *  viewBox's size. Null if neither gives one (it'd draw at the browser's 300×150). */
export function svgSize(width: string | null | undefined, height: string | null | undefined, viewBox: string | null | undefined) {
  const w = svgLength(width), h = svgLength(height), vb = viewBoxSize(viewBox);
  if (w && h) return { w, h };
  if (vb) return w ? { w, h: (w * vb.h) / vb.w } : h ? { w: (h * vb.w) / vb.h, h } : vb;
  return null;
}

/** The size to give an SVG so its longer side is at least `min`, same shape; whole pixels. */
export function grownSize(s: { w: number; h: number }, min = SVG_MIN_SIDE) {
  const k = Math.max(1, min / Math.max(s.w, s.h));
  return { w: Math.max(1, Math.round(s.w * k)), h: Math.max(1, Math.round(s.h * k)) };
}

/** The size to draw at so the longer side is exactly `side`, same shape (a vector scales either way). */
export function sideSize(s: { w: number; h: number }, side: number) {
  const k = side / Math.max(s.w, s.h);
  return { w: Math.max(1, Math.round(s.w * k)), h: Math.max(1, Math.round(s.h * k)) };
}

/** A link an SVG may keep: to a part of itself, or a raster picture embedded in it. Nothing from the network. */
export const safeSvgRef = (v: string) => /^#|^data:image\/(png|jpe?g|gif|webp|avif|bmp);/i.test(v.trim());

/** CSS with no @import and no url() but ones that safeSvgRef allows (those that don't become `none`). */
export function scrubCss(css: string) {
  return css
    .replace(/@import\b[^;]*;?/gi, "")
    .replace(/url\(\s*(['"]?)([^)'"]*)\1\s*\)/gi, (all, _q, ref: string) => (safeSvgRef(ref) ? all : "none"));
}
