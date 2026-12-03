#!/usr/bin/env python3
"""Static integrity checker for SinkBrowser Xcode project."""

import json
import os
import plistlib
import re
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
PBXPROJ = os.path.join(ROOT, "SinkBrowser.xcodeproj", "project.pbxproj")
INFO_PLIST = os.path.join(ROOT, "SinkBrowser", "Resources", "Info.plist")
PRIVACY_PLIST = os.path.join(ROOT, "SinkBrowser", "Resources", "PrivacyInfo.xcprivacy")

errors = []

# 1. Validate Info.plist
with open(INFO_PLIST, "rb") as f:
    info = plistlib.load(f)
bg_modes = info.get("UIBackgroundModes", [])
if "audio" not in bg_modes:
    errors.append("Info.plist missing UIBackgroundModes: audio")
ats = info.get("NSAppTransportSecurity", {})
if not ats.get("NSAllowsLocalNetworking"):
    errors.append("Info.plist missing NSAppTransportSecurity.NSAllowsLocalNetworking = true")
for key in [
    "CFBundleDisplayName",
    "NSCameraUsageDescription",
    "NSMicrophoneUsageDescription",
    "NSPhotoLibraryAddUsageDescription",
]:
    if not info.get(key):
        errors.append(f"Info.plist missing {key}")

# 2. Validate PrivacyInfo.xcprivacy
with open(PRIVACY_PLIST, "rb") as f:
    privacy = plistlib.load(f)
if "NSPrivacyAccessedAPITypes" not in privacy:
    errors.append("PrivacyInfo.xcprivacy missing NSPrivacyAccessedAPITypes")

# 3. Validate Assets.xcassets JSON + icons
assets_root = os.path.join(ROOT, "SinkBrowser", "Resources", "Assets.xcassets")
for dirpath, _, filenames in os.walk(assets_root):
    for fn in filenames:
        if fn.endswith(".json"):
            with open(os.path.join(dirpath, fn), "r", encoding="utf-8") as f:
                data = json.load(f)
            for img in data.get("images", []):
                img_name = img.get("filename")
                if img_name and not os.path.exists(os.path.join(dirpath, img_name)):
                    errors.append(f"Missing asset image: {img_name}")

# 4. Validate project.pbxproj references match disk files
with open(PBXPROJ, "r", encoding="utf-8") as f:
    pbx = f.read()

referenced_paths = set(re.findall(r'path = "([^"]+)"; sourceTree = SOURCE_ROOT;', pbx))
for rel in sorted(referenced_paths):
    full = os.path.join(ROOT, rel)
    if not os.path.exists(full):
        errors.append(f"project.pbxproj references missing file: {rel}")

# Ensure embedded SinkWebApp folder reference + index.html exist
sink_web_app_rel = "SinkBrowser/EmbeddedServer/SinkWebApp"
if sink_web_app_rel not in referenced_paths:
    errors.append(f"project.pbxproj missing folder reference: {sink_web_app_rel}")
sink_web_index = os.path.join(ROOT, sink_web_app_rel, "index.html")
if not os.path.exists(sink_web_index):
    errors.append(f"Bundled Sink SPA missing index.html: {sink_web_index}")

# Ensure every Swift and JS file in SinkBrowser/ & SinkBrowserTests/ is referenced
for top in ("SinkBrowser", "SinkBrowserTests"):
    for dirpath, dirnames, filenames in os.walk(os.path.join(ROOT, top)):
        if dirpath.endswith(".xcassets") or dirpath.endswith("SinkWebApp"):
            dirnames[:] = []
            continue
        for fn in filenames:
            if fn.endswith((".swift", ".js", ".xcprivacy")):
                rel = os.path.relpath(os.path.join(dirpath, fn), ROOT)
                if rel not in referenced_paths:
                    errors.append(f"File not in project.pbxproj: {rel}")

# 5. Character-level Swift lexer for accurate brace/paren/bracket balance & SDK checks
def strip_swift_strings_and_comments(code: str) -> str:
    out = []
    i = 0
    n = len(code)
    while i < n:
        ch = code[i]
        nxt = code[i + 1] if i + 1 < n else ""
        # Line comment
        if ch == "/" and nxt == "/":
            while i < n and code[i] != "\n":
                i += 1
            continue
        # Block comment (supports nesting in Swift)
        if ch == "/" and nxt == "*":
            depth = 1
            i += 2
            while i < n and depth > 0:
                if code[i : i + 2] == "/*":
                    depth += 1
                    i += 2
                elif code[i : i + 2] == "*/":
                    depth -= 1
                    i += 2
                else:
                    i += 1
            continue
        # Raw string literal (#"..."#, ##"..."##, etc.)
        if ch == "#":
            j = i
            while j < n and code[j] == "#":
                j += 1
            hashes = j - i
            if j < n and code[j] == '"':
                if code[j : j + 3] == '"""':
                    end_delim = '"""' + ("#" * hashes)
                    i = j + 3
                else:
                    end_delim = '"' + ("#" * hashes)
                    i = j + 1
                pos = code.find(end_delim, i)
                if pos != -1:
                    i = pos + len(end_delim)
                else:
                    i = n
                continue
        # Multiline string literal
        if code[i : i + 3] == '"""':
            i += 3
            while i < n and code[i : i + 3] != '"""':
                if code[i] == "\\":
                    i += 2
                else:
                    i += 1
            i += 3
            continue
        # Single-line string literal (skipping \(...) nested interpolations)
        if ch == '"':
            i += 1
            while i < n and code[i] != '"':
                if code[i] == "\\":
                    if i + 1 < n and code[i + 1] == "(":
                        # Skip balanced interpolation expression
                        i += 2
                        pdepth = 1
                        while i < n and pdepth > 0:
                            if code[i] == '"':
                                i += 1
                                while i < n and code[i] != '"':
                                    if code[i] == "\\":
                                        i += 2
                                    else:
                                        i += 1
                                i += 1
                                continue
                            if code[i] == "(":
                                pdepth += 1
                            elif code[i] == ")":
                                pdepth -= 1
                            i += 1
                        continue
                    i += 2
                else:
                    i += 1
            i += 1
            continue
        out.append(ch)
        i += 1
    return "".join(out)

swift_count = 0
for top in ("SinkBrowser", "SinkBrowserTests"):
    for dirpath, _, filenames in os.walk(os.path.join(ROOT, top)):
        for fn in sorted(filenames):
            if not fn.endswith(".swift"):
                continue
            swift_count += 1
            path = os.path.join(dirpath, fn)
            rel = os.path.relpath(path, ROOT)
            with open(path, "r", encoding="utf-8") as f:
                raw = f.read()
            cleaned = strip_swift_strings_and_comments(raw)
            for open_ch, close_ch in [("{", "}"), ("(", ")"), ("[", "]")]:
                if cleaned.count(open_ch) != cleaned.count(close_ch):
                    errors.append(
                        f"Unbalanced {open_ch}{close_ch} in {rel}: "
                        f"{cleaned.count(open_ch)} vs {cleaned.count(close_ch)}"
                    )
            # Known macOS-only API check
            if ".playbackState =" in raw:
                errors.append(f"macOS-only MPNowPlayingInfoCenter.playbackState used in {rel}")

if errors:
    print("VERIFICATION FAILED:")
    for e in errors:
        print(f"  - {e}")
    sys.exit(1)

print(
    f"OK: Verified {swift_count} Swift files, {len(referenced_paths)} pbxproj file refs, "
    f"Info.plist (UIBackgroundModes: {bg_modes}), PrivacyInfo.xcprivacy, and Assets.xcassets."
)
