#!/usr/bin/env bash
# Package native Linux MomongaDesktop AppImage (+ .sha256)
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT_DIR}"

OUT_DIR="dist/desktop"
APPDIR="${OUT_DIR}/MomongaCode.AppDir"
ARCH="${MOMONGA_APPIMAGE_ARCH:-x86_64}"
APPIMAGE_NAME="MomongaCode-linux-${ARCH}.AppImage"
APPIMAGE_PATH="${OUT_DIR}/${APPIMAGE_NAME}"

test -x "${OUT_DIR}/MomongaDesktop" || { echo "ERROR: ${OUT_DIR}/MomongaDesktop missing." >&2; exit 1; }
test -x "${OUT_DIR}/momonga" || { echo "ERROR: ${OUT_DIR}/momonga missing." >&2; exit 1; }

rm -rf "${APPDIR}" "${APPIMAGE_PATH}" "${APPIMAGE_PATH}.sha256"
mkdir -p "${APPDIR}/usr/bin" "${APPDIR}/usr/share/applications" "${APPDIR}/usr/share/icons/hicolor/512x512/apps"
cp "${OUT_DIR}/MomongaDesktop" "${APPDIR}/usr/bin/MomongaDesktop"
cp "${OUT_DIR}/momonga" "${APPDIR}/usr/bin/momonga"
chmod 755 "${APPDIR}/usr/bin/MomongaDesktop" "${APPDIR}/usr/bin/momonga"
if [ -f "${OUT_DIR}/icons/momonga.png" ]; then
  cp "${OUT_DIR}/icons/momonga.png" "${APPDIR}/momongacode.png"
  cp "${OUT_DIR}/icons/momonga.png" "${APPDIR}/.DirIcon"
  cp "${OUT_DIR}/icons/momonga.png" "${APPDIR}/usr/share/icons/hicolor/512x512/apps/momongacode.png"
fi
cp desktop/packaging/linux/momongacode.desktop "${APPDIR}/momongacode.desktop"
cp desktop/packaging/linux/momongacode.desktop "${APPDIR}/usr/share/applications/momongacode.desktop"
cat > "${APPDIR}/AppRun" <<'EOF'
#!/bin/sh
SELF_DIR="$(dirname "$(readlink -f "$0")")"
export PATH="${SELF_DIR}/usr/bin:${PATH}"
exec "${SELF_DIR}/usr/bin/MomongaDesktop" "$@"
EOF
chmod 755 "${APPDIR}/AppRun"
ARCH="${ARCH}" APPIMAGE_EXTRACT_AND_RUN=1 "${APPIMAGETOOL:-appimagetool}" -n "${APPDIR}" "${APPIMAGE_PATH}"
rm -rf "${APPDIR}"
(cd "${OUT_DIR}" && sha256sum "${APPIMAGE_NAME}" > "${APPIMAGE_NAME}.sha256")
echo "Packaged ${APPIMAGE_PATH}"
