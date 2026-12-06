/**
 * 上传根目录 —— 全站唯一一处定义。
 * routes/upload.js 往里写文件，todo_links.js 到期从这里删文件，两边必须指向同一个目录。
 */
const path = require('path');
const fs = require('fs');

const UPLOAD_ROOT = process.env.UPLOAD_ROOT
  ? path.resolve(process.env.UPLOAD_ROOT)
  : path.join(__dirname, '..', 'public', 'uploads');

if (!fs.existsSync(UPLOAD_ROOT)) fs.mkdirSync(UPLOAD_ROOT, { recursive: true });

module.exports = UPLOAD_ROOT;
