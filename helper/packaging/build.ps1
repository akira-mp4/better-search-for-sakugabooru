# Builds release\Sakuga-Upscaler-Setup.exe and release\Better-Search-for-Sakugabooru.zip
# Needs: Python 3.10+, PyInstaller, Inno Setup 6, Visual Studio 2022 C++ build tools, and the Anime Upscaler project (for its engine and ffmpeg).
param(
    [string]$Upscaler = "$env:USERPROFILE\Downloads\animeupscaler",
    [string]$FfmpegDir = "$Upscaler\build\dist\AnimeUpscaler\_internal\ffmpeg",
    [string]$Python = "python"
)
# Not "Stop": Windows PowerShell 5.1 turns PyInstaller's normal logging into errors. Steps check $LASTEXITCODE.
$ErrorActionPreference = "Continue"
$helper = Split-Path $PSScriptRoot -Parent
$project = Split-Path $helper -Parent
$release = Join-Path $project "release"

$env:SAKUGA_ENGINE_DIR = "$Upscaler\engines\realesrgan-ncnn-vulkan"
$env:SAKUGA_FFMPEG_DIR = $FfmpegDir
foreach ($f in "$env:SAKUGA_ENGINE_DIR\realesrgan-ncnn-vulkan.exe", "$FfmpegDir\ffmpeg.exe", "$FfmpegDir\ffprobe.exe") {
    if (-not (Test-Path $f)) { throw "Missing: $f" }
}

# Use the Anime Upscaler's copy of PyInstaller when this Python has none.
& $Python -c "import importlib.util, sys; sys.exit(importlib.util.find_spec('PyInstaller') is None)"
if ($LASTEXITCODE -ne 0) { $env:PYTHONPATH = "$Upscaler\.venv\Lib\site-packages" }

cmd /c "$helper\engine\build.bat"
if ($LASTEXITCODE -ne 0) { throw "Could not build the fast engine" }
& $Python -B "$helper\engine\check.py"
if ($LASTEXITCODE -ne 0) { throw "The fast engine draws the wrong picture" }

Push-Location $helper
try {
    $version = (& $Python -B -c "import sakuga_helper; print(sakuga_helper.__version__)").Trim()
    & $Python -B "$PSScriptRoot\host_manifest.py" "$project\manifest.json" "$helper\build\com.bettersearch.upscaler.json"
    if ($LASTEXITCODE -ne 0) { throw "Could not write the browser manifest" }
    & $Python -m PyInstaller --noconfirm --distpath "$helper\build\dist" --workpath "$helper\build\work" "$PSScriptRoot\helper.spec"
    if ($LASTEXITCODE -ne 0) { throw "PyInstaller failed with exit code $LASTEXITCODE" }
    & $Python -B "$PSScriptRoot\smoke.py" "$helper\build\dist\SakugaUpscaler"
    if ($LASTEXITCODE -ne 0) { throw "The packaged app did not pass its test" }
} finally { Pop-Location }

$iscc = @("$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe",
          "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
          "$env:ProgramFiles\Inno Setup 6\ISCC.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $iscc) { throw "Inno Setup 6 (ISCC.exe) not found" }
& $iscc /Q "/DAppVersion=$version" "$PSScriptRoot\installer.iss"
if ($LASTEXITCODE -ne 0) { throw "Inno Setup failed with exit code $LASTEXITCODE" }

& $Python -B "$PSScriptRoot\zip_extension.py" $project "$release\Better-Search-for-Sakugabooru.zip"
if ($LASTEXITCODE -ne 0) { throw "Could not zip the extension" }
Copy-Item "$PSScriptRoot\How to install.txt" $release
Get-ChildItem $release | Select-Object Name, Length
