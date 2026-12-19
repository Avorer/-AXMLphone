#!/usr/bin/env python3
"""Generate native AXML launcher and notification icons from the canonical web icon."""
from pathlib import Path
import json
import math
import plistlib
import xml.etree.ElementTree as ET

from PIL import Image, ImageDraw

ROOT = Path(".")
SOURCE = ROOT / "www/icons/icon-512.png"
if not SOURCE.is_file():
    raise SystemExit(f"Missing canonical icon: {SOURCE}")

icon = Image.open(SOURCE).convert("RGBA")
if icon.size != (512, 512):
    raise SystemExit(f"Expected 512x512 icon, got {icon.size}")

BLUE = "#328CE8"
ANDROID = ROOT / "android/app/src/main"
IOS_INFO = ROOT / "ios/App/App/Info.plist"

def save_png(image, path):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path, format="PNG", optimize=True)

# Android launcher icons: legacy density assets.
density_sizes = {
    "mdpi": 48,
    "hdpi": 72,
    "xhdpi": 96,
    "xxhdpi": 144,
    "xxxhdpi": 192,
}
if ANDROID.is_dir():
    for density, size in density_sizes.items():
        save_png(icon.resize((size, size), Image.Resampling.LANCZOS),
                 ANDROID / f"res/mipmap-{density}/ic_launcher.png")

    # Adaptive foreground: retain the original white disc + blue X, with
    # transparent pixels outside the disc so Android can apply its own mask.
    foreground = icon.copy()
    px = foreground.load()
    cx = cy = 255.5
    radius = 164.0
    for y in range(512):
        for x in range(512):
            if math.hypot(x - cx, y - cy) > radius:
                r, g, b, a = px[x, y]
                px[x, y] = (r, g, b, 0)
    foreground = foreground.resize((432, 432), Image.Resampling.LANCZOS)
    for density, size in {"mdpi":108,"hdpi":162,"xhdpi":216,"xxhdpi":324,"xxxhdpi":432}.items():
        save_png(foreground.resize((size, size), Image.Resampling.LANCZOS),
                 ANDROID / f"res/mipmap-{density}/ic_launcher_foreground.png")

    values = ANDROID / "res/values"
    values.mkdir(parents=True, exist_ok=True)
    # Capacitor's generated Android project already defines this color in
    # ic_launcher_background.xml. Update that resource in place instead of
    # creating a second resource with the same name.
    color_file = None
    color = None
    for candidate in sorted(values.glob("*.xml")):
        candidate_tree = ET.parse(candidate)
        candidate_root = candidate_tree.getroot()
        candidate_color = candidate_root.find("./color[@name='ic_launcher_background']")
        if candidate_color is not None:
            color_file, color, tree, root = candidate, candidate_color, candidate_tree, candidate_root
            break
    if color is None:
        color_file = values / "colors.xml"
        tree = ET.ElementTree(ET.Element("resources"))
        root = tree.getroot()
        color = ET.SubElement(root, "color", {"name":"ic_launcher_background"})
    color.text = BLUE
    tree.write(color_file, encoding="utf-8", xml_declaration=True)

    strings = values / "strings.xml"
    if strings.exists():
        tree = ET.parse(strings)
        root = tree.getroot()
    else:
        root = ET.Element("resources")
        tree = ET.ElementTree(root)
    app_name = root.find("./string[@name='app_name']")
    if app_name is None:
        app_name = ET.SubElement(root, "string", {"name":"app_name"})
    app_name.text = "AXML"
    tree.write(strings, encoding="utf-8", xml_declaration=True)

    adaptive_dir = ANDROID / "res/mipmap-anydpi-v26"
    adaptive_dir.mkdir(parents=True, exist_ok=True)
    (adaptive_dir / "ic_launcher.xml").write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
        '    <background android:drawable="@color/ic_launcher_background" />\n'
        '    <foreground android:drawable="@mipmap/ic_launcher_foreground" />\n'
        '    <monochrome android:drawable="@drawable/ic_stat_axml" />\n'
        '</adaptive-icon>\n', encoding="utf-8")

    # Android status-bar notification glyph: white X only, transparent canvas.
    mask = Image.new("L", (512, 512), 0)
    source_px = icon.load()
    mask_px = mask.load()
    for y in range(512):
        for x in range(512):
            if math.hypot(x - cx, y - cy) <= radius + 1:
                r, g, b, a = source_px[x, y]
                if r < 130 and g > 75 and b > 130 and b > g:
                    mask_px[x, y] = 255
    bbox = mask.getbbox()
    if not bbox:
        raise SystemExit("Could not extract the blue X from the canonical icon")
    glyph = mask.crop(bbox)
    glyph.thumbnail((72, 72), Image.Resampling.LANCZOS)
    stat = Image.new("RGBA", (96, 96), (0, 0, 0, 0))
    stat.putalpha(Image.new("L", (96, 96), 0))
    alpha = Image.new("L", (96, 96), 0)
    alpha.paste(glyph, ((96 - glyph.width)//2, (96 - glyph.height)//2))
    white = Image.new("RGBA", (96, 96), (255, 255, 255, 0))
    white.putalpha(alpha)
    save_png(white, ANDROID / "res/drawable-nodpi/ic_stat_axml.png")

    # Firebase uses this resource for notification payloads while the app is closed.
    manifest = ANDROID / "AndroidManifest.xml"
    tree = ET.parse(manifest)
    root = tree.getroot()
    ns = "{http://schemas.android.com/apk/res/android}"
    application = root.find("application")
    if application is None:
        raise SystemExit("AndroidManifest.xml has no application element")
    meta = application.find(f"meta-data[@{ns}name='com.google.firebase.messaging.default_notification_icon']")
    if meta is None:
        meta = ET.SubElement(application, "meta-data")
    meta.set(ns + "name", "com.google.firebase.messaging.default_notification_icon")
    meta.set(ns + "resource", "@drawable/ic_stat_axml")
    ET.register_namespace("android", "http://schemas.android.com/apk/res/android")
    tree.write(manifest, encoding="utf-8", xml_declaration=True)

# iOS launcher icon and explicit display name.
if IOS_INFO.is_file():
    with IOS_INFO.open("rb") as f:
        info = plistlib.load(f)
    info["CFBundleDisplayName"] = "AXML"
    info["CFBundleName"] = "AXML"
    with IOS_INFO.open("wb") as f:
        plistlib.dump(info, f)

    app_icon = ROOT / "ios/App/App/Assets.xcassets/AppIcon.appiconset"
    app_icon.mkdir(parents=True, exist_ok=True)
    save_png(icon.resize((1024, 1024), Image.Resampling.LANCZOS), app_icon / "AppIcon.png")
    (app_icon / "Contents.json").write_text(json.dumps({
        "images": [{
            "filename": "AppIcon.png",
            "idiom": "universal",
            "platform": "ios",
            "size": "1024x1024"
        }],
        "info": {"author": "xcode", "version": 1}
    }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

print("AXML native launcher icons, notification glyph and app display names generated.")
