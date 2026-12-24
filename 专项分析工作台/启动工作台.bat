@echo off
rem 一站式分析工作台：Windows 双击启动（仅本机 127.0.0.1:8766）
chcp 65001 >nul
cd /d "%~dp0"
if "%WORKBENCH_PORT%"=="" set WORKBENCH_PORT=8766

set PY=
where py >nul 2>nul && set PY=py -3
if not defined PY where python >nul 2>nul && set PY=python
if not defined PY (
  echo 没有找到 Python。请先到 https://www.python.org/downloads/ 安装 Python 3.10 或更新版本，安装时勾选 "Add python.exe to PATH"。
  pause
  exit /b 1
)

set OLD=
for /f "tokens=5" %%p in ('netstat -ano ^| findstr /r /c:":%WORKBENCH_PORT% .*LISTENING"') do set OLD=%%p
if defined OLD (
  echo 端口 %WORKBENCH_PORT% 已被占用（进程号 %OLD%）。
  echo 如果是之前打开的工作台，先关掉那个窗口再双击本文件；否则先运行 set WORKBENCH_PORT=其他端口 再启动。
  pause
  exit /b 1
)

rem 启动前给代码拍一张快照（本机 git）。没装 git 或提交失败都不影响启动。
where git >nul 2>nul
if not errorlevel 1 (
  if not exist .git git init -q >nul 2>nul
  git add -A >nul 2>nul
  git -c user.name="workbench" -c user.email="workbench@localhost" commit -q -m "启动前快照 %date% %time:~0,5%" >nul 2>nul
)

%PY% -B -X utf8 app\server.py --port %WORKBENCH_PORT% --open
echo.
echo 工作台已停止。
pause
