; 便携版单文件启动器（自定义 NSIS 外壳）
;
; 背景：electron-builder 自带的 portable 目标每次双击都会把内置应用包解压到 %TEMP%\随机目录，
;       退出时再删除，导致 400MB 左右的产物每次启动都要重新解压，双击后长时间没有反馈。
;
; 本脚本的行为：
;   1. 缓存未命中（首次运行或版本变化）：立即启动 splash.exe 显示启动画面，
;      再把内置 app.7z 解压到 %LOCALAPPDATA%\TreeThinking\portable\app-<版本>，写入 .ready 标记；
;   2. 缓存命中：直接启动，不再解压；
;   3. 启动前设置 PORTABLE_EXECUTABLE_DIR / PORTABLE_EXECUTABLE_FILE，
;      保持主进程「数据目录放在 exe 同级 data 目录」的便携行为不变。
;
; 编译入口见 scripts/build-portable.ps1（会生成携带绝对路径的 defines 外壳脚本）。

Unicode true
!addplugindir /x86-unicode "${NSIS7Z_PLUGIN_DIR}"

!ifndef APP_VERSION
  !error "缺少 APP_VERSION 定义"
!endif
!ifndef APP_BUILD_TAG
  !error "缺少 APP_BUILD_TAG 定义"
!endif
!ifndef OUT_FILE
  !error "缺少 OUT_FILE 定义"
!endif
!ifndef APP_ARCHIVE
  !error "缺少 APP_ARCHIVE 定义"
!endif
!ifndef SPLASH_EXE
  !error "缺少 SPLASH_EXE 定义"
!endif

Name "Tree Thinking"
OutFile "${OUT_FILE}"
RequestExecutionLevel user
SilentInstall silent
AutoCloseWindow true
CRCCheck off
WindowIcon off

!define APP_EXE_NAME "Tree Thinking.exe"

Section
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"

  ; 缓存根目录：优先 %LOCALAPPDATA%，为空时回落到 %APPDATA%
  ; 目录名带上应用包哈希，同版本重新打包也能自动失效
  StrCpy $R5 "$LOCALAPPDATA"
  StrCmp $R5 "" 0 +2
  StrCpy $R5 "$APPDATA"
  StrCpy $R6 "$R5\TreeThinking\portable\app-${APP_VERSION}-${APP_BUILD_TAG}"

  ; 缓存可用时跳过解压
  IfFileExists "$R6\.ready" 0 extract

  launch:
    ; 与 electron-builder 便携版保持一致，供主进程解析数据目录
    System::Call 'kernel32::SetEnvironmentVariable(t, t)i ("PORTABLE_EXECUTABLE_DIR", "$EXEDIR")'
    System::Call 'kernel32::SetEnvironmentVariable(t, t)i ("PORTABLE_EXECUTABLE_FILE", "$EXEPATH")'
    ExecWait '"$R6\${APP_EXE_NAME}"' $R7
    SetErrorLevel $R7
    Goto done

  extract:
    ; 先释放内置的启动画面，避免双击后长时间没有任何反馈
    SetCompress off
    File /oname=$PLUGINSDIR\splash.exe "${SPLASH_EXE}"
    StrCpy $R8 "$PLUGINSDIR\splash.done"
    Delete "$R8"
    Exec '"$PLUGINSDIR\splash.exe" "$R8"'

    ; 清理其它版本的缓存目录（旧版本正在运行时删除会失败，忽略即可）
    FindFirst $R0 $R1 "$R5\TreeThinking\portable\app-*"
  cleanLoop:
    StrCmp $R1 "" cleanDone
    StrCmp "$R5\TreeThinking\portable\$R1" "$R6" cleanNext
    RMDir /r "$R5\TreeThinking\portable\$R1"
  cleanNext:
    FindNext $R0 $R1
    Goto cleanLoop
  cleanDone:
    FindClose $R0

    RMDir /r "$R6"
    CreateDirectory "$R6"

    ; 内置应用包已是压缩格式，禁止 NSIS 二次压缩
    File /oname=$PLUGINSDIR\app.7z "${APP_ARCHIVE}"
    SetOutPath "$R6"
    Nsis7z::Extract "$PLUGINSDIR\app.7z"

    IfFileExists "$R6\${APP_EXE_NAME}" extractOk 0
    ; 解压不完整：先关掉启动画面，再提示并清理残留目录
    FileOpen $R2 "$R8" w
    FileClose $R2
    MessageBox MB_ICONSTOP "Tree Thinking 启动失败：应用文件解压不完整。$\r$\n缓存目录：$R6"
    RMDir /r "$R6"
    Quit

  extractOk:
    ; 写入版本标记，标记缓存可用
    FileOpen $R2 "$R6\.ready" w
    FileWrite $R2 "${APP_VERSION}"
    FileClose $R2
    ; 通知启动画面退出，留出淡出时间后启动主程序
    FileOpen $R2 "$R8" w
    FileClose $R2
    Sleep 250
    Goto launch

  done:
SectionEnd
