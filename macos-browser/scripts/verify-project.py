#!/usr/bin/env python3
"""
Static verification suite for SinkBrowserMac (native macOS Xcode project).
Runs on any Linux/macOS machine without requiring Xcode:
  1. Validates XML plists (Info.plist, SinkBrowserMac.entitlements, PrivacyInfo.xcprivacy).
  2. Validates Assets.xcassets (AppIcon macOS slots + AccentColor).
  3. Validates SinkBrowserMac.xcodeproj/project.pbxproj references, macOS SDKROOT, and target completeness.
  4. Validates bundled SinkWebApp SPA (index.html + assets).
  5. Validates WKContentRuleList JSON rules in ContentBlockerManager.swift.
  6. Checks JS syntax of all 4 injected scripts with `node --check` (if node is installed).
  7. Checks Swift delimiter balance (braces/parens) across all Swift files.
  8. Strictly audits every Swift file for forbidden iOS-only APIs and SwiftUI modifiers.
"""

from __future__ import annotations

import json
import plistlib
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP_DIR = ROOT / "SinkBrowserMac"
TESTS_DIR = ROOT / "SinkBrowserMacTests"
PBX_PATH = ROOT / "SinkBrowserMac.xcodeproj" / "project.pbxproj"

errors: list[str] = []


def check(cond: bool, msg: str) -> None:
    if not cond:
        errors.append(msg)


def verify_plists() -> None:
    info_path = APP_DIR / "Resources" / "Info.plist"
    with info_path.open("rb") as f:
        info = plistlib.load(f)
    check(info.get("CFBundleDisplayName") == "Синк Браузер", "Info.plist missing CFBundleDisplayName")
    check(info.get("NSPrincipalClass") == "NSApplication", "Info.plist must set NSPrincipalClass = NSApplication")
    ats = info.get("NSAppTransportSecurity", {})
    check(ats.get("NSAllowsLocalNetworking") is True, "Info.plist must allow local networking for 127.0.0.1 Sink server")

    ent_path = APP_DIR / "Resources" / "SinkBrowserMac.entitlements"
    with ent_path.open("rb") as f:
        ent = plistlib.load(f)
    check(ent.get("com.apple.security.network.client") is True, "Entitlements missing network.client")
    check(ent.get("com.apple.security.network.server") is True, "Entitlements missing network.server")

    priv_path = APP_DIR / "Resources" / "PrivacyInfo.xcprivacy"
    with priv_path.open("rb") as f:
        priv = plistlib.load(f)
    check(priv.get("NSPrivacyTracking") is False, "PrivacyInfo.xcprivacy must declare NSPrivacyTracking = false")


def verify_assets() -> None:
    icon_dir = APP_DIR / "Resources" / "Assets.xcassets" / "AppIcon.appiconset"
    contents = json.loads((icon_dir / "Contents.json").read_text(encoding="utf-8"))
    images = contents.get("images", [])
    check(len(images) >= 10, f"Expected 10 macOS AppIcon slots, got {len(images)}")
    for img in images:
        check(img.get("idiom") == "mac", f"Non-mac icon idiom: {img}")
        fn = img.get("filename")
        check(bool(fn) and (icon_dir / fn).is_file(), f"Missing icon file: {fn}")


