#!/usr/bin/env python3
"""
Add Skip-button templates from your own screenshots.
  Drag image files onto ADD_TEMPLATE.bat  (or: python add_template.py a.png b.png)
Crop roughly around the button; a dark button with light text works best.
"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from skipfinder import template_from_screenshot

if len(sys.argv) < 2:
    print(__doc__); sys.exit(1)
for p in sys.argv[1:]:
    try:
        print('  [+] added', template_from_screenshot(p))
    except Exception as e:
        print('  [!]', p, '->', e)
