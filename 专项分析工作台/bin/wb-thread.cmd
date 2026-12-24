@echo off
rem wb-thread 的 Windows 入口，用法见 wb-thread --help
set PY=python
where py >nul 2>nul && set PY=py -3
%PY% -B -X utf8 "%~dp0..\app\wb_thread.py" %*
