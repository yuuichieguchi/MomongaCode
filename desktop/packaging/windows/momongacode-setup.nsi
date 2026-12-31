!define APP_NAME "MomongaCode"
!define APP_EXE "MomongaDesktop.exe"
!define CLI_EXE "momonga.exe"

Name "${APP_NAME} ${VERSION}"
OutFile "${OUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\MomongaCode"
RequestExecutionLevel user

Section "Install"
  SetOutPath "$INSTDIR"
  File "${SRC_DIR}\${APP_EXE}"
  File "${SRC_DIR}\${CLI_EXE}"
  CreateShortCut "$SMPROGRAMS\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}"
  CreateShortCut "$DESKTOP\${APP_NAME}.lnk" "$INSTDIR\${APP_EXE}"
SectionEnd