def verify_pbxproj() -> None:
    text = PBX_PATH.read_text(encoding="utf-8")
    check("SDKROOT = macosx;" in text, "pbxproj must target SDKROOT = macosx")
    check("MACOSX_DEPLOYMENT_TARGET = 14.0;" in text, "pbxproj must target MACOSX_DEPLOYMENT_TARGET = 14.0")
    check("iphoneos" not in text, "pbxproj must not reference iphoneos")
    check("SUPPORTS_MACCATALYST" not in text, "pbxproj must be pure macOS (not Mac Catalyst)")

    # Verify every path in PBXFileReference exists on disk
    file_refs = re.findall(r'isa = PBXFileReference;.*?path = "([^"]+)";\s*sourceTree = SOURCE_ROOT;', text)
    check(len(file_refs) > 30, f"Too few PBXFileReference entries: {len(file_refs)}")
    ref_set = set(file_refs)
    for rel in file_refs:
        check((ROOT / rel).exists(), f"Dangling pbxproj file reference: {rel}")

    # Verify every Swift file on disk is registered in pbxproj
    for swift_file in list(APP_DIR.rglob("*.swift")) + list(TESTS_DIR.rglob("*.swift")):
        rel = swift_file.relative_to(ROOT).as_posix()
        check(rel in ref_set, f"Swift file missing from pbxproj: {rel}")

    # Verify all 4 JS engines are registered
    for js_name in [
        "SinkBrowserMac/Browser/AdBlockerScript.js",
        "SinkBrowserMac/MediaBackgrounding/Resources/MediaBackgroundingScript.js",
        "SinkBrowserMac/MediaBackgrounding/Resources/FindInPageScript.js",
        "SinkBrowserMac/SinkExtension/Resources/SinkBridgeScript.js",
    ]:
        check(js_name in ref_set, f"JS engine missing from pbxproj: {js_name}")


def verify_webapp_bundle() -> None:
    web_dir = APP_DIR / "EmbeddedServer" / "SinkWebApp"
    index_html = web_dir / "index.html"
    check(index_html.is_file(), "Missing SinkWebApp/index.html")
    assets_dir = web_dir / "assets"
    check(assets_dir.is_dir() and any(assets_dir.glob("*.js")), "Missing bundled SinkWebApp/assets/*.js")
    check(assets_dir.is_dir() and any(assets_dir.glob("*.css")), "Missing bundled SinkWebApp/assets/*.css")


def verify_content_blocker_rules() -> None:
    cb_path = APP_DIR / "Browser" / "ContentBlockerManager.swift"
    text = cb_path.read_text(encoding="utf-8")
    m = re.search(r'adBlockRulesJSON\s*=\s*#?"""\n(.*?)\n\s*"""#?', text, re.S)
    check(m is not None, "Could not locate ContentBlockerManager.adBlockRulesJSON")
    if m:
        try:
            rules = json.loads(m.group(1))
            check(isinstance(rules, list) and len(rules) >= 10, "ContentBlockerManager.adBlockRulesJSON has too few rules")
        except json.JSONDecodeError as exc:
            errors.append(f"Invalid ContentBlockerManager.adBlockRulesJSON: {exc}")


def verify_js_syntax() -> None:
    node = shutil.which("node")
    if not node:
        return
    js_files = [
        APP_DIR / "Browser" / "AdBlockerScript.js",
        APP_DIR / "MediaBackgrounding" / "Resources" / "MediaBackgroundingScript.js",
        APP_DIR / "MediaBackgrounding" / "Resources" / "FindInPageScript.js",
        APP_DIR / "SinkExtension" / "Resources" / "SinkBridgeScript.js",
    ]
    for jf in js_files:
        res = subprocess.run([node, "--check", str(jf)], capture_output=True, text=True)
        check(res.returncode == 0, f"JS syntax error in {jf.name}: {res.stderr.strip()}")


def strip_swift_strings_and_comments(src: str) -> str:
    out: list[str] = []
    i = 0
    n = len(src)
    while i < n:
        ch = src[i]
        nxt = src[i + 1] if i + 1 < n else ""
        if ch == "/" and nxt == "/":
            i = src.find("\n", i)
            if i == -1:
                break
            out.append("\n")
            i += 1
        elif ch == "/" and nxt == "*":
            depth = 1
            i += 2
            while i < n and depth > 0:
                if src[i : i + 2] == "/*":
                    depth += 1
                    i += 2
                elif src[i : i + 2] == "*/":
                    depth -= 1
                    i += 2
                else:
                    i += 1
        elif ch == "#" and i + 1 < n and src[i + 1] == '"':
            # Swift raw string literal: #"..."# or #"""..."""#
            hashes = 0
            while i + hashes < n and src[i + hashes] == "#":
                hashes += 1
            if src[i + hashes : i + hashes + 3] == '"""':
                closing = '"""' + ("#" * hashes)
                end_idx = src.find(closing, i + hashes + 3)
                i = (end_idx + len(closing)) if end_idx != -1 else n
            elif i + hashes < n and src[i + hashes] == '"':
                closing = '"' + ("#" * hashes)
                end_idx = src.find(closing, i + hashes + 1)
                i = (end_idx + len(closing)) if end_idx != -1 else n
            else:
                out.append(ch)
                i += 1
        elif src[i : i + 3] == '"""':
            i += 3
            while i < n and src[i : i + 3] != '"""':
                if src[i] == "\\":
                    i += 2
                else:
                    i += 1
            i += 3
        elif ch == '"':
            i += 1
            while i < n and src[i] != '"':
                if src[i] == "\\":
                    i += 2
                else:
                    i += 1
            i += 1
        else:
            out.append(ch)
            i += 1
    return "".join(out)


