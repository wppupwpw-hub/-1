#!/usr/bin/env python3
"""يُشغَّل بعد `cap add android` وتوليد الأيقونات: ينسخ الموارد المتجهية ويضبط الشاشة الافتتاحية."""
import re, shutil, sys, pathlib

root = pathlib.Path(__file__).resolve().parent.parent
res = root / "android/app/src/main/res"
shutil.copytree(root / "native/android-res", res, dirs_exist_ok=True)

styles = res / "values/styles.xml"
s = styles.read_text(encoding="utf-8")
items = (
    '        <item name="windowSplashScreenBackground">@color/heart_icon_bg</item>\n'
    '        <item name="windowSplashScreenAnimatedIcon">@drawable/ic_heart_foreground</item>\n'
)
m = re.search(r'(<style name="AppTheme\.NoActionBarLaunch"[^>]*>)', s)
if not m:
    sys.exit("لم يُعثر على AppTheme.NoActionBarLaunch في styles.xml")
if "windowSplashScreenAnimatedIcon" in s:
    s = re.sub(r'\s*<item name="windowSplashScreen(Background|AnimatedIcon)">[^<]*</item>', "", s)
    m = re.search(r'(<style name="AppTheme\.NoActionBarLaunch"[^>]*>)', s)
s = s[:m.end()] + "\n" + items.rstrip("\n") + s[m.end():]
styles.write_text(s, encoding="utf-8")
print("تم: أيقونة متجهية + شاشة افتتاحية حادّة")
