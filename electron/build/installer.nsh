; RJ Musmul NSIS lifecycle hooks (electron-builder build.nsis.include).
; Terminates app and sidecar processes before install, upgrade, or uninstall
; so locked binaries never block file extraction or removal.

!macro _RJ_KILL_PROCESSES
  DetailPrint "Closing running RJ Musmul and sidecar processes..."
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /T /IM "RJ Musmul.exe"'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /T /IM "wireproxy.exe"'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /T /IM "xray.exe"'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /T /IM "cloudflared.exe"'
  Pop $0
  Sleep 400
!macroend

!macro customInit
  !insertmacro _RJ_KILL_PROCESSES
!macroend

!macro customUnInit
  !insertmacro _RJ_KILL_PROCESSES
!macroend

!macro customCheckAppRunning
  !insertmacro _RJ_KILL_PROCESSES
!macroend
