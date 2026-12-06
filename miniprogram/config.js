/**
 * 小程序全局配置
 *
 * ⚠️ 上线前必改 BASE_URL：
 *   1) 正式环境必须是 **HTTPS** 域名（微信小程序强制要求，且不支持 IP）；
 *   2) 需在「微信公众平台 → 开发管理 → 开发设置 → 服务器域名」中把它加入
 *      request 合法域名 与 downloadFile 合法域名；
 *   3) 该域名须已完成 ICP 备案（2026 年起小程序备案亦为强制项）。
 *
 * 本地联调（微信开发者工具）：
 *   详情 → 本地设置 → 勾选「不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书」，
 *   即可直接用 http://127.0.0.1:8101 调试，无需任何域名配置。
 */
const BASE_URL = 'http://127.0.0.1:8101';
// const BASE_URL = 'https://your-domain.com';   // ← 正式环境改成你自己的域名

module.exports = {
  BASE_URL: BASE_URL,
  API: BASE_URL + '/api',
  // 图片 / 视频 / 附件与接口同域（后端返回的是 /uploads/... 这类相对路径）
  ASSET: BASE_URL,
  KEY: {
    TOKEN: 'classsite_token',
    USER: 'classsite_user'
  }
};
