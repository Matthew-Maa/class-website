/**
 * 班歌候选名单（唯一数据源）
 * ---------------------------------------------------------------------------
 * 来源：班级问卷《相亲相爱一家人小调查》第 6 题
 *       「如果要选一首班歌，你会选（这里建议流行歌曲）」
 *       41 份回答 → 去掉「不知道 / 无 / 我没意见」和一条开玩笑的 → 有效 32 条 → 去重 25 首。
 *       清洗规则见 示例班级/班级问卷/build_songs.py，结果见 songs_clean.json。
 *
 * 顺序 = 页面上的展示顺序：被提名次数多的在前
 *       （海阔天空 5 次、起风了 3 次、十年 2 次，其余各 1 次，同次数按问卷里先出现的先后）。
 *
 * 2026-11-19 按站长要求改：
 *   ① 去掉《永恒的东风》——班歌就选同学们自己投的歌，校歌不掺进来。
 *   ② 每首都补上演唱者/出处，直接显示在歌名下面，同学不用再自己搜。
 *
 * 谁在用：server/db.js（新库初始化时写一次）、tools/seed_anthem_songs.js（手动重灌）。
 */
module.exports = [
  { title: '海阔天空', note: 'Beyond' },
  { title: '起风了', note: '买辣椒也用券' },
  { title: '十年', note: '陈奕迅' },
  { title: 'きゅうくらりん', note: 'いよわ / 可不' },
  { title: '完全感觉Dreamer', note: 'ONE OK ROCK' },
  { title: 'Moon Halo', note: '《崩坏3》印象曲 · 小林未郁' },
  { title: '前前前世', note: 'RADWIMPS · 电影《你的名字。》' },
  { title: '旋木', note: '王菲' },
  { title: '夜空中最亮的星', note: '逃跑计划' },
  { title: '红豆', note: '王菲' },
  { title: '夜航星', note: '三无 Marblue · 《三体》动画片尾曲' },
  { title: '念张师', note: '纪念张雪峰老师 · 网络多版本' },
  { title: '东江三号', note: '揽佬 SKAIISYOURGOD' },
  { title: 'Glory Glory Man United', note: '曼联队歌' },
  { title: '我怀念的', note: '孙燕姿' },
  { title: 'Run', note: 'OneRepublic' },
  { title: '再飞行', note: '逃跑计划' },
  { title: '璀璨冒险人', note: '周深' },
  { title: '最美好的前途', note: '苏联电影《来自未来的客人》主题曲' },
  { title: '星星点灯', note: '郑智化' },
  { title: '孤勇者', note: '陈奕迅' },
  { title: '永驻的月裔', note: '原神同人曲 · 雪霏岚岚' },
  { title: 'This game', note: '铃木木乃美 · 动画《游戏人生》' },
  { title: '奔跑', note: '羽泉' },
  { title: 'wish you were here', note: 'Pink Floyd' }
];
