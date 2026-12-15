# PodCut AI — Release Packager (v1.0.1 Free Edition)
# Builds D:\PodCut_AI_Extension\dist\PodCut_AI_v<version>_Free\ and PodCut_AI_v<version>_Free.zip

$ErrorActionPreference = "Stop"

$rootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$versionJson = Get-Content (Join-Path $rootDir "version.json") -Raw | ConvertFrom-Json
$ver = $versionJson.version

$distDir = Join-Path $rootDir "dist"
$releaseDir = Join-Path $distDir "PodCut_AI_v${ver}_Free"
$extStageDir = Join-Path $releaseDir "PodCut_AI"
$zipPath = Join-Path $distDir "PodCut_AI_v${ver}_Free.zip"

if (Test-Path $releaseDir) { Remove-Item -Recurse -Force $releaseDir }
if (Test-Path $zipPath) { Remove-Item -Force $zipPath }

New-Item -ItemType Directory -Force -Path $extStageDir | Out-Null

# 1. Copy runtime CEP extension files
$itemsToCopy = @(
    "CSXS",
    "css",
    "js",
    "jsx",
    "index.html",
    "version.json"
)

foreach ($item in $itemsToCopy) {
    $src = Join-Path $rootDir $item
    $dst = Join-Path $extStageDir $item
    Copy-Item -Path $src -Destination $dst -Recurse -Force
}

# 2. Generate portable Windows end-user installer (supports --silent)
$winInstaller = @'
@echo off
setlocal

echo ========================================================
echo   PodCut AI - Adobe Premiere Installer (Windows)
echo ========================================================
echo.

echo [1/3] Enabling CEP PlayerDebugMode for Adobe Premiere...
reg add "HKCU\Software\Adobe\CSXS.10" /v PlayerDebugMode /t REG_SZ /d 1 /f >nul 2>&1
reg add "HKCU\Software\Adobe\CSXS.11" /v PlayerDebugMode /t REG_SZ /d 1 /f >nul 2>&1
reg add "HKCU\Software\Adobe\CSXS.12" /v PlayerDebugMode /t REG_SZ /d 1 /f >nul 2>&1
echo [OK] Registry configured.

set "CEP_DIR=%APPDATA%\Adobe\CEP\extensions"
set "TARGET_DIR=%CEP_DIR%\PodCut_AI"
set "SOURCE_DIR=%~dp0PodCut_AI"

echo.
echo [2/3] Preparing "%CEP_DIR%"...
if not exist "%CEP_DIR%" mkdir "%CEP_DIR%"

if exist "%TARGET_DIR%" (
    echo Removing previous PodCut AI installation...
    rmdir /S /Q "%TARGET_DIR%" >nul 2>&1
    if exist "%TARGET_DIR%" rmdir "%TARGET_DIR%" >nul 2>&1
)

echo.
echo [3/3] Installing PodCut AI extension files...
xcopy "%SOURCE_DIR%" "%TARGET_DIR%" /E /I /H /Y >nul
if %errorlevel% neq 0 (
    echo [ERROR] Failed to copy extension files.
    if /I not "%~1"=="--silent" pause
    exit /b 1
)

echo.
echo ========================================================
echo   Installation Complete!
echo   1. Restart Adobe Premiere
echo   2. Open: Window ^> Extensions ^> PodCut AI
echo ========================================================
echo.
if /I not "%~1"=="--silent" pause
endlocal
exit /b 0
'@
[System.IO.File]::WriteAllText((Join-Path $releaseDir "Install_PodCut_AI.bat"), $winInstaller, (New-Object System.Text.UTF8Encoding($false)))

# 3. Generate README.txt
$readme = @"
PodCut AI v$ver (Free Edition) — Smart Multi-Cam Interview Cutter for Adobe Premiere
====================================================================================

Free Download: https://mpsjayathilaka.gumroad.com/l/podcut-ai
GitHub & OTA:  https://github.com/mpsjayathilaka/podcut-ai

INSTALLATION (WINDOWS)
----------------------
1. Extract this ZIP file completely.
2. Double-click "Install_PodCut_AI.bat".
3. Restart Adobe Premiere and open: Window > Extensions > PodCut AI.

QUICK START
-----------
1. Open your multi-cam interview sequence in Adobe Premiere.
2. Choose your workflow mode:
   - Nested Multi-Cam: Select the target Multi-Cam video track (V1, V2...) and map speakers + Wide Shot to V1-V8 (Angles 1-8).
   - Stacked Video Tracks: Map speakers + Wide Shot directly to V1-V8 on your timeline.
3. Click "+ Add Camera" to support 3 to 8 cameras dynamically.
4. Map each speaker's Audio track (A1-A8) — Wide Shot defaults to "None".
5. Click "Analyze & Auto-Cut Sequence".
6. All edits are non-destructive — press Ctrl+Z in Premiere to undo.
"@
[System.IO.File]::WriteAllText((Join-Path $releaseDir "README.txt"), $readme, (New-Object System.Text.UTF8Encoding($false)))

# 4. Compress release folder into PodCut_AI_v<ver>_Free.zip
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($releaseDir, $zipPath, [System.IO.Compression.CompressionLevel]::Optimal, $false)

Write-Host "PACKAGED_FREE_OK: $zipPath"
