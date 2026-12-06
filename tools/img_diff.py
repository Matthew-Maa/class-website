# -*- coding: utf-8 -*-
"""图片像素差异比对：用于桌面端 1280 回归「前后截图对比」。
用法：python tools/img_diff.py <图A> <图B> [差异图输出路径]
输出：差异像素数、占比、差异区域包围盒；可选写出红色高亮的差异图。
"""
import sys
from PIL import Image, ImageChops

def main():
    if len(sys.argv) < 3:
        print('用法: python tools/img_diff.py A.png B.png [diff.png]')
        return 1
    a = Image.open(sys.argv[1]).convert('RGB')
    b = Image.open(sys.argv[2]).convert('RGB')
    if a.size != b.size:
        print(f'尺寸不同: A={a.size} B={b.size}')
        # 对齐到共同区域再比
        w = min(a.size[0], b.size[0]); h = min(a.size[1], b.size[1])
        a = a.crop((0, 0, w, h)); b = b.crop((0, 0, w, h))
        print(f'已裁剪到共同区域 {w}x{h} 继续比对')

    diff = ImageChops.difference(a, b)
    bbox = diff.getbbox()
    total = a.size[0] * a.size[1]
    if bbox is None:
        print('✅ 两图完全一致（0 个像素不同）')
        return 0

    # 统计差异像素（阈值 >8 忽略抗锯齿噪声）
    gray = diff.convert('L')
    hist = gray.histogram()
    changed = sum(hist[9:])
    pct = changed / total * 100
    print(f'差异像素: {changed} / {total}  ({pct:.3f}%)')
    print(f'差异区域: x {bbox[0]}..{bbox[2]}, y {bbox[1]}..{bbox[3]}  (宽 {bbox[2]-bbox[0]} 高 {bbox[3]-bbox[1]})')

    if len(sys.argv) >= 4:
        # 生成高亮图：差异处标红
        mask = gray.point(lambda v: 255 if v > 8 else 0)
        red = Image.new('RGB', a.size, (255, 0, 0))
        out = Image.composite(red, a, mask)
        out.save(sys.argv[3])
        print('差异高亮图已写出: ' + sys.argv[3])
    return 0

if __name__ == '__main__':
    sys.exit(main())
