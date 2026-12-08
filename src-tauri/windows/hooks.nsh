; Aphendo was renamed to Mozzi. NSIS keys the uninstall entry, install folder and shortcuts by
; product name, so without this an update would install Mozzi beside a still-installed Aphendo.
; The old uninstaller runs silently, which keeps app data (its delete-data box stays unchecked).
!define OLD_UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Aphendo"
Var OldAphendoRemoved

!macro NSIS_HOOK_PREINSTALL
  StrCpy $OldAphendoRemoved 0
  ReadRegStr $R8 SHCTX "${OLD_UNINSTKEY}" "UninstallString"
  ReadRegStr $R9 SHCTX "${OLD_UNINSTKEY}" "InstallLocation"
  ${If} $R8 != ""
    StrCpy $R7 $R9 1
    ${If} $R7 == '"'
      StrCpy $R9 $R9 -1 1
    ${EndIf}
    ; _?= runs the uninstaller in place and waits for it, so it cannot delete itself.
    ExecWait '$R8 /S _?=$R9'
    Delete "$R9\uninstall.exe"
    RMDir "$R9"
    DeleteRegKey SHCTX "${OLD_UNINSTKEY}"
    StrCpy $OldAphendoRemoved 1
  ${EndIf}
!macroend

; Update mode skips shortcuts, and the old uninstaller just removed Aphendo's, so add Mozzi's.
!macro NSIS_HOOK_POSTINSTALL
  ${If} $OldAphendoRemoved = 1
    CreateShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    CreateShortcut "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$DESKTOP\${PRODUCTNAME}.lnk"
  ${EndIf}
!macroend
