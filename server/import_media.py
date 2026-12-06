# -*- coding: utf-8 -*-
"""
班级媒体导入脚本
把「班级合影」「班级活动」里的图片/视频去重、压缩、生成缩略图，
输出到 public/assets/gallery/<活动>/，并生成 manifest.json 供入库。
用法： python server/import_media.py
"""
import os, sys, json, hashlib, shutil

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))          # 班级网站/
SRC = os.path.dirname(ROOT)                                                  # 示例班级/
OUT = os.path.join(ROOT, 'public', 'assets', 'gallery')
MANIFEST = os.path.join(ROOT, 'server', 'media_manifest.json')

from PIL import Image, ImageOps

# (相对 SRC 的目录, slug, 显示分类, 排序)
ACTIVITIES = [
    ('班级合影',                                              'heying',  '班级合影',      0),
    ('班级活动/军训',                                          'junxun',  '军训',          1),
    ('班级活动/26.9.12参观图书馆、校史馆、博物馆',                 'sanguan', '参观三馆',      2),
    ('班级活动/滨湖国家森林公园劳动实践',                          'binhu',   '劳动实践',      3),
    ('班级活动/第一次班会',                                     'banhui1', '第一次班会',     4),
    ('班级活动/第三次班会',                                     'banhui3', '第三次班会',     5),
    ('班级活动/第四次班会',                                     'banhui4', '第四次班会',     6),
    ('班级活动/第五次班会',                                     'banhui5', '第五次班会',     7),
    ('班级活动/篮球队训练',                                     'lanqiu',  '篮球队训练',     8),
    ('班级活动/观影《死亡诗社》',                                'guanying','观影《死亡诗社》', 9),
]

IMG_EXT = ('.jpg', '.jpeg', '.png', '.webp', '.bmp')
VID_EXT = ('.mp4', '.mov', '.m4v', '.webm')

MAX_EDGE = 1600      # 原图最长边
THUMB_EDGE = 480     # 缩略图最长边
Q_MAIN, Q_THUMB = 80, 76


def md5(path, buf=1 << 20):
    h = hashlib.md5()
    with open(path, 'rb') as f:
        while True:
            b = f.read(buf)
            if not b:
                break
            h.update(b)
    return h.hexdigest()


def collect(folder):
    """收集目录下的图片/视频（递归），按文件名排序"""
    imgs, vids = [], []
    if not os.path.isdir(folder):
        return imgs, vids
    for dp, _, files in os.walk(folder):
        for f in sorted(files):
            p = os.path.join(dp, f)
            if f.lower().endswith(IMG_EXT):
                imgs.append(p)
            elif f.lower().endswith(VID_EXT):
                vids.append(p)
    return imgs, vids


def main():
    # 清空旧资源
    if os.path.isdir(OUT):
        shutil.rmtree(OUT)
    os.makedirs(OUT, exist_ok=True)

    seen = {}          # md5 -> 已处理路径（全局去重）
    manifest = []
    stats = {'img': 0, 'vid': 0, 'dup': 0, 'fail': 0}

    for rel, slug, cat, order in ACTIVITIES:
        folder = os.path.join(SRC, rel)
        imgs, vids = collect(folder)
        if not imgs and not vids:
            print('  [跳过] 无素材:', rel)
            continue
        outdir = os.path.join(OUT, slug)
        os.makedirs(outdir, exist_ok=True)

        # ---- 图片 ----
        idx = 0
        for p in imgs:
            try:
                h = md5(p)
            except Exception as e:
                stats['fail'] += 1
                continue
            if h in seen:
                stats['dup'] += 1
                continue
            seen[h] = p
            try:
                im = Image.open(p)
                im = ImageOps.exif_transpose(im)
                if im.mode not in ('RGB', 'L'):
                    im = im.convert('RGB')
                else:
                    im = im.convert('RGB')
                w, hgt = im.size
                m = max(w, hgt)
                main = im.resize((int(w * MAX_EDGE / m), int(hgt * MAX_EDGE / m)), Image.LANCZOS) if m > MAX_EDGE else im
                name = 'img-%02d' % (idx + 1)
                main.save(os.path.join(outdir, name + '.jpg'), 'JPEG', quality=Q_MAIN, optimize=True, progressive=True)
                th = im.resize((int(w * THUMB_EDGE / m), int(hgt * THUMB_EDGE / m)), Image.LANCZOS)
                th.save(os.path.join(outdir, name + '-thumb.jpg'), 'JPEG', quality=Q_THUMB, optimize=True)
                manifest.append({
                    'url': f'/assets/gallery/{slug}/{name}.jpg',
                    'cover': f'/assets/gallery/{slug}/{name}-thumb.jpg',
                    'type': 'image', 'category': cat, 'order': order,
                    'title': f'{cat} · 第 {idx + 1} 张',
                    'desc': f'来自「{cat}」'
                })
                idx += 1
                stats['img'] += 1
            except Exception as e:
                print('  [失败]', os.path.basename(p), e)
                stats['fail'] += 1

        # ---- 视频 ----
        first_cover = manifest[-1]['cover'] if manifest else ''
        for j, p in enumerate(vids):
            try:
                h = md5(p)
            except Exception:
                continue
            if h in seen:
                stats['dup'] += 1
                continue
            seen[h] = p
            name = 'video-%02d%s' % (j + 1, os.path.splitext(p)[1].lower())
            shutil.copy2(p, os.path.join(outdir, name))
            manifest.append({
                'url': f'/assets/gallery/{slug}/{name}',
                'cover': first_cover, 'type': 'video', 'category': cat, 'order': order,
                'title': f'{cat} · 视频 {j + 1}', 'desc': f'来自「{cat}」'
            })
            stats['vid'] += 1
        print(f'  [{cat}] 图片 {idx} 张' + (f'，视频 {len(vids)} 个' if vids else ''))

    manifest.sort(key=lambda x: x['order'])
    with open(MANIFEST, 'w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=False, indent=1)

    total = sum(os.path.getsize(os.path.join(dp, f))
                for dp, _, fs in os.walk(OUT) for f in fs)
    print('-' * 50)
    print(f'导入完成：图片 {stats["img"]} 张，视频 {stats["vid"]} 个')
    print(f'去重跳过 {stats["dup"]} 个，失败 {stats["fail"]} 个')
    print(f'资源总体积：{total / 1048576:.1f} MB')
    print(f'清单文件：{MANIFEST}')


if __name__ == '__main__':
    main()
