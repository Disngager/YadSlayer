@echo off
title YAdSlayer Vision Engine
color 0A
echo.
echo  YAdSlayer Vision v1.3 - template match + click server
echo  ─────────────────────────────────────────
echo  Only clicks where it SEES the Skip Ad button.
echo  Keep this window open while watching YouTube.
echo  Ctrl+C to stop.
echo.
python "%~dp0vision\yadslayer_vision.py"
pause