def verify_swift_files_and_macos_purity() -> None:
    forbidden_patterns = [
        (r"\bimport\s+UIKit\b", "import UIKit"),
        (r"\bimport\s+AVFoundation\b", "import AVFoundation (iOS AVAudioSession is not used on macOS)"),
        (r"\bAVAudioSession\b", "AVAudioSession"),
        (r"\bUIApplication\b", "UIApplication"),
        (r"\bUIBackgroundTask", "UIBackgroundTask"),
        (r"\bUIColor\b", "UIColor"),
        (r"\bUIImage\b", "UIImage"),
        (r"\bUIScreen\b", "UIScreen"),
        (r"\bUIPasteboard\b", "UIPasteboard"),
        (r"\bUIViewRepresentable\b", "UIViewRepresentable"),
        (r"\ballowsInlineMediaPlayback\b", "iOS-only WKWebViewConfiguration.allowsInlineMediaPlayback"),
        (r"\ballowsPictureInPictureMediaPlayback\b", "iOS-only WKWebViewConfiguration.allowsPictureInPictureMediaPlayback"),
        (r"\.navigationBarTitleDisplayMode\b", "iOS-only .navigationBarTitleDisplayMode"),
        (r"\.topBarLeading\b|\.topBarTrailing\b", "iOS-only toolbar placement"),
        (r"\.listStyle\(\s*\.insetGrouped\s*\)", "iOS-only .listStyle(.insetGrouped)"),
        (r"\.textInputAutocapitalization\b", "iOS-only .textInputAutocapitalization"),
        (r"\.keyboardType\b", "iOS-only .keyboardType"),
        (r"\.presentationDetents\b", "iOS-only .presentationDetents"),
        (r"\.tabViewStyle\(\s*\.page", "iOS-only .tabViewStyle(.page)"),
    ]

    swift_files = sorted(list(APP_DIR.rglob("*.swift")) + list(TESTS_DIR.rglob("*.swift")))
    check(len(swift_files) >= 35, f"Expected >= 35 Swift files, found {len(swift_files)}")

    for sf in swift_files:
        raw = sf.read_text(encoding="utf-8")
        cleaned = strip_swift_strings_and_comments(raw)
        rel = sf.relative_to(ROOT).as_posix()

        for pat, desc in forbidden_patterns:
            if re.search(pat, cleaned):
                errors.append(f"Forbidden iOS-only symbol ({desc}) in {rel}")

        # Brace balance check
        if cleaned.count("{") != cleaned.count("}"):
            errors.append(f"Unbalanced curly braces in {rel}: {{={cleaned.count('{')}, }}={cleaned.count('}')}")
        if cleaned.count("(") != cleaned.count(")"):
            errors.append(f"Unbalanced parentheses in {rel}: (={cleaned.count('(')}, )={cleaned.count(')')}")


def main() -> int:
    verify_plists()
    verify_assets()
    verify_pbxproj()
    verify_webapp_bundle()
    verify_content_blocker_rules()
    verify_js_syntax()
    verify_swift_files_and_macos_purity()

    if errors:
        print(f"[verify-project] FAILED with {len(errors)} error(s):")
        for e in errors:
            print(f"  - {e}")
        return 1

    swift_count = len(list(APP_DIR.rglob("*.swift"))) + len(list(TESTS_DIR.rglob("*.swift")))
    print(f"[verify-project] OK — {swift_count} Swift files, 4 JS engines, SinkWebApp SPA, Assets, Info.plist, Entitlements, and macOS pbxproj verified.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
