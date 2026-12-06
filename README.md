# 班级空间 · Class Site

一个**零外部服务依赖**的班级网站：论坛、通知、活动报名、作品交流、代码仓库、学习资料、匿名意见箱、管理后台，另带一个功能对齐的微信小程序版。

- 技术栈：**Node.js + Express + SQLite**（单文件数据库）
- 不需要 MySQL、不需要云存储、不需要对象存储，装好 Node 就能跑
- 所有数据落在两个地方：一个 `.db` 文件 + 一个上传目录，复制这两处即可完整迁移
- 附带 60 余个自动化测试脚本，`npm test` 一条命令跑完全部检查

---

## 一、快速开始

### 1. 环境要求

Node.js **18 或更高**（推荐 20 LTS）。

```bash
node -v   # 确认版本
```

> ⚠️ `better-sqlite3` 是原生模块，`npm install` 出来的二进制与当时的 Node 大版本绑定。
> 升级 Node（例如 22 → 24）后需要重跑 `npm rebuild better-sqlite3`，否则启动会报
> `NODE_MODULE_VERSION` 不匹配。

### 2. 安装与启动

```bash
npm install
npm start
```

看到下面的提示即启动成功：

```
本机访问:   http://localhost:8101
```

浏览器打开该地址即可。Windows 也可以直接双击 `start.bat`；Linux / macOS 用 `./start.sh`。

### 3. 首次登录

数据库为空时，程序会自动建表并写入一份**示例名单**（若干位「示例同学」+ 一位班主任），
全部是占位数据，可直接用来体验各功能。

| 角色 | 账号 | 密码 |
| --- | --- | --- |
| 超级管理员 | `示例站长` | `AAA00000018` |
| 班主任 | `示例班主任` | `teacher` |

登录后请立刻修改密码，或在 `管理后台 → 成员管理 → 批量导入名单` 里换成自己的名单。

---

## 二、功能一览

| 模块 | 说明 |
| --- | --- |
| 🏠 **首页** | 数据概览、通知头条滚动、风采轮播、论坛最新、我的待办、近期生日 |
| 📷 **风采相册** | 图片/视频展示，管理员可增删改；首页轮播、点击看大图 |
| 💬 **论坛** | 按学科/常驻分区，支持发帖、回帖、置顶、锁定、禁言 |
| 🎯 **活动** | 活动报名（时间/地点/预算/人数上限、可带人、可备注）、点子库、照片墙 |
| 🚩 **学习打卡** | 只投放「名称 + 来源 + 链接」，必须先点开链接才能打卡；管理员可增删改 |
| 🎮 **休闲区** | 6 个开源小游戏（2048 / 俄罗斯方块 / 贪吃蛇 / 打砖块 / Flappy Bird / 乒乓），资源全本地、断网可玩；另有自建游戏库（外链 / 本机端口 / 上传文件） |
| 🎂 **生日祝福** | 当天自动生成祝福语并滚动展示；寿星可自定义、可上传生日照片（次日自动清除）。只显示「月-日」，出生年份永不出库 |
| 📢 **通知** | 管理员发布，可设头条、置顶、查看详情 |
| ✅ **代办 / 报名** | 全员或指定成员；支持按属性筛选、全选/反选；完成后勾选，可导出 CSV |
| 🎨 **作品交流** | 上传作品、评论、点赞，管理员可审核 / 封禁 |
| 💻 **代码仓库** | 类 GitHub：建仓库、传文件、在线预览、打包下载；支持 zip/tgz/tar/7z/rar 一键展开、按文件自动识别语言、只贴一个外链也能建库 |
| 📚 **学习资料** | 按「课程 × 类型」双维分类，可上传或贴外链，支持搜索、下载计数、一键打包归档 |
| 📖 **考试周打卡** | 打卡、互助角（我有/我求）、鼓励墙；**不做排行榜**，只统计参与人数 |
| 📮 **匿名意见箱** | 无需登录即可提交，生成查询码查进度；内置 IP 限流 |
| 👤 **个人主页** | 修改资料、头像、密码；展示个人发帖/作品/仓库统计 |
| 🎨 **个性化外观** | 明暗主题、5 种强调色、界面密度，偏好随账号同步 |
| 👥 **成员墙** | 全班卡片墙，支持搜索与身份筛选 |
| ⚙️ **管理后台** | 概览、批量导入名单、设置权限、禁言、重置密码、审核、站点设置、上传上限 |
| 💾 **草稿与缓存** | 输入框自动存草稿、独立草稿箱；页面内容按账号隔离缓存在本机，断网可看 |
| 📱 **微信小程序版** | `miniprogram/` 下 14 个页面，复用同一后端接口，数据天然一致 |

