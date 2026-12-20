#!/usr/bin/env python3
"""Makes Apple's emoji (v16.0) for the app, from iamcal's 160px pictures, as WebP at quality 85.

  public/assets/emoji-apple-16/   96px, one file per emoji, named as on the CDN: the 1,908 without a skin tone, inside the
                                  app (about 6.5 MB). Sharp in the emoji keyboard (36px there, ~95 screen pixels on a
                                  phone) and in text. Skin-tone ones come from the pack or jsDelivr (jsx-runtime.ts).
  packs/emoji-apple-160.pack      160px, all in one file: every emoji, skin tones too (3,783). The Emojis offline pack
                                  (Settings → Offline packs), downloaded from this repository at a pinned commit
                                  (emojiPack.ts). Not in the app.

The pack: "PEJ1", the index's length (uint32, little-endian), the index (UTF-8 JSON: [[name, offset, length], ...],
offsets counted from the end of the index), then the pictures. emojiCore.ts reads it.

  curl -sSLO https://registry.npmjs.org/emoji-datasource-apple/-/emoji-datasource-apple-16.0.0.tgz
  mkdir pkg && tar xzf emoji-datasource-apple-16.0.0.tgz -C pkg        # for emoji.json: which emoji Apple has
  # img-apple-160/ from https://github.com/iamcal/emoji-data at 2771d0b1b3af25c069086e68e38f901c3dda8bdf (v16.0.0),
  # the commit emojiCore.ts's CDN_160 is pinned to; only the files the names below list are needed
  python3 tools/emoji-webp.py pkg/package/emoji.json img-apple-160      # needs Pillow with WebP
"""
import io, json, os, struct, sys
from multiprocessing import Pool
from PIL import Image

emoji_json, src = sys.argv[1], sys.argv[2]
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
out = os.path.join(root, "public", "assets", "emoji-apple-16")
pack = os.path.join(root, "packs", "emoji-apple-160.pack")
data = json.load(open(emoji_json))
base = {e["image"] for e in data if e.get("has_img_apple")}
tones = {v["image"] for e in data for v in (e.get("skin_variations") or {}).values() if v.get("has_img_apple")}
names = sorted(base | tones)

def webp(im, size):
    if im.size != (size, size):
        im = im.resize((size, size), Image.LANCZOS)
    b = io.BytesIO()
    im.save(b, "WEBP", quality=85, method=6)
    return b.getvalue()

def one(name):
    im = Image.open(os.path.join(src, name)).convert("RGBA")
    return name[:-4], webp(im, 96) if name in base else None, webp(im, 160)

if __name__ == "__main__":
    os.makedirs(out, exist_ok=True)
    for f in os.listdir(out):
        if f.endswith(".webp"):
            os.remove(os.path.join(out, f))
    with Pool() as p:
        done = p.map(one, names)
    index, body = [], io.BytesIO()
    for name, small, big in done:
        if small:
            with open(os.path.join(out, name + ".webp"), "wb") as f:
                f.write(small)
        index.append([name, body.tell(), len(big)])
        body.write(big)
    head = json.dumps(index, separators=(",", ":")).encode()
    os.makedirs(os.path.dirname(pack), exist_ok=True)
    with open(pack, "wb") as f:
        f.write(b"PEJ1" + struct.pack("<I", len(head)) + head + body.getvalue())
    print(len(base), "emoji,", sum(len(s) for _, s, _ in done if s), "bytes at 96px;", len(done), "in the pack,", os.path.getsize(pack), "bytes")
