#!/usr/bin/env python3
"""重新生成启动图标（蓝底 + 白色 WhatsApp 风格气泡 + 听筒）。

产出：
  res/mipmap-anydpi-v26/ic_launcher.xml      adaptive icon（Android 8+ 全部走这个）
  res/mipmap-anydpi-v26/ic_launcher_round.xml
  res/drawable/ic_launcher_background.xml    蓝色渐变底
  res/mipmap-*/ic_launcher.png               旧版遗留图标（满幅蓝底，圆角交给桌面）
  res/mipmap-*/ic_launcher_foreground.png    adaptive 前景（透明底 + 白 glyph，占 60% 安全区内）
用法: python3 scripts/make_icons.py     依赖: Pillow
"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from PIL import Image, ImageDraw
from svgpath import mask_from_path

HERE = os.path.dirname(os.path.abspath(__file__))
RES = os.path.normpath(os.path.join(HERE, "..", "app", "src", "main", "res"))
DENS = {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}
TOP, BOT = (59, 130, 246), (37, 99, 235)      # 上浅蓝 / 下深蓝
LEGACY_PAD = 0.10   # 遗留图标：glyph 占 80%
FG_PAD = 0.20       # adaptive 前景：glyph 占 60%（在 66dp 安全区内）
D = open(os.path.join(HERE, "wa_path.txt")).read().strip()


def gradient(size):
    g = Image.new("RGB", (size, size))
    dr = ImageDraw.Draw(g)
    for y in range(size):
        t = y / (size - 1)
        dr.line([(0, y), (size, y)], fill=tuple(int(TOP[i] + (BOT[i] - TOP[i]) * t) for i in range(3)))
    return g


def glyph(size, pad, ss=4):
    S = size * ss
    return mask_from_path(D, S, vb=24.0, pad=pad).resize((size, size), Image.LANCZOS)


def legacy(size):
    """满幅蓝底 + 白色 glyph（无圆角、无透明，交给桌面裁形）。"""
    icon = gradient(size).convert("RGBA")
    icon.paste(Image.new("RGBA", (size, size), (255, 255, 255, 255)), (0, 0), glyph(size, LEGACY_PAD))
    return icon


def foreground(size):
    """透明底 + 白色 glyph（居中，安全区内）。"""
    icon = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    icon.paste(Image.new("RGBA", (size, size), (255, 255, 255, 255)), (0, 0), glyph(size, FG_PAD))
    return icon


ADAPTIVE = """<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@drawable/ic_launcher_background" />
    <foreground android:drawable="@mipmap/ic_launcher_foreground" />
</adaptive-icon>
"""

BG_XML = """<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
    <gradient
        android:startColor="#%02X%02X%02X"
        android:endColor="#%02X%02X%02X"
        android:angle="270" />
</shape>
""" % (*TOP, *BOT)


def main():
    os.makedirs(os.path.join(RES, "mipmap-anydpi-v26"), exist_ok=True)
    os.makedirs(os.path.join(RES, "drawable"), exist_ok=True)
    open(os.path.join(RES, "mipmap-anydpi-v26", "ic_launcher.xml"), "w").write(ADAPTIVE)
    open(os.path.join(RES, "mipmap-anydpi-v26", "ic_launcher_round.xml"), "w").write(ADAPTIVE)
    open(os.path.join(RES, "drawable", "ic_launcher_background.xml"), "w").write(BG_XML)
    for name, f in DENS.items():
        d = os.path.join(RES, f"mipmap-{name}")
        os.makedirs(d, exist_ok=True)
        px = int(48 * f)          # 遗留图标 48dp
        fpx = int(108 * f)        # adaptive 画布 108dp
        legacy(px).save(os.path.join(d, "ic_launcher.png"))
        foreground(fpx).save(os.path.join(d, "ic_launcher_foreground.png"))
        print(f"mipmap-{name}: ic_launcher.png {px}px, ic_launcher_foreground.png {fpx}px")


if __name__ == "__main__":
    main()
