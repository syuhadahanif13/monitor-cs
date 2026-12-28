#!/usr/bin/env bash
# Stages /opt/rajaemas-edge for the .deb: the edge service (apps/agent), its modules, and a Node.js
# runtime for the target CPU, so the package does not depend on the distro's (often too old) nodejs.
#
#   bash scripts/prepare-edge.sh            # for this machine's CPU (CI: an arm64 or x64 runner)
#   NODE_ARCH=arm64 bash scripts/prepare-edge.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"          # apps/edge-linux-app
AGENT="$(cd "$HERE/../agent" && pwd)"
OUT="$HERE/build/edge"
NODE_MAJOR="${NODE_MAJOR:-22}"
case "${NODE_ARCH:-$(uname -m)}" in
  aarch64|arm64) ARCH=arm64 ;;
  x86_64|amd64|x64) ARCH=x64 ;;
  *) echo "CPU tidak didukung: $(uname -m)"; exit 1 ;;
esac

rm -rf "$OUT"
mkdir -p "$OUT/bin"
cp -r "$AGENT/src" "$OUT/src"
rm -f "$OUT"/src/*.test.js
cp "$AGENT/package.json" "$OUT/package.json"
cp "$AGENT/linux/icon.png" "$OUT/icon.png"

echo "==> modul edge"
# ffmpeg-static (optional) skipped: the system ffmpeg is used. --ignore-scripts: the SQLCipher module
# ships prebuilt binaries for linux-arm64 / linux-x64, nothing to compile.
(cd "$OUT" && npm install --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund --loglevel=error)
PRE="$OUT/node_modules/better-sqlite3-multiple-ciphers/prebuilds"
[ -f "$PRE/linux-$ARCH.node" ] || { echo "modul SQLCipher linux-$ARCH tidak ada di $PRE"; exit 1; }
find "$PRE" -name '*.node' ! -name "linux-$ARCH.node" -delete   # only this CPU's binary in the package

echo "==> scrcpy-server (layar alat XRF)"
# Java (dex) server of scrcpy, the same for every CPU: the edge pushes it to the TrueX analyzer over
# ADB to show the analyzer's screen live (src/xrfscreen.js). Version pinned with its SHA-256; when
# changing it, change SCRCPY_VERSION in src/xrfscreen.js too.
SCRCPY_VER="5.2"
SCRCPY_SHA="24c077cb675b72adfa759e9d46a561585201a999fba172e196de85c71aae7e56"
mkdir -p "$OUT/vendor"
curl -fsSL "https://github.com/Genymobile/scrcpy/releases/download/v${SCRCPY_VER}/scrcpy-server-v${SCRCPY_VER}" -o "$OUT/vendor/scrcpy-server"
SHA_CHECK="sha256sum"; command -v sha256sum >/dev/null || SHA_CHECK="shasum -a 256"
echo "$SCRCPY_SHA  $OUT/vendor/scrcpy-server" | $SHA_CHECK -c -
printf 'scrcpy-server %s — https://github.com/Genymobile/scrcpy — Apache License 2.0\n' "$SCRCPY_VER" > "$OUT/vendor/SCRCPY-LICENSE"

echo "==> Node.js $NODE_MAJOR ($ARCH)"
BASE="https://nodejs.org/dist/latest-v${NODE_MAJOR}.x"
TMP="$(mktemp -d)"
curl -fsSL "$BASE/SHASUMS256.txt" -o "$TMP/SHASUMS256.txt"
FILE="$(grep -o "node-v[0-9.]*-linux-${ARCH}\.tar\.xz" "$TMP/SHASUMS256.txt" | head -1)"
curl -fsSL "$BASE/$FILE" -o "$TMP/$FILE"
SHA="sha256sum"; command -v sha256sum >/dev/null || SHA="shasum -a 256"
(cd "$TMP" && grep " $FILE\$" SHASUMS256.txt | $SHA -c -)
tar -xJf "$TMP/$FILE" -C "$TMP"
cp "$TMP/${FILE%.tar.xz}/bin/node" "$OUT/bin/node"
cp "$TMP/${FILE%.tar.xz}/LICENSE" "$OUT/bin/NODE-LICENSE"
chmod 0755 "$OUT/bin/node"
rm -rf "$TMP"
echo "==> siap: $OUT ($(du -sh "$OUT" | cut -f1))"
