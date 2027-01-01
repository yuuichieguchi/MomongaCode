#!/usr/bin/env bash
# Package native macOS arm64 MomongaCode.app into dist/desktop/MomongaCode-macos-arm64.dmg (+ .sha256)
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

VER="$(node -p "require('./packages/cli/package.json').version")"
TAG="v${VER}"
OUT_DIR="dist/desktop"
APP_BUNDLE="${OUT_DIR}/MomongaCode.app"
STAGE_DIR="${OUT_DIR}/dmg-stage"
DMG_NAME="MomongaCode-macos-arm64.dmg"
DMG_PATH="${OUT_DIR}/${DMG_NAME}"

test -d "${APP_BUNDLE}" || node scripts/desktop.ts --out-dir "${OUT_DIR}"
test -x "${APP_BUNDLE}/Contents/MacOS/momonga" || { echo "ERROR: ${APP_BUNDLE}/Contents/MacOS/momonga missing. Build SEA binary first or pass --momonga-bin." >&2; exit 1; }
rm -rf "${STAGE_DIR}" "${DMG_PATH}" "${DMG_PATH}.sha256"
mkdir -p "${STAGE_DIR}"
cp -R "${APP_BUNDLE}" "${STAGE_DIR}/MomongaCode.app"
ln -s /Applications "${STAGE_DIR}/Applications"
hdiutil create -volname "MomongaCode ${TAG}" -srcfolder "${STAGE_DIR}" -ov -format UDZO "${DMG_PATH}" >/dev/null
rm -rf "${STAGE_DIR}"
(cd "${OUT_DIR}" && shasum -a 256 "${DMG_NAME}" > "${DMG_NAME}.sha256")
echo "Packaged ${DMG_PATH}"
