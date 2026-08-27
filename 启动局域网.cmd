@echo off
chcp 65001 >nul
title 极速逃脱 - 局域网服务
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo 未找到 Node.js。请先安装 Node.js 18 或更高版本。
  pause
  exit /b 1
)

node server.js --open
if errorlevel 1 pause
