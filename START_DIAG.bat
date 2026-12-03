@echo off
title YAdSlayer DIAGNOSTIC (dry run - no clicks)
color 0E
echo.
echo  YAdSlayer DIAGNOSTIC - logs + screenshots where it WOULD click.
echo  The mouse is never moved. Let 1-2 ads play, then tell Claude.
echo.
python "%~dp0vision\yadslayer_vision.py" --dry
pause
