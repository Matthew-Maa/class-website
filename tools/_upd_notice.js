const D = require('./node_modules/better-sqlite3');
const db = new D('server/data/class.db');

const n = db.prepare('SELECT content FROM notices WHERE id = 7').get();
const old = n.content;
const keep = old.slice(0, old.indexOf('倡议：'));   // Q&A 那部分保持不变

const newPart = `倡议：一起来优化这个网站

先说一件事：源码暂时先收起来了。

不是不想公开。是怕帮倒忙——几十个人同时改同一份代码，谁改了哪一块、改到哪一步、
会不会互相盖掉对方的改动，最后反而比没人改更乱。上次放出来那几天，我自己就差点搞混
哪份是最新的。

所以改个办法：先由几位同学组成一个小组专门做这件事，分工明确、改动有人统一把关。
把该修的修完、该统一的统一，等这一轮稳定下来，再考虑放出来给大家一起玩。

源码收了，不代表你不能出力。恰恰相反，现在最需要的是「用的人」的意见：

· 哪里不好用、点了没反应、手机上排版乱了 → 投意见箱（写清在哪个页面、你点了什么）
· 想要什么新功能 → 也投意见箱，别只说「加个XX」，最好写清「你在什么场景下需要它」
· 会用代码、想参与开发 → 投意见箱说明你会什么、想做什么，合适的会拉你进小组
· 发现哪里写错了、说法不对 → 直接说，改字这种事不用等小组

「开发区」里原来那两个源码仓库已经暂时隐藏（别人点进去看到的是「不存在」），
内容稳定之后再放出来。已经在用那份代码自己折腾的同学，手上的版本仍然能跑，不影响你。

想了解网站上每个功能怎么用、常见问题怎么解决，可以看——
[网站使用说明]（我会放到「资料」里，PDF 和 Word 各一份）。

几件小事
1. 登录后可以在「设置」里填资料、做个性化设置（建议填生日，生日那天会有小惊喜~）
2. 管理员由班主任和班长统一设置
3. 有问题随时说，可以私信或投意见箱
`;

const content = keep + newPart;
db.prepare('UPDATE notices SET content = ? WHERE id = 7').run(content);
console.log('公告已更新');
console.log('  原文长度:', old.length, '→ 新长度:', content.length);
console.log('');
db.close();
