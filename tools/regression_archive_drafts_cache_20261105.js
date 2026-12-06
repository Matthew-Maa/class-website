/**
 * 2026-11-05 新三项 · 专项接口回归
 * ============================================================================
 * 覆盖：开发区压缩包（zip / tgz / tar / 7z）上传展开、原始包下载、二进制预览、
 *       路径穿越拒绝、越权替换、草稿箱隔离、Cookie 记住登录、离线兜底脚本。
 *
 * 用法（隔离实例）：
 *   BASE=http://127.0.0.1:8102 \
 *   DB_PATH=.../_test_sandbox/class.db \
 *   UPLOAD_ROOT=.../_test_sandbox/uploads \
 *   node tools/regression_archive_drafts_cache_20261105.js
 *
 * 所有造出来的仓库 / 草稿 / 上传文件都在 finally 里清掉；跑完会核对上传目录
 * 没有留下测试压缩包。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const { spawnSync } = require('child_process');

const AdmZip = require('adm-zip');
const BASE = process.env.BASE || 'http://127.0.0.1:8101';
const UPLOAD_ROOT = process.env.UPLOAD_ROOT || require('../server/upload_root');
const SEVENZIP = 'C:/Program Files/7-Zip/7z.exe';

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; fails.push(name + (extra ? ' — ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
}

/* ---------------------------- HTTP 小工具 ---------------------------- */
async function login(name, password, remember) {
  const body = { name, password };
  if (remember !== undefined) body.remember = remember;
  const res = await fetch(BASE + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')];
  return {
    status: res.status,
    cookie: (raw || []).filter(Boolean).map(c => c.split(';')[0]).join('; '),
    setCookie: (raw || []).filter(Boolean).join(' | '),
    body: await res.json()
  };
}
async function req(method, url, cookie, body) {
  const opt = { method, headers: cookie ? { cookie } : {} };
  if (body !== undefined) {
    opt.headers['Content-Type'] = 'application/json';
    opt.body = JSON.stringify(body);
  }
  const res = await fetch(BASE + url, opt);
  let j = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('json')) { try { j = await res.json(); } catch (e) {} }
  return { status: res.status, body: j, headers: res.headers };
}
async function upload(cookie, url, filename, buf, fields = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, String(v));
  fd.append('file', new Blob([buf]), filename);
  const res = await fetch(BASE + url, { method: 'POST', headers: cookie ? { cookie } : {}, body: fd });
  let j = null;
  try { j = await res.json(); } catch (e) {}
  return { status: res.status, body: j };
}

