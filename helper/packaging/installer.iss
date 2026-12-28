; Inno Setup 6 script. Build with packaging\build.ps1, which passes /DAppVersion.
#define AppName "Sakuga Upscaler"
#define AppExe "SakugaUpscaler.exe"
#define HostName "com.bettersearch.upscaler"

[Setup]
AppId={{3F0C6E52-7B1D-4E0A-8C55-9A1D5B7E2C90}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
DefaultDirName={autopf}\{#AppName}
DisableProgramGroupPage=yes
DisableDirPage=auto
; Installs for the current user, with no admin prompt.
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir=..\..\release
OutputBaseFilename=Sakuga-Upscaler-Setup
SetupIconFile=icon.ico
UninstallDisplayIcon={app}\{#AppExe}
UninstallDisplayName={#AppName}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
CloseApplications=force
RestartApplications=no

[Messages]
FinishedLabelNoIcons=Setup is done. Go back to Sakugabooru, open Downloads and press "Check again". Clips you download will now be upscaled.
FinishedLabel=Setup is done. Go back to Sakugabooru, open Downloads and press "Check again". Clips you download will now be upscaled.

[Files]
Source: "..\build\dist\SakugaUpscaler\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\build\{#HostName}.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\build\{#HostName}.firefox.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "THIRD_PARTY_NOTICES.txt"; DestDir: "{app}"; Flags: ignoreversion
Source: "licenses\*"; DestDir: "{app}\licenses"; Flags: ignoreversion

; Tells each browser where the app is. Opera and Vivaldi read Chrome's entry.
[Registry]
Root: HKA; Subkey: "Software\Google\Chrome\NativeMessagingHosts\{#HostName}"; ValueType: string; ValueData: "{app}\{#HostName}.json"; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\Microsoft\Edge\NativeMessagingHosts\{#HostName}"; ValueType: string; ValueData: "{app}\{#HostName}.json"; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\{#HostName}"; ValueType: string; ValueData: "{app}\{#HostName}.json"; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\Chromium\NativeMessagingHosts\{#HostName}"; ValueType: string; ValueData: "{app}\{#HostName}.json"; Flags: uninsdeletekey
Root: HKA; Subkey: "Software\Mozilla\NativeMessagingHosts\{#HostName}"; ValueType: string; ValueData: "{app}\{#HostName}.firefox.json"; Flags: uninsdeletekey

[UninstallRun]
Filename: "{sys}\taskkill.exe"; Parameters: "/F /T /IM {#AppExe}"; Flags: runhidden; RunOnceId: "StopApp"

; Only the app's own job list and half-finished work. Downloaded and upscaled videos stay.
[UninstallDelete]
Type: filesandordirs; Name: "{localappdata}\SakugaUpscaler"
