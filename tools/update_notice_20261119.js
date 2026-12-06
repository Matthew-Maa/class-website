/**
 * 改首页那条置顶公告（notices id=7）。
 * 单独写成脚本，方便以后重跑、也方便留档看改了什么。
 */
const path = require('path');
const Database = require(path.join(__dirname, '..', 'node_modules', 'better-sqlite3'));

const CONTENT = `一、网站现在跑在哪，为什么不放学校 vlab

有同学问，学校不是有 vlab 虚拟机吗，免费的，为什么不用？

因为 vlab 是计算机实验教学中心给课程实验用的平台。它给的是一台「你自己登进去用」的机器——SSH 进去、或者开个远程桌面，都可以；但它不是「一个全班都能打开的网站」。它没有对外的公网入口，要让外面的人访问，就得自己在里面开端口对外提供服务，这已经超出教学实验平台的范围了。而且教学机是给实验用的，关机、重置、停机维护都会发生，班里的东西不能这么搁着。

二、那自己买云服务器呢，多少钱

查了现在的价：
· 最便宜的路子是新用户首年特惠，2核2G 大约 38 元/年，学生机 25.92 元起，但只限首年、限购一台；
· 按官方标价续费，2核2G、3M 带宽要 600~900 元/年；4核8G、5M 带宽活动价 450 元/年，标价 1800~2500 元/年；
· 还有一条容易被忽略：国内服务器要绑域名，得先备案，走流程要时间。

也就是说，第一年可能几十块就够，但第二年开始是几百到上千。这笔钱从班费出，现在没必要花。所以暂时用 WorkBuddy 提供的服务器，先把网站跑起来，让大家用上。等真的需要了——比如要绑个好记的域名、要放视频、要更大的空间——再一起商量买。

三、一起来改这个网站

网站的全部源码已经放到「开发区」，两个仓库：

· 班级网站 · 完整源码（空壳）：正式站的全部代码，真实数据全部清掉了（没有数据库、没有真实姓名学号、没有照片），自带一份示例名单。下载下来 npm install && npm start 就能跑。
· 班级网站 · 攻防演练版（空壳）：同一套代码，多带一个安全演练沙盒，自动造假数据、假身份，专门用来练手找漏洞——想试试能不能越权、能不能拿到别人的东西，在这个里面试，别在真站上试。

想加功能、改样式、修 bug 都欢迎，改完把代码传回开发区，或者贴个仓库地址，我看过就合并上线。不会写代码也能帮：哪里不好用、哪里有错字、手机上排版乱了，直接丢意见箱。

四、几件小事
1. 登录后可以在「设置」里填资料、做个性化设置（建议填生日，生日那天会有小惊喜）
2. 管理员由班主任和班长统一设置
3. 有问题随时说`;

const db = new Database(path.join(__dirname, '..', 'server', 'data', 'class.db'));
const before = db.prepare('SELECT title, content FROM notices WHERE id = 7').get();
if (!before) { console.log('没找到 id=7 的公告，退出'); process.exit(1); }
console.log('改前标题:', before.title);
console.log('改前字数:', before.content.length);

db.prepare('UPDATE notices SET content = ? WHERE id = 7').run(CONTENT);

const after = db.prepare('SELECT title, content FROM notices WHERE id = 7').get();
console.log('改后字数:', after.content.length);
console.log('标题是否保留:', after.title === before.title);
// 自检：四节都在、价格与 vlab 都写了
for (const kw of ['vlab', '38 元/年', '600~900', '开发区', 'npm install']) {
  console.log('  含「' + kw + '」:', after.content.includes(kw));
}
db.close();
