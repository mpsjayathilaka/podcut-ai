@echo off
setlocal enabledelayedexpansion

echo ========================================================
echo   PodCut AI - Adobe Premiere CEP Developer Installer
echo ========================================================
echo.

REM 1. Enable PlayerDebugMode=1 for CSXS.10, CSXS.11, and CSXS.12
echo [1/3] Enabling CEP PlayerDebugMode in Windows Registry...
reg add "HKCU\Software\Adobe\CSXS.10" /v PlayerDebugMode /t REG_SZ /d 1 /f >nul 2>&1
reg add "HKCU\Software\Adobe\CSXS.11" /v PlayerDebugMode /t REG_SZ /d 1 /f >nul 2>&1
reg add "HKCU\Software\Adobe\CSXS.12" /v PlayerDebugMode /t REG_SZ /d 1 /f >nul 2>&1

if %errorlevel% neq 0 (
    echo [WARN] Registry update returned a non-zero exit code. Check user permissions.
) else (
    echo [OK] PlayerDebugMode set to 1 for CSXS.10, CSXS.11, and CSXS.12.
)

REM 2. Ensure Adobe CEP extensions directory exists
set "CEP_DIR=%APPDATA%\Adobe\CEP\extensions"
set "TARGET_LINK=%CEP_DIR%\PodCut_AI"
set "SOURCE_DIR=D:\PodCut_AI_Extension"

echo.
echo [2/3] Checking CEP extensions folder: "%CEP_DIR%"
if not exist "%CEP_DIR%" (
    mkdir "%CEP_DIR%"
    echo [OK] Created "%CEP_DIR%".
)

REM 3. Create or refresh directory junction
echo.
echo [3/3] Linking "%TARGET_LINK%" -^> "%SOURCE_DIR%"...
if exist "%TARGET_LINK%" (
    rmdir "%TARGET_LINK%" >nul 2>&1
    if exist "%TARGET_LINK%" (
        echo [WARN] Existing folder "%TARGET_LINK%" could not be removed as a junction. Please remove it manually if it is a regular folder.
        exit /b 1
    )
)

mklink /J "%TARGET_LINK%" "%SOURCE_DIR%"
if %errorlevel% neq 0 (
    echo [ERROR] Failed to create directory junction.
    exit /b 1
)

echo.
echo ========================================================
echo   Installation Complete!
echo   Restart Adobe Premiere and open:
echo   Window ^> Extensions ^> PodCut AI
echo ========================================================
endlocal
exit /b 0
