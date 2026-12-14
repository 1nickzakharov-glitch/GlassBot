#!/bin/bash
# Usage: PHONE_UDID=... WATCH_UDID=... ./apple/verify-watch.sh /path/to/GlassBot.app
set -euo pipefail
app="${1:?Provide path to GlassBot.app}"
watch="$app/Watch/Wrist.app"
face="$watch/PlugIns/GlassFace.appex"
# --deep on iOS does not necessarily validate the nested watch extension.
for bundle in "$face" "$watch" "$app"; do
  codesign --verify --strict --all-architectures "$bundle"
done
python3 - "$app" "$watch" "$face" <<'PY'
import os, pathlib, plistlib, subprocess, sys

version = None
for index, path in enumerate(map(pathlib.Path, sys.argv[1:])):
    info = plistlib.loads((path / 'Info.plist').read_bytes())
    build = info['CFBundleVersion']
    if version is None:
        version = build
    if build != version:
        sys.exit(f'{path.name}: expected build {version}, found {build}')
    device = 'PHONE_UDID' if index == 0 else 'WATCH_UDID'
    profile = plistlib.loads(subprocess.check_output(
        ['security', 'cms', '-D', '-i', str(path / 'embedded.mobileprovision')]))
    if os.environ.get(device) not in profile.get('ProvisionedDevices', []):
        sys.exit(f'{path.name}: missing or unauthorized {device}')
    print(f'{path.name}: build {build}, signature and device verified')
PY
