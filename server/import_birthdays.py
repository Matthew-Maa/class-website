# -*- coding: utf-8 -*-
"""
一次性导入：把「相亲相爱一家人小调查」问卷里的生日写入 users.birthday
========================================================================
用法：
    python server/import_birthdays.py            # 预演（dry-run），只打印报告，不写库
    python server/import_birthdays.py --apply    # 真正写入数据库

匹配规则：
    按「姓名」精确匹配 users 表（trim 后全等）。
    问卷里出现的昵称 / 恶搞答案（如"直升机"）不会匹配到任何人，脚本会如实列出，不做猜测。

设计要点：
    * 只依赖 Python 标准库（zipfile + xml），本机无需 openpyxl。
    * 幂等：已相同则跳过；重复执行安全。
    * 只写 birthday 一个字段，不碰其它列，不动表结构。
"""
import os
import re
import sys
import sqlite3
import zipfile
import xml.etree.ElementTree as ET

HERE = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.environ.get('DB_PATH') or os.path.join(HERE, 'data', 'class.db')
XLSX_PATH = os.environ.get('SURVEY_XLSX') or os.path.join(
    os.path.dirname(os.path.dirname(HERE)),          # 示例班级/
    '383888343_按序号_相亲相爱一家人小调查_42_41.xlsx'
)

COL_NAME = 6      # 姓名
COL_BIRTHDAY = 8  # 生日
NS = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
DATE_RE = re.compile(r'^(\d{4})-(\d{1,2})-(\d{1,2})$')


def col_to_idx(ref):
    m = re.match(r'([A-Z]+)', ref)
    n = 0
    for ch in m.group(1):
        n = n * 26 + (ord(ch) - 64)
    return n - 1


def read_xlsx(path):
    """极简 xlsx 读取：返回 [[cell, cell, ...], ...]（按行）。"""
    z = zipfile.ZipFile(path)
    shared = []
    if 'xl/sharedStrings.xml' in z.namelist():
        root = ET.fromstring(z.read('xl/sharedStrings.xml'))
        for si in root.findall(NS + 'si'):
            shared.append(''.join(t.text or '' for t in si.iter(NS + 't')))

    # 取第一个 worksheet
    sheet_name = next(n for n in z.namelist()
                      if n.startswith('xl/worksheets/sheet') and n.endswith('.xml'))
    root = ET.fromstring(z.read(sheet_name))
    rows = []
    for row in root.iter(NS + 'row'):
        cells = {}
        for c in row.findall(NS + 'c'):
            t = c.get('t')
            v = c.find(NS + 'v')
            isel = c.find(NS + 'is')
            if t == 's' and v is not None:
                val = shared[int(v.text)]
            elif t == 'inlineStr' and isel is not None:
                val = ''.join(x.text or '' for x in isel.iter(NS + 't'))
            elif v is not None:
                val = v.text
            else:
                val = ''
            cells[col_to_idx(c.get('r'))] = (val or '').strip()
        if cells:
            width = max(cells) + 1
            rows.append([cells.get(i, '') for i in range(width)])
    return rows


def norm_date(s):
    """把 2026-9-1 之类的写法规范化成 2026-09-01；不合法返回 None。"""
    m = DATE_RE.match((s or '').strip())
    if not m:
        return None
    y, mo, d = (int(x) for x in m.groups())
    if not (1900 <= y <= 2100 and 1 <= mo <= 12 and 1 <= d <= 31):
        return None
    return '%04d-%02d-%02d' % (y, mo, d)


def main():
    apply = '--apply' in sys.argv

    if not os.path.exists(XLSX_PATH):
        print('[x] 找不到调查表：', XLSX_PATH)
        return 1
    if not os.path.exists(DB_PATH):
        print('[x] 找不到数据库：', DB_PATH)
        return 1

    print('调查表：', XLSX_PATH)
    print('数据库：', DB_PATH)
    print('模式：', 'APPLY（写入）' if apply else 'DRY-RUN（仅预演）')
    print('-' * 68)

    rows = read_xlsx(XLSX_PATH)
    survey = {}          # name -> birthday
    bad_format = []      # (name, raw)
    dup = []
    for r in rows[1:]:   # 跳过表头
        if len(r) <= max(COL_NAME, COL_BIRTHDAY):
            continue
        name = (r[COL_NAME] or '').strip()
        raw = (r[COL_BIRTHDAY] or '').strip()
        if not name:
            continue
        d = norm_date(raw)
        if not d:
            bad_format.append((name, raw))
            continue
        if name in survey and survey[name] != d:
            dup.append((name, survey[name], d))
        survey[name] = d

    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    users = conn.execute('SELECT id, name, student_id, role, birthday FROM users ORDER BY student_id').fetchall()

    matched, unmatched, same = [], [], []
    for name, bd in survey.items():
        u = next((x for x in users if (x['name'] or '').strip() == name), None)
        if not u:
            unmatched.append((name, bd))
            continue
        cur = (u['birthday'] or '').strip()
        if cur == bd:
            same.append((name, bd))
        else:
            matched.append((u['id'], name, u['student_id'], cur, bd))

    surveyed_names = set(survey)
    missing = [x for x in users
               if (x['name'] or '').strip() not in surveyed_names and x['student_id'] != 'teacher']

    print('问卷有效答卷：%d 份' % len(survey))
    print('班级成员（不含班主任）：%d 人' % len([x for x in users if x['student_id'] != 'teacher']))
    print()
    print('✅ 姓名匹配成功：%d 人' % (len(matched) + len(same)))
    print('   ├─ 需写入/更新：%d 人' % len(matched))
    print('   └─ 已一致（跳过）：%d 人' % len(same))
    print('⚠️  问卷里的姓名在名单中找不到：%d 个' % len(unmatched))
    for n, b in unmatched:
        print('     · %s（%s）' % (n, b))
    print('ℹ️  名单里有、但问卷中未出现的同学：%d 人' % len(missing))
    for x in missing:
        print('     · %s %s' % (x['name'], x['student_id']))
    if bad_format:
        print('❌ 生日格式无法识别：%d 条' % len(bad_format))
        for n, raw in bad_format:
            print('     · %s → %r' % (n, raw))
    if dup:
        print('❌ 同一姓名出现不同生日：%d 条' % len(dup))
        for n, a, b in dup:
            print('     · %s: %s / %s' % (n, a, b))

    if not apply:
        print()
        print('（预演结束，未写入任何数据。加 --apply 才会真正写库）')
        conn.close()
        return 0

    if matched:
        conn.executemany('UPDATE users SET birthday = ? WHERE id = ?',
                         [(bd, uid) for uid, _, _, _, bd in matched])
        conn.commit()
        print()
        print('✅ 已写入 %d 人的生日。' % len(matched))
    else:
        print()
        print('无需写入。')
    conn.close()
    return 0


if __name__ == '__main__':
    sys.exit(main())