### 权限体系

| 角色 | 权限 |
| --- | --- |
| **成员**（member） | 浏览、发帖回帖、上传作品/代码、报名、编辑自己的资料 |
| **管理员**（admin） | 成员全部权限 + 发布通知/代办/报名、管理分区、审核作品、禁言、重置密码 |
| **超级管理员**（superadmin） | 管理员全部权限 + 设/取消管理员、删除成员、删除分区 |

---

## 三、部署

标准 Node.js 应用，可部署到任意云服务器。三种常见方式：

**A. 面板（最简单）** —— 安装 Node 版本管理器（选 Node 20）→ 上传代码 → 新建 Node 项目
（启动文件 `server/server.js`，端口 `8101`）→ 防火墙放行端口。

**B. 命令行**

```bash
npm install
sudo npm install -g pm2
pm2 start server/server.js --name class-site
pm2 save && pm2 startup
```

**C. 域名 + HTTPS** —— Nginx 反向代理到本机 8101 端口：

```nginx
server {
    listen 80;
    server_name your-domain.com;
    client_max_body_size 200m;

    location / {
        proxy_pass http://127.0.0.1:8101;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

证书可用 `certbot` 免费申请。

### 环境变量

全部有默认值，不配置也能跑。复制 `.env.example` 按需修改（`.env` 已在 `.gitignore` 中排除）。

| 变量 | 说明 | 默认 |
| --- | --- | --- |
| `PORT` | 服务端口 | `8101` |
| `HOST` | 监听地址 | `0.0.0.0` |
| `DB_PATH` | 数据库文件路径 | `server/data/class.db` |
| `UPLOAD_ROOT` | 上传目录 | `public/uploads` |
| `WB_LOGIN_MAX_FAILS` | 同来源连续登录失败几次后临时锁定 | `8` |
| `WB_SECURITY_OFF` | 设 `1` 关闭基础防护（仅调试用） | 关闭 |
| `WB_ALLOWED_ORIGINS` | 反代改写 Host 时补上对外域名（逗号分隔） | 空 |
| `WB_CSP_ENFORCE` | CSP 强制模式 | `0` |
| `WB_TRUST_PROXY` | 位于反向代理后时设 `1` | `0` |

---

## 四、数据备份与迁移

所有数据都在两处，**复制这两处即可完整迁移**：

| 内容 | 位置 |
| --- | --- |
| 数据库（用户、帖子、通知、作品、仓库…） | `server/data/class.db` |
| 上传文件（图片 / 视频 / 附件 / 头像） | `public/uploads/` |

**一键备份**：双击 `backup.bat`（Windows），或 `node server/backup.js`。

```bat
backup.bat               智能备份（上传目录没变就只备数据库）
backup.bat --full        强制完整备份
backup.bat --no-uploads  只备份数据库
backup.bat --dry-run     只报告，不写文件
backup.bat --keep 12     保留最近 12 份（默认 8 份）
```

脚本特性：数据库一致性快照（`wal_checkpoint` + `VACUUM INTO`，**服务运行时也能安全备份**）；
备份后校验（文件存在 + 大小 > 0 + 包内确实含 `.db`），不通过就改名 `.FAILED.zip` 并报错；
按上传目录指纹判断是否需要全量备份；自动清理旧备份；纯 Node 打包，跨平台行为一致。

**重置**：删除 `server/data/class.db` 后重启，或执行 `npm run reset-db`。

---

## 五、常用操作

**批量导入名单**：管理后台 → 成员管理 → 批量导入，每行一位，逗号/空格/制表符分隔：

```
姓名01,0001
姓名02,0002
```

**修改站点名称**：管理后台 → 站点设置（也可开启「作品审核模式」）。

**新增论坛分区**：论坛页 → 新建分区，可选学科分区或常驻分区，设置图标与说明。

**调整上传上限**：管理后台 → 站点设置 → 上传大小上限（10～2048 MB），改完立刻生效无需重启。

---

## 六、目录结构

```
class-site/
├── server/                     后端
│   ├── server.js               入口（Express 服务）
│   ├── db.js                   建表 + 初始数据
│   ├── auth.js                 登录鉴权、权限中间件
│   ├── security.js             安全头 / 登录限速 / 跨站校验 / 敏感路径
│   ├── backup.js               备份引擎
│   ├── zip.js                  纯 Node ZIP 打包器（零依赖）
│   ├── archive.js              压缩包读取与展开（防 Zip Slip、体积限制）
│   ├── languages.js            按文件路径识别编程语言
│   ├── limits.js               上传大小上限
│   ├── birthday.js             生日模块（日期工具 / 祝福 / 过期清理）
│   ├── routes/                 各业务接口（auth / forum / todos / repos / …）
│   └── data/                   SQLite 数据库（运行时生成，已 gitignore）
├── public/                     前端
│   ├── index.html              首页
│   ├── css/style.css           全站样式
│   ├── js/common.js            API 客户端 + 布局 + 通用组件
│   ├── js/theme.js             主题与外观偏好
│   ├── sw.js                   Service Worker：按账号隔离的本机缓存
│   ├── games/                  内置开源小游戏（每个目录含 LICENSE 与出处）
│   └── uploads/                用户上传（运行时生成）
├── miniprogram/                微信小程序版（14 个页面，复用同一后端）
├── tools/                      测试与运维脚本（run_all.js 为总入口）
├── package.json
├── .env.example                环境变量样例
├── backup.bat / start.bat      Windows 一键备份 / 启动
└── start.sh                    Linux / macOS 启动
```

---

## 七、常见问题

**启动报 `NODE_MODULE_VERSION` 不匹配**
升级过 Node 大版本。执行 `npm rebuild better-sqlite3` 后重启。

**端口被占用**
`PORT=8080 npm start`，或改 `.env` 里的 `PORT`。

**上传大文件失败**
单文件上限默认 1GB。走 Nginx 时需同步调大 `client_max_body_size`。

**忘记管理员密码**
删除 `server/data/class.db` 会连数据一起清空；只想重置密码可登录超级管理员账号在后台操作，
或用 `node server/reset.js` 查看可用参数。

**多台设备登录状态不同步**
本机缓存按账号隔离存在浏览器里，属正常设计；敏感操作以服务端为准。

---

## 八、技术说明

### 安全防护

规则集中在 `server/security.js`，按顺序挂载：敏感路径拦截 → 安全响应头 → 请求体解析 →
同源校验 → 挂载用户 → 登录限速。

- **登录防爆破**：同来源对同一账号 10 分钟内连续失败 8 次，锁定 2 分钟；成功登录立即清零。
  同时按「可信链 IP」和「TCP 连接地址」各记一份，伪造 `X-Forwarded-For` 绕不过去。
- **跨站写操作**：`POST/PUT/PATCH/DELETE` 带 `Origin` 时必须与 `Host` 同源（或列在白名单），
  否则 403。
- **敏感路径**：URL 第一段为 `.git` / `.env` / `node_modules` / `server` / `tools` 等，
  或后缀为 `.db` / `.bak` 等，一律 404。只匹配第一段，避免误伤用户上传的压缩包内容。
- **会话**：登录成功先作废请求里带的旧 token 再发新的；5xx 只回通用文案，内部错误只进服务端日志。

未包含：HTTPS 证书、WAF、验证码、跨进程共享限流——这些属于部署层，按需自行加固。

### 压缩包展开

`server/archive.js` 用纯 JS 解 zip / tar / tgz，7z / rar 调本机 7-Zip。
防护：Zip Slip、条目数上限、总解压量上限、单文件上限、压缩比上限。

### 语言标签

`server/languages.js` 的 `detectLanguages(paths, manual)` 是唯一规则源，
跳过 `node_modules` / `.git` 等第三方目录。作者手填的补充标签单独存储，
改文件或删文件后按剩余文件重算，不会把旧标签一直带回来。

---

## 九、测试

```bash
npm test
```

`tools/run_all.js` 会起一个隔离实例（独立数据库与端口），依次跑完整站冒烟、
各功能接口回归、真实点击回归、手机端审计、网络防护专项、后台增删成员等全套检查，
最后打印汇总。单项也可单独执行，例如：

```bash
node tools/smoke_test.js          # 整站页面 + 接口冒烟
node tools/stress_50.js           # 50 并发压测
node tools/mobile_audit.js        # 手机端 375×812 审计
node tools/security_test.js       # 安全防护专项
```

---

## 十、许可

代码可自由使用与修改。`public/games/` 下的 6 个小游戏来自各自的开源项目，
每个目录保留原始 `LICENSE` 与出处说明，遵循其原有许可。
