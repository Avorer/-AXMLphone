#!/usr/bin/env python3
"""Write update.json for a release: python3 make-update-json.py APK TAG VERSION_CODE NOTES > update.json"""
import hashlib, json, sys
from pathlib import Path

apk, tag, code = Path(sys.argv[1]), sys.argv[2], int(sys.argv[3])
notes = sys.argv[4] if len(sys.argv) > 4 else ""
data = apk.read_bytes()
version = tag[1:] if tag.startswith("v") else tag
print(json.dumps({
    "version": version,
    "versionCode": code,
    "name": "AXML " + tag,
    "apk": "https://github.com/Avorer/AXMLPhone/releases/download/" + tag + "/" + apk.name,
    "size": len(data),
    "sha256": hashlib.sha256(data).hexdigest(),
    "notes": notes.strip()[:1500],
}, ensure_ascii=False, indent=2))
