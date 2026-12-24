@echo off
rem agent-ask 的 Windows 入口，用法见 agent-ask --help
set PY=python
where py >nul 2>nul && set PY=py -3
%PY% -B -X utf8 "%~dp0..\app\agent_ask.py" %*
