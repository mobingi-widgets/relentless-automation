@echo off
rem mobingi-agent - the AI agents' CLI for the mobingi overlays and mobingi-addon (see mobingi-agent.ps1)
powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0mobingi-agent.ps1" %*
exit /b %ERRORLEVEL%
