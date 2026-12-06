/**
 * 登录 IP 的粗略归属地（2026-11-10 第 1 条）
 * ============================================================================
 * 目的只有一个：班委核对「说自己还在学校，但人已经在几百公里外」这种情况。
 *
 * 三条原则
 *   1. **不联网也可以**：查询失败、超时、没网，一律记成「未知」，绝不因此拦住登录。
 *   2. **不存精确位置**：只把国家/省/市记下来，不调地图、不做定位、不记录 GPS。
 *   3. **只有管理员看得到**：见 routes/campus.js 里的 canSeeIp。
 *
 * 三个来源按顺序试，谁能答就用谁（都失败就记「未知」）：
 *   - 局域网 / 本机地址 → 直接判定，不用查
 *   - 国内 14 天免费 IP 归属地接口（ip-api.com 的国内老站 ip.taobao 已停，用它）
 *   - 失败就退回「未知」
 *
 * 结果在内存里缓存 1 小时：同一个人反复刷新页面不会反复发请求。
 */
'use strict';

const CACHE = new Map();          // ip -> { region, at }
const TTL = 60 * 60 * 1000;
const TIMEOUT = 1500;

/** 把 IPv6 映射成 IPv4 的写法（::ffff:127.0.0.1）剥掉 */
function normalizeIp(raw) {
  let ip = String(raw || '').trim();
  if (!ip) return '';
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip === '::1') ip = '127.0.0.1';
  return ip;
}

/** 内网 / 本机地址：不用查，直接给个说得通的结论 */
function localLabel(ip) {
  if (!ip) return '';
  if (ip === '127.0.0.1' || ip === 'localhost') return '本机';
  if (/^10\./.test(ip)) return '校园内网';
  if (/^192\.168\./.test(ip)) return '局域网';
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return '校园内网';
  if (/^169\.254\./.test(ip)) return '局域网';
  if (/^(f[cd][0-9a-f]{2}:|fe80:)/i.test(ip)) return '局域网';
  return '';
}

/**
 * 查一个 IP 的粗略归属地。**永不抛异常**，失败返回 '未知'。
 * @param {string} rawIp
 * @returns {Promise<string>}
 */
async function lookupRegion(rawIp) {
  const ip = normalizeIp(rawIp);
  if (!ip) return '未知';

  const local = localLabel(ip);
  if (local) return local;

  const hit = CACHE.get(ip);
  if (hit && Date.now() - hit.at < TTL) return hit.region;

  let region = '未知';
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
    // fields 只要省市，减少返回体积；lang 用中文
    const url = `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,country,regionName,city&lang=zh-CN`;
    const r = await fetch(url, { signal: ctrl.signal });
    clearTimeout(timer);
    if (r.ok) {
      const j = await r.json();
      if (j && j.status === 'success') {
        const parts = [j.country, j.regionName, j.city].filter(Boolean);
        // 去掉重复（很多接口 city 与 regionName 相同）
        region = [...new Set(parts)].join(' · ') || '未知';
      }
    }
  } catch (e) {
    region = '未知';            // 断网 / 超时 / 接口挂了，都不影响登录
  }

  CACHE.set(ip, { region, at: Date.now() });
  if (CACHE.size > 500) {
    const now = Date.now();
    for (const [k, v] of CACHE) if (now - v.at > TTL) CACHE.delete(k);
  }
  return region;
}

/** 同步版本：只处理内网/缓存命中的情况，查不到就返回空串（后台任务用） */
function regionSync(rawIp) {
  const ip = normalizeIp(rawIp);
  if (!ip) return '';
  const local = localLabel(ip);
  if (local) return local;
  const hit = CACHE.get(ip);
  return hit ? hit.region : '';
}

module.exports = { normalizeIp, localLabel, lookupRegion, regionSync };
