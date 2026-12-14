// SVG pictures, the DOM side: cleaning one before it's shown, and drawing one to a canvas (previews, avatars).
// An SVG is shown only in an <img>, which already runs no scripts and loads nothing from the network; cleaning is the
// second wall, and keeps a saved or shared copy of what was shown harmless too. The file as sent is kept for Save.
import DOMPurify from "dompurify";
import { SVG_NS, SVG_TYPE, grownSize, looksSvg, safeSvgRef, scrubCss, sideSize, svgSize } from "./svgCore.ts";

// its own instance (the message-HTML hooks in Message.tsx are on the default one), made on first use: this module is
// imported where there's no window too (heic.ts, under tests)
let purify: ReturnType<typeof DOMPurify> | undefined;
function purifier() {
  if (purify) return purify;
  const p = DOMPurify(window);
  p.addHook("uponSanitizeAttribute", (_n, d) => {
    const name = d.attrName.toLowerCase();
    if (name === "href" || name === "xlink:href" || name === "src") { if (!safeSvgRef(d.attrValue)) d.keepAttr = false; }
    else if (/url\(|@import/i.test(d.attrValue)) d.attrValue = scrubCss(d.attrValue); // style="…", fill="url(…)"
  });
  p.addHook("uponSanitizeElement", (n, d) => {
    if (d.tagName === "style") n.textContent = scrubCss(n.textContent ?? "");
  });
  return purify = p;
}
const CONFIG = {
  USE_PROFILES: { svg: true, svgFilters: true },
  // embedded HTML, links and scripts go; an <a>'s drawing stays
  FORBID_TAGS: ["foreignobject", "a", "script", "iframe", "audio", "video"],
  ADD_TAGS: ["use"], // icon sprites reuse their own shapes; the href check above keeps it inside the file
  RETURN_DOM_FRAGMENT: true as const,
};

/** `text` as a clean SVG, sized: no scripts, handlers, links, embedded HTML or outside references. The root gets a width
 *  and height (its longer side at least SVG_MIN_SIDE, a viewBox added so it scales), so it shows the same everywhere.
 *  Null if it isn't a well-formed SVG. */
export function cleanSvg(text: string): { svg: string; w: number; h: number } | null {
  if (/<!ENTITY/i.test(text)) return null; // entities can blow up into gigabytes; real drawings don't use them
  const doc = new DOMParser().parseFromString(text, SVG_TYPE);
  const root = doc.documentElement;
  if (root?.localName !== "svg" || root.namespaceURI !== SVG_NS || doc.getElementsByTagName("parsererror").length) return null;
  const svg = purifier().sanitize(root, CONFIG).firstElementChild;
  if (svg?.localName !== "svg" || svg.namespaceURI !== SVG_NS) return null;
  const own = svgSize(svg.getAttribute("width"), svg.getAttribute("height"), svg.getAttribute("viewBox"));
  let size = { w: 300, h: 150 }; // what a browser gives an SVG that says nothing
  if (own) {
    if (!svg.hasAttribute("viewBox")) svg.setAttribute("viewBox", `0 0 ${own.w} ${own.h}`);
    size = grownSize(own);
    svg.setAttribute("width", String(size.w));
    svg.setAttribute("height", String(size.h));
  }
  return { svg: new XMLSerializer().serializeToString(svg), ...size };
}

/** If `b` is an SVG (by its bytes; its stated type may be missing or wrong), a clean copy typed as one; null if it isn't.
 *  Throws for one that can't be cleaned. */
export async function svgViewable(b: Blob): Promise<Blob | null> {
  if (!looksSvg(await b.slice(0, 8192).text())) return null;
  const clean = cleanSvg(await b.text());
  if (!clean) throw new Error("bad SVG");
  return new Blob([clean.svg], { type: SVG_TYPE });
}

/** A picked file that is an SVG: by type, else by name or (no type given) by its bytes. */
export const isSvgFile = async (f: File) =>
  f.type === SVG_TYPE || (!/^image\/(?!svg)/.test(f.type) && (/\.svg$/i.test(f.name) || ((!f.type || f.type === "application/octet-stream") && looksSvg(await f.slice(0, 8192).text()))));

/** An SVG drawn onto a canvas, its longer side `side` px, transparent around the drawing. Its own (shown) size comes too.
 *  Null if it isn't a well-formed SVG or won't draw. */
export async function drawSvg(b: Blob, side: number): Promise<{ canvas: HTMLCanvasElement; w: number; h: number } | null> {
  const clean = cleanSvg(await b.text());
  if (!clean) return null;
  const url = URL.createObjectURL(new Blob([clean.svg], { type: SVG_TYPE }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const s = sideSize(clean, side);
    const canvas = Object.assign(document.createElement("canvas"), { width: s.w, height: s.h });
    canvas.getContext("2d")!.drawImage(img, 0, 0, s.w, s.h);
    return { canvas, w: clean.w, h: clean.h };
  } catch { return null; } finally { URL.revokeObjectURL(url); }
}

/** A picked SVG as a PNG, its longer side `side` px (profile and room photos: many apps can't show an SVG one). */
export async function svgToPng(f: File, side = 512): Promise<File | null> {
  const d = await drawSvg(f, side);
  const blob = d && await new Promise<Blob | null>((r) => d.canvas.toBlob(r, "image/png"));
  return blob && new File([blob], f.name.replace(/\.svg$/i, "") + ".png", { type: "image/png" });
}
