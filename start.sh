#!/usr/bin/env bash
# 班级空间 启动脚本
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未检测到 Node.js，请先安装 Node 18 或更高版本：https://nodejs.org"
  exit 1
fi

if [ ! -d node_modules ]; then
  echo "[1/2] 首次运行，正在安装依赖..."
  npm install
fi

echo "[2/2] 启动中... 访问 http://localhost:${PORT:-8101}"
exec node server/server.js
