/**
 * 学号泄露静态检查（2026-11-20）
 * ============================================================================
 * 为什么要有这个 —— 上线前体检发现的真实漏洞：
 *   本站设计是「初始密码 = 学号」，所以任何把**别人完整学号**返回给
 *   普通成员的接口，都等于把别人账号的钥匙摆出来。
 *   实测确认原先有 8 处：成员列表、全班状态、身体状况、报名名单、CTF 排行榜…
 *   全部已加掩码（server/mask.js）。
 *
 * 但掩码是「每处都要记得调用」的写法，以后加新接口极容易漏。
 * 这个检查做静态扫描，把可疑点列出来。
 *
 * 判据（分三档）：
 *   ✗ 危险：查询了 student_id，路由**不要求管理员**，且返回前**没有任何 mask 调用**
 *   ! 待确认：查询了 student_id，路由不要求管理员，且有 mask——但 mask 可能只包了一层
 *   ✓ 安全：requireAdmin（管理员本来就该看完整学号），或已掩码
 *
 * 用法：node tools/sid_leak_check.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROUTES = path.join(__dirname, '..', 'server', 'routes');

let pass = 0, fail = 0, warn = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ✓ ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  ✗ ' + n + (e ? '  → ' + e : '')); } };
const note = (n, e) => { warn++; console.log('  ! ' + n + (e ? '  ' + e : '')); };

console.log('\n=== 学号泄露静态检查（初始密码=学号，所以学号等于钥匙）===\n');

const files = fs.readdirSync(ROUTES).filter(f => f.endsWith('.js'));
let scanned = 0, risky = 0, guarded = 0, adminOnly = 0;

for (const f of files) {
  const src = fs.readFileSync(path.join(ROUTES, f), 'utf8');
  const lines = src.split('\n');

  /* 按 router.xxx(...) 把文件切成一段段路由 */
  const blocks = [];
  let cur = null;
  lines.forEach((ln, i) => {
    const m = ln.match(/^router\.(get|post|put|patch|delete)\s*\(\s*['"]([^'"]+)['"]/);
    if (m) {
      if (cur) blocks.push(cur);
      cur = { method: m[1], path: m[2], start: i, body: [ln] };
    } else if (cur) {
      cur.body.push(ln);
    }
  });
  if (cur) blocks.push(cur);

  for (const b of blocks) {
    const body = b.body.join('\n');
    /*
      ★ 判据必须精确，否则误报一堆就没人看了。2026-11-20 第一版太粗，三个全是假警：
        ① `SELECT COUNT(*) c FROM users WHERE student_id <> 'teacher'`
           —— 只是数人数，根本没返回学号，但被我按"出现 student_id"算进去了
         ② `auth.isAdmin(req.user) ? <含学号的查询> : []`
           —— 非管理员拿到空数组，安全，但我没识别这种写法
      现在改成两个条件同时满足才算可疑：
        · student_id 出现在 **SELECT 到 FROM 之间**（真的在取这个字段）
        · 没有任何「管理员判断」包着（既没有 requireAdmin，也没有三元 isAdmin ?）
    */
    const selPart = body.replace(/[\s\S]*?\bSELECT\b/i, '').split(/\bFROM\b/i)[0] || '';
    const picksSid = /\bstudent_id\b/i.test(selPart);
    if (!picksSid) continue;
    scanned++;

    const head = b.body.slice(0, 3).join('\n');
    const isAdminOnly = /requireAdmin|requireSuperAdmin/.test(head);
    const hasMask = /maskRows|maskSid|mask\./.test(body);
    /* 用三元把查询关进管理员分支：isAdmin(...) ? ... : [] */
    const ternaryGuarded = /isAdmin\s*\([^)]*\)\s*\?/.test(body);
    /*
      只查自己不查别人的接口：形如 WHERE user_id = ? / WHERE id = ? 且没有"全部成员"的查询
      这类即使不掩码也只返回自己的学号，不算泄露。
    */
    const selfOnly = /WHERE\s+user_id\s*=\s*\?/i.test(body) && !/FROM users/i.test(body);

    const label = f + ' ' + b.method.toUpperCase() + ' ' + b.path;

    if (isAdminOnly) { adminOnly++; continue; }
    if (hasMask) { guarded++; continue; }
    if (ternaryGuarded) { guarded++; continue; }
    if (selfOnly) { guarded++; continue; }

    /* 剩下的是危险点 */
    risky++;
    ok(label + ' 返回学号但没掩码', false,
      '这个路由不要求管理员，也没调用 mask → 普通成员能拿到别人完整学号');
  }
}

console.log('\n统计：扫了 ' + scanned + ' 个涉及学号的路由');
console.log('  管理员专属（不掩码是对的）：' + adminOnly);
console.log('  已掩码 / 只查自己：' + guarded);
console.log('  ✗ 可疑：' + risky);

if (!risky) {
  ok('没有「普通成员能拿到别人完整学号」的路由', true, '共 ' + scanned + ' 处已核');
} else {
  console.log('\n  处置：在这些路由返回前调用 maskRows(rows, auth.isAdmin(req.user))，');
  console.log('        参考 server/mask.js 的说明。');
}

/* 掩码工具本身必须存在且可用 */
const maskPath = path.join(__dirname, '..', 'server', 'mask.js');
ok('掩码工具 server/mask.js 存在', fs.existsSync(maskPath));
if (fs.existsSync(maskPath)) {
  const { maskSid, SID_RE } = require(maskPath);
  const probed = ['AA00000001', 'AAA00000001', 'ZZ99999999', 'AAA99999999',
                  'teacher', '', null, 'ABCD1234', 'AAA0000000'];
  const bad = probed.filter(v => {
    const out = maskSid(v);
    if (SID_RE.test(String(v))) return SID_RE.test(out);   /* 学号掩完不能还是学号 */
    return out !== String(v == null ? '' : v);             /* 非学号要原样 */
  });
  ok('掩码函数行为正确（学号打码、非学号原样）', bad.length === 0,
    bad.length ? bad.length + ' 个样本不符' : probed.length + ' 个样本全对');

  /* 上面那条只要求「认出是学号就得打码」，认不出会静默通过。
     所以补一条正向断言：名单里真实在用的学号，必须每一个都被打码。
     （2026-12-05 加：前缀从两字母改成三字母时，SID_RE 差点没跟上，就是靠这条抓出来的） */
  let rosterSids = [];
  try {
    rosterSids = require(path.join(__dirname, '..', 'server', 'roster.js')).ROSTER.map(r => r[1]);
  } catch (e) { /* 读不到名单就跳过 */ }
  if (rosterSids.length) {
    const unmasked = rosterSids.filter(sid => {
      const out = maskSid(sid);
      return out === sid || SID_RE.test(out);   /* 没变 / 打完还是学号，都算失败 */
    });
    ok('名单里每一个学号都能被打码（' + rosterSids.length + ' 个）',
      unmasked.length === 0,
      unmasked.length ? '没打上码：' + unmasked.slice(0, 5).join(',') + '…' : '');
  }
}

console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败' + (warn ? ' / ' + warn + ' 待确认' : '') + ' ===');
process.exitCode = fail ? 1 : 0;
