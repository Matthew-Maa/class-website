/**
 * 把 media_manifest.json 中的班级风采导入数据库（会先清空 gallery 表）
 * 用法： node server/import_media_db.js
 */
const fs = require('fs');
const path = require('path');
const { db } = require('./db');

const MANIFEST = path.join(__dirname, 'media_manifest.json');
if (!fs.existsSync(MANIFEST)) {
  console.error('找不到清单文件：', MANIFEST);
  console.error('请先运行： python server/import_media.py');
  process.exit(1);
}

const items = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
const ins = db.prepare(
  `INSERT INTO gallery (title, description, url, type, category, cover, sort_order)
   VALUES (?,?,?,?,?,?,?)`
);

const tx = db.transaction(() => {
  db.prepare('DELETE FROM gallery').run();
  let i = 0;
  for (const it of items) {
    ins.run(it.title || '班级风采', it.desc || '', it.url, it.type || 'image',
            it.category || '班级活动', it.cover || '', i++);
  }
});
tx();

const byCat = {};
for (const it of items) byCat[it.category] = (byCat[it.category] || 0) + 1;
console.log('✅ 已导入班级风采：', items.length, '项');
for (const [k, v] of Object.entries(byCat)) console.log(`   ${k}: ${v}`);
