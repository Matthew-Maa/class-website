@echo off
cd /d "%~dp0"
echo ============================================
echo   班级空间 · 班级网站
echo ============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先到 https://nodejs.org 安装 Node 18 或更高版本。
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [1/2] 首次运行，正在安装依赖，请稍候...
  call npm install
  if errorlevel 1 (
    echo [错误] 依赖安装失败，请检查网络后重试。
    pause
    exit /b 1
  )
)

echo [2/2] 正在启动服务...
echo.
echo   启动后请用浏览器打开： http://localhost:8101
echo   登录方式：姓名 + 学号（默认密码为学号）
echo   关闭本窗口即可停止服务。
echo.

rem 延迟 3 秒再开浏览器，等 Node 服务起来（避免一打开就显示"无法访问"）
start "" /min cmd /c "timeout /t 3 /nobreak >nul & start http://localhost:8101"

rem 临时切到 UTF-8，让 Node 输出的中文正常显示
chcp 65001 >nul
node server/server.js
chcp 936 >nul

echo.
echo [服务已停止] 若为意外退出，请把上面的报错截图发给管理员。
pause
