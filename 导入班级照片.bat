@echo off
cd /d "%~dp0"

echo ============================================================
echo   班级照片/视频 一键导入
echo   把「班级合影」「班级活动」里的素材去重、压缩后导入网站
echo ============================================================
echo.

where python >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Python，请先安装 Python 3：https://www.python.org/downloads/
  echo        安装时请勾选 "Add Python to PATH"。
  pause
  exit /b 1
)

echo [1/4] 检查图像处理库 Pillow ...
chcp 65001 >nul
python -m pip install --quiet --upgrade Pillow
set "RC=%ERRORLEVEL%"
chcp 936 >nul
if not "%RC%"=="0" (
  echo [警告] Pillow 安装失败，照片将不会被压缩，直接复制原图。
)

echo.
echo [2/4] 扫描并压缩照片（照片多时需要几分钟，请耐心等待）...
chcp 65001 >nul
python server\import_media.py
set "RC=%ERRORLEVEL%"
chcp 936 >nul
if not "%RC%"=="0" (
  echo [错误] 处理失败，请把上面的报错信息发给管理员。
  pause
  exit /b 1
)

echo.
echo [3/4] 写入网站数据库 ...
chcp 65001 >nul
node server\import_media_db.js
set "RC=%ERRORLEVEL%"
chcp 936 >nul
if not "%RC%"=="0" (
  echo [错误] 写入失败。
  pause
  exit /b 1
)

echo.
echo [4/4] 完成！请重新启动网站（start.bat）后在浏览器刷新查看。
pause
