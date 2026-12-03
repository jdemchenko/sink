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

# 6. Validate ContentBlockerManager WKContentRuleList JSON & strict WebKit DFA regex subset
cb_path = os.path.join(ROOT, "SinkBrowser", "Browser", "ContentBlockerManager.swift")
with open(cb_path, "r", encoding="utf-8") as f:
    cb_raw = f.read()

def validate_webkit_url_filter(label, uf):
    if not uf or not all(ord(c) < 128 for c in uf):
        errors.append(f"{label}: url-filter must be non-empty ASCII: {uf!r}")
    # WebKit URLFilterParser forbids disjunctions (`|`), non-capturing/lookaround groups,
    # shorthand classes (\d, \w, \s), and counted quantifiers ({m,n}).
    for bad_tok in ("|", "(?:", "(?=", "(?!", "\\d", "\\w", "\\s", "{", "}"):
        if bad_tok in uf:
            errors.append(f"{label}: url-filter uses unsupported WebKit regex token {bad_tok!r}: {uf!r}")
    try:
        re.compile(uf)
    except re.error as rex:
        errors.append(f"{label}: invalid regex in url-filter {uf!r}: {rex}")

m_cb = re.search(r'adBlockRulesJSON\s*=\s*#"""\n(.*?)\n\s*"""#', cb_raw, re.DOTALL)
if m_cb:
    raw_lines = m_cb.group(1).splitlines()
    non_empty = [ln for ln in raw_lines if ln.strip()]
    indent = min(len(ln) - len(ln.lstrip(" ")) for ln in non_empty) if non_empty else 0
    json_str = "\n".join(ln[indent:] if len(ln) >= indent else ln for ln in raw_lines)
    try:
        rules = json.loads(json_str)
        if not isinstance(rules, list) or len(rules) < 10:
            errors.append(f"ContentBlockerManager rules must be a rich list (>=10), got {len(rules) if isinstance(rules, list) else type(rules)}")
        valid_actions = {"block", "block-cookies", "css-display-none", "ignore-previous-rules", "make-https"}
        valid_res_types = {"document", "image", "style-sheet", "script", "font", "raw", "svg-document", "media", "popup"}
        valid_load_types = {"first-party", "third-party"}
        for idx, rule in enumerate(rules):
            trig = rule.get("trigger", {})
            act = rule.get("action", {})
            validate_webkit_url_filter(f"Rule {idx}", trig.get("url-filter", ""))
            if "if-domain" in trig and "unless-domain" in trig:
                errors.append(f"Rule {idx}: cannot combine if-domain and unless-domain")
            for dom_key in ("if-domain", "unless-domain"):
                for dom in trig.get(dom_key, []):
                    if not dom or dom != dom.lower() or not all(ord(c) < 128 for c in dom):
                        errors.append(f"Rule {idx}: {dom_key} entry must be lowercase ASCII: {dom!r}")
            for rt in trig.get("resource-type", []):
                if rt not in valid_res_types:
                    errors.append(f"Rule {idx}: invalid resource-type {rt}")
            for lt in trig.get("load-type", []):
                if lt not in valid_load_types:
                    errors.append(f"Rule {idx}: invalid load-type {lt}")
            if act.get("type") not in valid_actions:
                errors.append(f"Rule {idx}: invalid action.type {act.get('type')}")
            if act.get("type") == "css-display-none" and not act.get("selector"):
                errors.append(f"Rule {idx}: css-display-none missing selector")
    except Exception as exc:
        errors.append(f"ContentBlockerManager.adBlockRulesJSON invalid JSON: {exc}")
else:
    # Programmatic rule builder path: validate every url-filter literal and domain list
    if "adBlockRulesJSON: String" not in cb_raw:
        errors.append("ContentBlockerManager.swift missing adBlockRulesJSON definition")
    url_filter_literals = re.findall(r'"(\^https\?://[^"]+)"', cb_raw)
    if len(url_filter_literals) < 8:
        errors.append(f"ContentBlockerManager.swift expected programmatic url-filter templates (>=8), got {len(url_filter_literals)}")
    for idx, raw_uf in enumerate(url_filter_literals):
        # Substitute Swift interpolations like \(escapeHost(domain)) with concrete safe sample tokens
        sample_uf = (
            raw_uf
            .replace(r"\(escapeHost(domain))", r"example\.com")
            .replace(r"\(escapeHost(ytAdHost))", r"ads\.example\.com")
            .replace(r"\(path)", "/api/stats/ads")
            .replace(r"\(param)", "oad=")
            .replace(r"\\", "\\")
        )
        validate_webkit_url_filter(f"Programmatic url-filter #{idx}", sample_uf)
    for list_name in (
        "thirdPartyAdDomains",
        "yandexThirdPartyAdDomains",
        "popAndRedirectAdDomains",
        "thirdPartyTrackerDomains",
        "streamingIfDomains",
        "yandexUnlessDomains",
        "loopbackUnlessDomains",
    ):
        m_list = re.search(rf"{list_name}\b[^=]*=\s*\[(.*?)\]", cb_raw, re.DOTALL)
        if not m_list:
            errors.append(f"ContentBlockerManager.swift missing domain list {list_name}")
            continue
        entries = re.findall(r'"([^"]+)"', m_list.group(1))
        if not entries:
            errors.append(f"ContentBlockerManager.swift empty domain list {list_name}")
        for dom in entries:
            if not dom or dom != dom.lower() or not all(ord(c) < 128 for c in dom) or "|" in dom:
                errors.append(f"ContentBlockerManager.swift invalid domain in {list_name}: {dom!r}")
            if not dom.startswith("*"):
                escaped = dom.replace(".", r"\.")
                validate_webkit_url_filter(f"{list_name}:{dom}", rf"^https?://([^:/]+\.)?{escaped}[:/?#]")

if errors:
    print("VERIFICATION FAILED:")
    for e in errors:
        print(f"  - {e}")
    sys.exit(1)

print(
    f"OK: Verified {swift_count} Swift files, {len(referenced_paths)} pbxproj file refs, "
    f"Info.plist (UIBackgroundModes: {bg_modes}), PrivacyInfo.xcprivacy, and Assets.xcassets."
)
