/**
 * 班歌候选初始化（2026-11-19）
 * ---------------------------------------------------------------------------
 * 来源：班级问卷《相亲相爱一家人小调查》第 6 题
 *       「如果要选一首班歌，你会选（这里建议流行歌曲）」
 *       41 份回答 → 有效 32 条 → 去重 25 首。
 *       清洗规则见 示例班级/班级问卷/build_songs.py，结果见 songs_clean.json。
 *       排序：被提名次数多的在前（海阔天空 5、起风了 3、十年 2，其余各 1）。
 *       末尾追加《永恒的东风》（示例大学校歌）作为校歌备选。
 *
 * 用法：
 *   node tools/seed_anthem_songs.js                # 写本地库
 *   node tools/seed_anthem_songs.js <db 路径>       # 写指定库（发布前用）
 *   node tools/seed_anthem_songs.js <db> --force    # 已有人投票也强行覆盖
 *
 * 安全：默认「只要已经有人投过票就不动」，避免把真实选票清掉。
 */
const path = require('path');
const Database = require('better-sqlite3');

/** 名单只写在 server/anthem_seed.js 一处，这里直接读，避免两份对不上 */
const SONGS = require('../server/anthem_seed').map(s => [s.title, s.note || '']);

const dbPath = process.argv[2] && !process.argv[2].startsWith('--')
  ? path.resolve(process.argv[2])
  : path.join(__dirname, '..', 'server', 'data', 'class.db');
const force = process.argv.includes('--force');

const db = new Database(dbPath);

const votes = db.prepare('SELECT COUNT(*) c FROM anthem_votes').get().c;
if (votes > 0 && !force) {
  console.log(`[skip] ${dbPath} 已经有 ${votes} 条投票，不清空。要强行覆盖加 --force`);
  process.exit(0);
}

const tx = db.transaction(() => {
  db.prepare('DELETE FROM anthem_votes').run();
  db.prepare('DELETE FROM anthem_songs').run();
  db.prepare("DELETE FROM sqlite_sequence WHERE name IN ('anthem_songs','anthem_votes')").run();
  const ins = db.prepare('INSERT INTO anthem_songs(title, note, link, sort_order) VALUES(?,?,?,?)');
  SONGS.forEach((s, i) => ins.run(s[0], s[1], '', i));
});
tx();

const rows = db.prepare('SELECT id, title, note FROM anthem_songs ORDER BY sort_order, id').all();
console.log(`[ok] ${dbPath}`);
console.log(`     写入 ${rows.length} 首：`);
rows.forEach(r => console.log(`     ${String(r.id).padStart(2)}. ${r.title}${r.note ? '  — ' + r.note : ''}`));
db.close();