/* ---------------------------- 造压缩包 ---------------------------- */
function makeZip(entries) {
  const z = new AdmZip();
  for (const [p, data] of Object.entries(entries)) z.addFile(p, Buffer.isBuffer(data) ? data : Buffer.from(data));
  return z.toBuffer();
}
function tarHeader(name, size) {
  const b = Buffer.alloc(512);
  b.write(name, 0, 100, 'utf8');
  b.write('0000644\0', 100, 8);
  b.write('0000000\0', 108, 8);
  b.write('0000000\0', 116, 8);
  b.write(size.toString(8).padStart(11, '0') + '\0', 124, 12);
  b.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136, 12);
  b.fill(0x20, 148, 156);
  b.write('0', 156, 1);
  b.write('ustar\0', 257, 6);
  b.write('00', 263, 2);
  let sum = 0; for (const x of b) sum += x;
  b.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return b;
}
function makeTar(entries) {
  const parts = [];
  for (const [p, data] of Object.entries(entries)) {
    const d = Buffer.isBuffer(data) ? data : Buffer.from(data);
    parts.push(tarHeader(p, d.length), d, Buffer.alloc((512 - d.length % 512) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}
/** 用 7-Zip 造一个真 .7z（验证外部解压路径，不是只看代码） */
function make7z(entries) {
  if (!fs.existsSync(SEVENZIP)) return null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-test-7z-'));
  const out = path.join(tmp, 'pack.7z');
  try {
    const src = path.join(tmp, 'src');
    fs.mkdirSync(src, { recursive: true });
    for (const [p, data] of Object.entries(entries)) {
      const f = path.join(src, p);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, data);
    }
    const r = spawnSync(SEVENZIP, ['a', '-y', '-bso0', '-bsp0', out, path.join(src, '*')],
      { timeout: 30000, windowsHide: true });
    return r.status === 0 && fs.existsSync(out) ? { buf: fs.readFileSync(out), tmp } : { buf: null, tmp };
  } catch (e) { return { buf: null, tmp }; }
}

/* ---------------------------- 测试主体 ---------------------------- */
const createdRepos = [];       // { id, cookie }
const draftKeys = [];          // { key, cookie }
const tmpDirs = [];

function archiveDirFiles() {
  const dir = path.join(UPLOAD_ROOT, 'repo_archives');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(n => fs.statSync(path.join(dir, n)).isFile());
}

(async () => {
  console.log('\n=== 2026-11-05 新三项专项回归 ===\n' + BASE + '\n');
  const beforeArchives = archiveDirFiles().length;

  const admin = await login('示例站长', (process.env.TEST_ADMIN_PASS || 'devtest'));
  const member = await login('示例同学46', 'AAA00000047');
  ok('两个测试账号都登录成功', admin.status === 200 && member.status === 200);

  /* ---------- 1. Cookie 记住我 ---------- */
  console.log('\n[1] Cookie 记住登录');
  const rmOn = await login('示例同学46', 'AAA00000047', true);
  const rmOff = await login('示例同学46', 'AAA00000047', false);
  ok('勾了「记住我」下发 30 天持久 Cookie',
    rmOn.status === 200 && /max-age|expires/i.test(rmOn.setCookie), rmOn.setCookie.slice(0, 120));
  ok('不勾时是会话 Cookie（不含 Max-Age/Expires）',
    rmOff.status === 200 && !/max-age|expires/i.test(rmOff.setCookie), rmOff.setCookie.slice(0, 120));
  const me = await req('GET', '/api/auth/me', rmOn.cookie);
  ok('持久 Cookie 能正常认出本人', me.status === 200 && me.body.user && me.body.user.name === '示例同学46');

  /* ---------- 2. 压缩包上传展开（ZIP / TGZ / TAR / 7Z） ---------- */
  console.log('\n[2] 压缩包上传 → 一键展开');
  const png = Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001080600000' +
    '01f15c4890000000d4944415478da63fcffff3f0300050001ff9c9e1e' +
    '1d0000000049454e44ae426082', 'hex');
  const zipBuf = makeZip({
    'src/main.py': 'print("hello world")\n',
    'src/util.js': 'export const x = 1;\n',
    'README.md': '# 测试仓库\n',
    'img/logo.png': png,
    'empty/': ''
  });
  const zipUp = await upload(admin.cookie, '/api/repos/from-archive', '【测试】代码包.zip', zipBuf,
    { name: '【测试】压缩包验收', description: '自动跑完就删', language: 'Python' });
  ok('ZIP 上传成功并返回展开文件数',
    zipUp.status === 200 && zipUp.body && zipUp.body.ok && zipUp.body.file_count === 4,
    JSON.stringify(zipUp.body));
  if (zipUp.status === 200 && zipUp.body && zipUp.body.id) createdRepos.push({ id: zipUp.body.id, cookie: admin.cookie });
  const zipId = zipUp.body && zipUp.body.id;
  ok('ZIP 被识别为 ZIP 格式', zipUp.body && zipUp.body.format === 'ZIP', zipUp.body && zipUp.body.format);

  if (zipId) {
    const detail = await req('GET', '/api/repos/' + zipId, member.cookie);
    const files = (detail.body && detail.body.repo && detail.body.repo.files) || [];
    ok('仓库详情列出 4 个文件（空目录不算）', files.length === 4, '实际 ' + files.length);
    ok('文本文件被标成可预览', files.filter(f => /\.(py|js|md)$/.test(f.path)).every(f => !f.is_binary));
    ok('PNG 被标成二进制且 MIME 正确',
      files.some(f => f.path === 'img/logo.png' && f.is_binary === 1 && f.mime === 'image/png'));
    const txtFile = files.find(f => f.path === 'src/main.py');
    const txt = txtFile && await req('GET', `/api/repos/${zipId}/file/${txtFile.id}`, member.cookie);
    ok('文本文件内容逐字一致', txt && txt.body && txt.body.file.content === 'print("hello world")\n');
    const binFile = files.find(f => f.path === 'img/logo.png');
    const binDetail = binFile && await req('GET', `/api/repos/${zipId}/file/${binFile.id}`, member.cookie);
    ok('二进制文件详情不塞 base64 进 JSON（改走 raw）',
      binFile && binDetail.body.file.content === '' && /\/raw$/.test(binDetail.body.file.raw_url || ''));
    const raw = binFile && await fetch(BASE + `/api/repos/${zipId}/file/${binFile.id}/raw`, { headers: { cookie: member.cookie } });
    const rawBuf = raw ? Buffer.from(await raw.arrayBuffer()) : Buffer.alloc(0);
    ok('二进制原字节可下载且与上传一致', raw && raw.status === 200 && rawBuf.equals(png));
    ok('二进制响应带 sandbox / nosniff',
      raw && raw.headers.get('content-security-policy') === "sandbox; default-src 'none'" &&
      raw.headers.get('x-content-type-options') === 'nosniff');
    const dl = await fetch(BASE + `/api/repos/${zipId}/archive`, { headers: { cookie: member.cookie } });
    const dlBuf = Buffer.from(await dl.arrayBuffer());
    ok('原始压缩包能下载且字节与上传一致', dl.status === 200 && dlBuf.equals(zipBuf));
    ok('下载保留了中文原文件名',
      /filename\*=UTF-8''/.test(dl.headers.get('content-disposition') || '') &&
      /attachment/.test(dl.headers.get('content-disposition') || ''));
  }

  const tgzBuf = zlib.gzipSync(makeTar({ 'a.txt': 'from tgz\n', 'dir/b.md': '# md\n' }));
  const tgzUp = await upload(admin.cookie, '/api/repos/from-archive', '【测试】代码包.tgz', tgzBuf,
    { name: '【测试】TGZ 验收' });
  ok('TGZ 上传展开成功', tgzUp.status === 200 && tgzUp.body && tgzUp.body.file_count === 2,
    JSON.stringify(tgzUp.body));
  if (tgzUp.status === 200 && tgzUp.body && tgzUp.body.id) createdRepos.push({ id: tgzUp.body.id, cookie: admin.cookie });

  const tarBuf = makeTar({ 'only.c': 'int main(){return 0;}\n' });
  const tarUp = await upload(admin.cookie, '/api/repos/from-archive', '【测试】代码包.tar', tarBuf,
    { name: '【测试】TAR 验收' });
  ok('TAR 上传展开成功', tarUp.status === 200 && tarUp.body && tarUp.body.file_count === 1,
    JSON.stringify(tarUp.body));
  if (tarUp.status === 200 && tarUp.body && tarUp.body.id) createdRepos.push({ id: tarUp.body.id, cookie: admin.cookie });

  const sz = make7z({ 'seven.txt': '7z works\n', 'sub/nested.json': '{"ok":true}\n' });
  if (sz && sz.tmp) tmpDirs.push(sz.tmp);
  if (sz && sz.buf) {
    const sevenUp = await upload(admin.cookie, '/api/repos/from-archive', '【测试】代码包.7z', sz.buf,
      { name: '【测试】7Z 验收' });
    ok('7z 上传展开成功（外部 7-Zip 路径）',
      sevenUp.status === 200 && sevenUp.body && sevenUp.body.file_count === 2, JSON.stringify(sevenUp.body));
    if (sevenUp.status === 200 && sevenUp.body && sevenUp.body.id) createdRepos.push({ id: sevenUp.body.id, cookie: admin.cookie });
  } else {
    ok('7z 上传展开成功（外部 7-Zip 路径）', false, '本机没有可用的 7-Zip，无法实测');
  }

  /* ---------- 3. 安全：路径穿越 / 非法格式 / 越权 ---------- */
  console.log('\n[3] 安全边界');
  const evilTar = zlib.gzipSync(makeTar({ '../evil.txt': 'should not escape\n', 'good.txt': 'ok\n' }));
  const evilUp = await upload(admin.cookie, '/api/repos/from-archive', '【测试】穿越.tgz', evilTar,
    { name: '【测试】穿越验收' });
  if (evilUp.status === 200 && evilUp.body && evilUp.body.id) {
    createdRepos.push({ id: evilUp.body.id, cookie: admin.cookie });
    const d = await req('GET', '/api/repos/' + evilUp.body.id, admin.cookie);
    const paths = ((d.body && d.body.repo && d.body.repo.files) || []).map(f => f.path);
    ok('含 ../ 的包：危险条目被丢掉，安全条目保留',
      paths.length === 1 && paths[0] === 'good.txt' && !paths.some(p => p.includes('..')), paths.join(','));
    ok('路径穿越回报 skipped 数量', evilUp.body.skipped >= 1, 'skipped=' + evilUp.body.skipped);
  } else ok('含 ../ 的包：危险条目被丢掉，安全条目保留', false, JSON.stringify(evilUp.body));

  // adm-zip 会把 ../ 悄悄规范化掉，所以这里必须用 tar 头写真正的穿越路径
  const allEvil = zlib.gzipSync(makeTar({ '../a.txt': 'x', '../../b.txt': 'y' }));
  const allEvilUp = await upload(admin.cookie, '/api/repos/from-archive', '【测试】全穿越.tgz', allEvil,
    { name: '【测试】全穿越' });
  ok('整包都是危险路径时被拒绝', allEvilUp.status === 400, 'HTTP ' + allEvilUp.status);

  const badExt = await upload(admin.cookie, '/api/repos/from-archive', '【测试】不是压缩包.exe', Buffer.from('MZ'), {});
  ok('非压缩包扩展名被拒绝', badExt.status === 400, 'HTTP ' + badExt.status);

  const noLogin = await upload(null, '/api/repos/from-archive', '【测试】未登录.zip', zipBuf, {});
  ok('未登录上传压缩包被拒', noLogin.status === 401, 'HTTP ' + noLogin.status);

  if (zipId) {
    const replaceByOther = await upload(member.cookie, `/api/repos/${zipId}/from-archive`, '【测试】越权.zip',
      makeZip({ 'hack.txt': 'x' }), {});
    ok('普通同学不能替换别人的仓库', replaceByOther.status === 403, 'HTTP ' + replaceByOther.status);
    const replaceOk = await upload(admin.cookie, `/api/repos/${zipId}/from-archive`, '【测试】换包.tgz',
      zlib.gzipSync(makeTar({ 'new.txt': 'replaced\n' })), {});
    ok('作者能整包替换', replaceOk.status === 200 && replaceOk.body && replaceOk.body.file_count === 1,
      JSON.stringify(replaceOk.body));
  }

  /* ---------- 4. 草稿箱：隔离 / 覆盖 / 边界 / 删除 ---------- */
  console.log('\n[4] 每人一份的草稿箱');
  const K1 = '【测试】草稿A', K2 = '【测试】草稿B';
  const put1 = await req('PUT', '/api/drafts', member.cookie,
    { key: K1, title: '写到一半的帖子', page: 'post.html', data: { title: '草稿标题', body: '正文' } });
  ok('同学能存草稿', put1.status === 200 && put1.body && put1.body.ok);
  draftKeys.push({ key: K1, cookie: member.cookie });
  const put2 = await req('PUT', '/api/drafts', admin.cookie,
    { key: K2, title: '管理员的草稿', page: 'dev.html', data: { x: 1 } });
  ok('管理员也能存自己的草稿', put2.status === 200 && put2.body && put2.body.ok);
  draftKeys.push({ key: K2, cookie: admin.cookie });

  const memberList = await req('GET', '/api/drafts', member.cookie);
  const adminList = await req('GET', '/api/drafts', admin.cookie);
  ok('同学只看得到自己的草稿',
    (memberList.body.items || []).some(x => x.key === K1) &&
    !(memberList.body.items || []).some(x => x.key === K2));
  ok('管理员看不到同学的草稿',
    (adminList.body.items || []).some(x => x.key === K2) &&
    !(adminList.body.items || []).some(x => x.key === K1));
  ok('草稿内容按 JSON 原样取回',
    (memberList.body.items || []).find(x => x.key === K1) &&
    (memberList.body.items || []).find(x => x.key === K1).data.body === '正文');
  ok('草稿条目不暴露 user_id',
    (memberList.body.items || []).every(x => !('user_id' in x)));

  const upsert = await req('PUT', '/api/drafts', member.cookie,
    { key: K1, title: '改过的标题', page: 'post.html', data: { body: '新正文' } });
  const afterUpsert = await req('GET', '/api/drafts', member.cookie);
  const one = (afterUpsert.body.items || []).find(x => x.key === K1);
  ok('同一 key 重复保存是覆盖而不是新增',
    upsert.status === 200 && afterUpsert.body.count === memberList.body.count && one && one.data.body === '新正文');

  const emptyKey = await req('PUT', '/api/drafts', member.cookie, { key: '  ', data: {} });
  ok('空 key 被拒绝', emptyKey.status === 400, 'HTTP ' + emptyKey.status);
  const tooBig = await req('PUT', '/api/drafts', member.cookie, { key: '【测试】超大草稿', data: { s: 'x'.repeat(230 * 1024) } });
  ok('超 200KB 的草稿被拒绝', tooBig.status === 413, 'HTTP ' + tooBig.status);

  const crossDelete = await req('DELETE', '/api/drafts/one', admin.cookie, { key: K1 });
  const afterCross = await req('GET', '/api/drafts', member.cookie);
  ok('别人删不掉我的草稿', crossDelete.status === 200 &&
    (afterCross.body.items || []).some(x => x.key === K1));

  const dNoAuth = await req('GET', '/api/drafts', null);
  ok('未登录读草稿被拒', dNoAuth.status === 401, 'HTTP ' + dNoAuth.status);

  /* ---------- 5. 离线兜底与缓存边界 ---------- */
  console.log('\n[5] 本机缓存 / 离线兜底');
  const swRes = await fetch(BASE + '/sw.js');
  const swText = await swRes.text();
  ok('/sw.js 可访问且是 network-first', swRes.status === 200 && /fetch\(req\)/.test(swText));
  ok('离线兜底跳过 /api/ 数据（不缓存别人的内容）',
    /pathname\.startsWith\('\/api\/'\)/.test(swText));
  ok('缓存名带版本号，升级会清掉旧缓存',
    /wb-class-v\d/.test(swText) && /caches\.delete\(k\)/.test(swText));
  const commonJs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'common.js'), 'utf8');
  ok('本机缓存按账号隔离（换人会清空）',
    /OWNER_KEY/.test(commonJs) && /CacheBox\.clearAll\(\)/.test(commonJs));
  ok('草稿同步到服务器、断网也不丢本机那份',
    /API\.put\('\/drafts'/.test(commonJs) && /localStorage/.test(commonJs));
  ok('弹窗有内容时点遮罩不会直接关掉',
    /data-draft|draftOn/.test(commonJs) && /有内容/.test(commonJs));

  /* ---------- 6. 清理 ---------- */
  console.log('\n[6] 清理测试数据');
  let cleaned = 0;
  for (const r of createdRepos) {
    const d = await req('DELETE', '/api/repos/' + r.id, r.cookie);
    if (d.status === 200) cleaned++;
  }
  ok('测试仓库全部删除（' + cleaned + '/' + createdRepos.length + '）', cleaned === createdRepos.length);
  for (const d of draftKeys) await req('DELETE', '/api/drafts/one', d.cookie, { key: d.key });
  const listAfter = await req('GET', '/api/drafts', member.cookie);
  ok('同学草稿箱已清空测试数据',
    !(listAfter.body.items || []).some(x => x.key.startsWith('【测试】')));
  const adminAfter = await req('GET', '/api/drafts', admin.cookie);
  ok('管理员草稿箱已清空测试数据',
    !(adminAfter.body.items || []).some(x => x.key.startsWith('【测试】')));
  const afterArchives = archiveDirFiles().length;
  ok('上传目录没有留下测试压缩包', afterArchives === beforeArchives,
    '前 ' + beforeArchives + ' / 后 ' + afterArchives);

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  if (fail) { console.log('\n失败项：'); fails.forEach(f => console.log('  · ' + f)); }
  console.log('');
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('\n测试异常：' + (e && e.stack || e));
  console.log('\n=== 结果：' + pass + ' 通过 / ' + (fail + 1) + ' 失败 ===');
  process.exit(1);
}).finally(() => {
  for (const d of tmpDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) {} }
});
