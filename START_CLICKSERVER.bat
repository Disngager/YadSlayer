@echo off
title YAdSlayer Click Server
color 0A
echo.
echo  YAdSlayer Click Server - EMPYREAN LABS
echo  Lightweight: no OCR, just executes the extension's skip clicks.
echo  Keep this window open while watching YouTube. Ctrl+C to stop.
echo.
python "%~dp0vision\yadslayer_vision.py" --server-only
pause
