@echo off
rem Builds SakugaEngine.exe. Needs the Visual Studio 2022 C++ build tools and a Windows 10/11 SDK.
setlocal
set VCVARS=
for %%e in (BuildTools Community Professional Enterprise) do (
  if exist "%ProgramFiles(x86)%\Microsoft Visual Studio\2022\%%e\VC\Auxiliary\Build\vcvars64.bat" set "VCVARS=%ProgramFiles(x86)%\Microsoft Visual Studio\2022\%%e\VC\Auxiliary\Build\vcvars64.bat"
  if exist "%ProgramFiles%\Microsoft Visual Studio\2022\%%e\VC\Auxiliary\Build\vcvars64.bat" set "VCVARS=%ProgramFiles%\Microsoft Visual Studio\2022\%%e\VC\Auxiliary\Build\vcvars64.bat"
)
if not defined VCVARS echo Visual Studio 2022 C++ build tools not found & exit /b 1
call "%VCVARS%" >nul || exit /b 1
if not exist "%~dp0..\build\engine" mkdir "%~dp0..\build\engine"
cl /nologo /std:c++17 /permissive- /Zc:twoPhase- /W4 /O2 /MT /EHsc /DUNICODE /D_UNICODE /DNOMINMAX /DWIN32_LEAN_AND_MEAN ^
  /Fo"%~dp0..\build\engine\engine.obj" /Fe"%~dp0..\build\engine\SakugaEngine.exe" "%~dp0engine.cpp" ^
  /link windowsapp.lib d3d12.lib dxgi.lib dxguid.lib /SUBSYSTEM:CONSOLE
