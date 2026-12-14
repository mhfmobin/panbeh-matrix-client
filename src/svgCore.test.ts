import { test } from "node:test";
import assert from "node:assert/strict";
import { grownSize, isSvgContent, isSvgType, looksSvg, looksSvgBytes, safeSvgRef, scrubCss, sideSize, svgLength, svgSize, viewBoxSize } from "./svgCore.ts";

test("SVG files are told by their first bytes", () => {
  for (const s of [
    '<svg xmlns="http://www.w3.org/2000/svg"/>',
    '﻿  <?xml version="1.0" encoding="UTF-8"?>\n<svg>',
    '<?xml version="1.0"?><!-- Generator: Inkscape --><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n<svg width="1">',
    "<!DOCTYPE svg [ <!ATTLIST svg x CDATA #IMPLIED> ]><svg>",
    "<SVG\tviewBox='0 0 1 1'>",
  ]) assert.ok(looksSvg(s), s);
  for (const s of ["<html><svg>", "<svgfoo>", "hello <svg>", "\x89PNG\r\n", "<?xml version='1.0'?><rss>", ""]) assert.ok(!looksSvg(s), s);
  assert.ok(looksSvgBytes(new TextEncoder().encode("<svg xmlns='x'><rect/></svg>")));
  assert.ok(!looksSvgBytes(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])));
});

test("an SVG picture message is known by its type, else its name", () => {
  assert.ok(isSvgType("image/svg+xml"));
  assert.ok(isSvgType("image/SVG+XML; charset=utf-8"));
  assert.ok(!isSvgType("image/svg+xmlfoo") && !isSvgType("image/png") && !isSvgType(undefined));
  assert.ok(isSvgContent({ msgtype: "m.image", body: "a.png", info: { mimetype: "image/svg+xml" } }));
  assert.ok(!isSvgContent({ msgtype: "m.image", body: "a.svg", info: { mimetype: "image/png" } }));
  assert.ok(isSvgContent({ msgtype: "m.image", body: "Logo.SVG" }));
  assert.ok(isSvgContent({ msgtype: "m.image", body: "caption", filename: "x.svg", info: {} }));
  assert.ok(!isSvgContent({ msgtype: "m.image", body: "x.jpg" }));
});

test("sizes come from width/height, else the viewBox", () => {
  assert.equal(svgLength("24"), 24);
  assert.equal(svgLength(" 12.5px "), 12.5);
  assert.equal(svgLength("1in"), 96);
  assert.equal(svgLength("72pt"), 96);
  for (const v of ["100%", "2em", "0", "-5", "auto", "", null, undefined]) assert.equal(svgLength(v), null, String(v));
  assert.deepEqual(viewBoxSize("0 0 48 24"), { w: 48, h: 24 });
  assert.deepEqual(viewBoxSize("-1,-1, 10,5"), { w: 10, h: 5 });
  assert.equal(viewBoxSize("0 0 0 10"), null);
  assert.equal(viewBoxSize("0 0 10"), null);
  assert.deepEqual(svgSize("100", "50", "0 0 1 1"), { w: 100, h: 50 });
  assert.deepEqual(svgSize("200", null, "0 0 40 10"), { w: 200, h: 50 });
  assert.deepEqual(svgSize("100%", "30", "0 0 40 10"), { w: 120, h: 30 });
  assert.deepEqual(svgSize(null, null, "0 0 40 10"), { w: 40, h: 10 });
  assert.equal(svgSize("100%", "100%", null), null);
});

test("a small vector is drawn big; a big one keeps its size", () => {
  assert.deepEqual(grownSize({ w: 24, h: 12 }), { w: 512, h: 256 });
  assert.deepEqual(grownSize({ w: 2000, h: 1000 }), { w: 2000, h: 1000 });
  assert.deepEqual(grownSize({ w: 0.5, h: 0.001 }), { w: 512, h: 1 });
  assert.deepEqual(sideSize({ w: 24, h: 12 }, 800), { w: 800, h: 400 });
  assert.deepEqual(sideSize({ w: 3000, h: 6000 }, 512), { w: 256, h: 512 });
});

test("only links to itself or embedded raster pictures stay", () => {
  for (const v of ["#grad1", " #a", "data:image/png;base64,AAAA", "data:image/JPEG;base64,AA"]) assert.ok(safeSvgRef(v), v);
  for (const v of ["https://evil.example/x.png", "http://a/b", "//a/b", "javascript:alert(1)", "data:image/svg+xml;base64,AA", "data:text/html,<b>", "file:///etc/passwd", "a.png"]) assert.ok(!safeSvgRef(v), v);
  assert.equal(scrubCss("fill: url(#g); background: url('https://x/y.png')"), "fill: url(#g); background: none");
  assert.equal(scrubCss('@import url("https://x/a.css"); rect { fill: red }'), " rect { fill: red }");
  assert.equal(scrubCss("filter:URL( http://x/f#a )"), "filter:none");
  assert.equal(scrubCss("mask: url(data:image/png;base64,AA)"), "mask: url(data:image/png;base64,AA)");
});
