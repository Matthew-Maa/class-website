# -*- coding: utf-8 -*-
"""生成小程序 tabBar 图标（81x81，普通/选中两态）。所有坐标均落在 0..81 画布内。"""
import os
from PIL import Image, ImageDraw

S = 81          # 最终尺寸
K = 4           # 超采样倍数
N = S * K       # 绘制画布尺寸

NORMAL = (138, 143, 153, 255)    # #8A8F99
ACTIVE = (47, 107, 243, 255)     # #2F6BF3
CLEAR = (0, 0, 0, 0)


def box(x0, y0, x1, y1):
    return (x0 * K, y0 * K, x1 * K, y1 * K)


def sc(*pts):
    return [(x * K, y * K) for x, y in pts]


def draw_home(d, c):
    # 屋顶（三角形）+ 屋檐
    d.polygon(sc((10, 42), (40.5, 13), (71, 42)), fill=c)
    d.rounded_rectangle(box(9, 36, 72, 46), radius=5 * K, fill=c)
    # 房身
    d.rounded_rectangle(box(20, 44, 61, 73), radius=6 * K, fill=c)
    # 门
    d.rounded_rectangle(box(33, 54, 48, 73), radius=2.5 * K, fill=CLEAR)


def draw_bell(d, c):
    # 钟体：上半圆 + 直筒
    d.pieslice(box(22, 15, 59, 52), 180, 360, fill=c)
    d.rectangle(box(22, 33, 59, 52), fill=c)
    # 底部外扩
    d.rounded_rectangle(box(17, 50, 64, 61), radius=5.5 * K, fill=c)
    # 摆锤
    d.ellipse(box(35, 62, 46, 71), fill=c)


def draw_gallery(d, c):
    # 外框
    d.rounded_rectangle(box(10, 16, 71, 64), radius=8 * K, fill=c)
    # 内景挖空
    d.rounded_rectangle(box(15, 21, 66, 59), radius=5 * K, fill=CLEAR)
    # 远山 / 近山
    d.polygon(sc((19, 55), (34, 33), (45, 55)), fill=c)
    d.polygon(sc((37, 55), (53, 36), (62, 55)), fill=c)
    # 太阳
    d.ellipse(box(53, 26, 62, 35), fill=c)


def draw_me(d, c):
    # 头
    d.ellipse(box(27, 12, 54, 39), fill=c)
    # 肩（上半圆）
    d.pieslice(box(17, 44, 64, 91), 180, 360, fill=c)


ICONS = {
    "home": draw_home,
    "notice": draw_bell,
    "gallery": draw_gallery,
    "me": draw_me,
}

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "miniprogram", "images", "tab")
os.makedirs(OUT, exist_ok=True)

for name, fn in ICONS.items():
    for state, color in (("", NORMAL), ("-on", ACTIVE)):
        img = Image.new("RGBA", (N, N), CLEAR)
        fn(ImageDraw.Draw(img), color)
        img = img.resize((S, S), Image.LANCZOS)
        img.save(os.path.join(OUT, f"{name}{state}.png"))
print("已生成 10 个图标 ->", os.path.relpath(OUT))

# 2 倍总览图，便于人工检查（普通态一行、选中态一行）
Z = 2
sheet = Image.new("RGBA", (S * Z * 5, S * Z * 2 + 16), (255, 255, 255, 255))
for row, state in enumerate(("", "-on")):
    for col, name in enumerate(ICONS):
        ic = Image.open(os.path.join(OUT, f"{name}{state}.png")).resize((S * Z, S * Z), Image.NEAREST)
        sheet.paste(ic, (col * S * Z, row * (S * Z) + 8), ic)
sheet.save(os.path.join(HERE, "tab_icons_preview.png"))
print("总览图已生成", sheet.size)
