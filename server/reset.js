/**
 * 重置数据库（危险操作：会清空所有数据，仅用于重新初始化）
 * 用法： npm run reset-db
 */
const path = require('path');
const fs = require('fs');

const dataDir = path.join(__dirname, 'data');
for (const f of ['class.db', 'class.db-wal', 'class.db-shm']) {
  const p = path.join(dataDir, f);
  if (fs.existsSync(p)) { fs.unlinkSync(p); console.log('已删除', p); }
}
console.log('数据库已清空，重新启动服务会自动重建并导入班级名单。');
