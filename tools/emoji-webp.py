#!/usr/bin/env python3
"""Makes public/assets/emoji-apple-16/: Apple's emoji from emoji-datasource-apple 16.0.0 (the 64px PNGs the app used to
fetch from jsDelivr), as WebP at quality 85, one file per emoji, named as on the CDN. Only the 1,908 emoji without a skin
tone, the ones in the emoji keyboard (about 3 MB); skin-tone ones still come from jsDelivr (jsx-runtime.ts).

  curl -sSLO https://registry.npmjs.org/emoji-datasource-apple/-/emoji-datasource-apple-16.0.0.tgz
  mkdir pkg && tar xzf emoji-datasource-apple-16.0.0.tgz -C pkg
  python3 tools/emoji-webp.py pkg/package          # needs Pillow with WebP
"""
import io, json, os, sys
from multiprocessing import Pool
from PIL import Image

src = sys.argv[1]
out = os.path.join(os.path.dirname(__file__), "..", "public", "assets", "emoji-apple-16")
names = sorted({e["image"] for e in json.load(open(os.path.join(src, "emoji.json"))) if e.get("has_img_apple")})

def one(name):
    b = io.BytesIO()
    Image.open(os.path.join(src, "img", "apple", "64", name)).convert("RGBA").save(b, "WEBP", quality=85, method=6)
    with open(os.path.join(out, name[:-4] + ".webp"), "wb") as f:
        f.write(b.getvalue())
    return len(b.getvalue())

if __name__ == "__main__":
    os.makedirs(out, exist_ok=True)
    with Pool() as p:
        sizes = p.map(one, names)
    print(len(sizes), "emoji,", sum(sizes), "bytes")
