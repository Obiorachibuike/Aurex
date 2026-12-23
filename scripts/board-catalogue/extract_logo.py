#!/usr/bin/env python3
"""Cut the official AVALON logo out of its near-black artwork: extract_logo.py ARTWORK OUT.png

Colours and proportions are untouched; only the black backdrop becomes transparent.
"""
import sys

import numpy as np
from PIL import Image, ImageFilter

src, out = sys.argv[1:3]
rgb = np.asarray(Image.open(src).convert("RGB")).astype(float)
light = rgb.max(2)
LO, HI = 16, 40  # backdrop tops out near 10; shadowed metal beside the ring goes down to about 30
alpha = np.clip((light - LO) / (HI - LO), 0, 1)

# keep only what is connected to large bright metal: drops specks and screenshot edge lines
# while leaving the thin tips of the ring whole
mask = light > 24
keep = np.asarray(Image.fromarray(((light > 90) * 255).astype("uint8")).filter(ImageFilter.MinFilter(7))) > 0
while True:
    grown = (np.asarray(Image.fromarray((keep * 255).astype("uint8")).filter(ImageFilter.MaxFilter(3))) > 0) & mask
    if (grown == keep).all():
        break
    keep = grown
alpha[np.asarray(Image.fromarray((keep * 255).astype("uint8")).filter(ImageFilter.MaxFilter(3))) == 0] = 0

# undo the blend with black on edge pixels so no dark fringe shows on white
safe = np.maximum(alpha, 0.05)[..., None]
colour = np.clip((rgb - 8 * (1 - safe)) / safe, 0, 255)
im = Image.fromarray(np.dstack([colour, alpha * 255]).round().astype("uint8"), "RGBA")
box = im.getchannel("A").point(lambda v: 255 if v > 20 else 0).getbbox()
im = im.crop(box)
im.save(out, optimize=True)
print(im.size)
