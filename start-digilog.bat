@echo off
:: ============================================================================
:: start-digilog.bat - DEV-MODE launcher for DigiLog on Windows
:: ============================================================================
::
:: This is the LOCAL DEVELOPMENT launcher: it runs the API in `tsx watch`
:: mode (auto-reload on source changes) and the frontend in `vite dev` mode
:: against `apps/web/src` (HMR enabled).
::
:: For a managed-service production-style deploy on Windows, see:
::   - DEPLOY-WINDOWS.md  - install-on-target.ps1 + the NSSM stopgap in section 7
::   - scripts/install-services-phase5.ps1  - registers DigiLogAPI-Phase5 +
::                                            DigiLogWeb-Phase5 NSSM services
::
:: Resolves paths relative to this .bat file, so it works whether the repo
:: is checked out at C:\Users\hello\... or anywhere else.
:: ============================================================================
setlocal enabledelayedexpansion
if not "%~1"=="wrapped" (
    cmd /k ""%~f0" wrapped"
    exit /b
)

:: Repo root = directory containing this .bat (with trailing backslash stripped)
set REPO_ROOT=%~dp0
if "%REPO_ROOT:~-1%"=="\" set REPO_ROOT=%REPO_ROOT:~0,-1%
:: Ports come from digilog-addresses.ini (the ONE address/port file; apply it
:: with apply-addresses.bat). Defaults 3000 / 5175 if the file is missing.
set DL_API_PORT=3000
set DL_WEB_PORT=5175
for /f "tokens=1,2" %%a in ('powershell -NoProfile -ExecutionPolicy Bypass -File "%REPO_ROOT%\scripts\print-ports.ps1"') do (
    set DL_API_PORT=%%a
    set DL_WEB_PORT=%%b
)

title DigiLog - Starting All Services
color 0A
echo.
echo  ============================================
echo   DigiLog - Starting Dev Services
echo   Repo: %REPO_ROOT%
echo  ============================================
echo.

:: --- 0. Rebuild @digilog/shared (permissions, sidebar items, reauth actions) ---
:: These live as compiled TypeScript constants in packages\shared\dist and are
:: bundled into BOTH the API (read by tsx) and the Web build (bundled by Vite).
:: Editing the source .ts does NOTHING until dist is recompiled, which is why a
:: newly-added permission or sidebar item "doesn't show up". Rebuild on every
:: launch so that can't happen. Non-fatal: if it fails to compile, the apps run
:: on the LAST good build and we print the error to fix.
echo [0/3] Rebuilding @digilog/shared (permissions, sidebar items, reauth)...
pushd "%REPO_ROOT%\packages\shared"
call npm run build
if errorlevel 1 (
    echo       [WARN] @digilog/shared failed to compile - apps will run on the
    echo              LAST good build. Fix the TS error above, then re-run.
) else (
    echo       @digilog/shared rebuilt OK
)
popd

:: DigiLog needs only PostgreSQL. Redis/Memurai (dropped 2026-05-01) and the
:: MQTT broker - Mosquitto / EMQX (dropped 2026-06-17) - are not used, so this
:: launcher does not check, start or stop them. Other projects on this PC may
:: use them, so DigiLog leaves them alone.

:: --- 1. PostgreSQL (required) ---
echo [1/3] Checking PostgreSQL...
"C:\Program Files\PostgreSQL\18\bin\pg_isready.exe" -h localhost -p 5432 >NUL 2>&1
if %ERRORLEVEL%==0 (
    echo       PostgreSQL running on port 5432
) else (
    echo       [WARN] PostgreSQL is NOT running on 5432.
    echo              Start it via services.msc - service: postgresql-x64-18
    echo              The API will refuse to boot without it.
)

:: --- 2. Backend API in dev mode (tsx watch) ---
echo [2/3] Starting Backend API (Fastify, dev/tsx watch)...
start "DigiLog API" cmd /k "cd /d ""%REPO_ROOT%\apps\api"" && title DigiLog API - Port %DL_API_PORT% HTTPS && set API_HTTPS=true&&npx tsx watch src/app.ts"
timeout /t 8 /nobreak >NUL
echo       API starting on https://localhost:%DL_API_PORT%

:: --- 3. Frontend in dev mode (vite --host) ---
echo [3/3] Starting Frontend (Vite dev server)...
:: Kill any existing process on the web port so we don't double-bind
for /f "tokens=5" %%a in ('netstat -aon ^| findstr ":%DL_WEB_PORT%" ^| findstr "LISTENING"') do (
    echo       Killing existing Vite process PID %%a ...
    taskkill /F /PID %%a >NUL 2>&1
)
timeout /t 2 /nobreak >NUL
start "DigiLog Web" cmd /k "cd /d ""%REPO_ROOT%\apps\web"" && title DigiLog Web - Port %DL_WEB_PORT% && npx vite --host"
timeout /t 5 /nobreak >NUL
echo       Frontend starting on https://localhost:%DL_WEB_PORT%

:: --- Wait for API health ---
echo.
echo  Waiting for API to respond on /api/health...
set API_READY=0
for /L %%i in (1,1,40) do (
    if !API_READY! == 0 (
        curl -sk -f https://localhost:%DL_API_PORT%/api/health >NUL 2>&1
        if !ERRORLEVEL! == 0 (
            set API_READY=1
            echo       API is ready!
        ) else (
            timeout /t 3 /nobreak >NUL
        )
    )
)
if !API_READY! == 0 (
    echo       [WARN] API did not respond within 120s. Check the API window for errors.
)

:: --- Wait for Vite dev server ---
echo  Waiting for Frontend to respond on /...
set VITE_READY=0
for /L %%i in (1,1,30) do (
    if !VITE_READY! == 0 (
        curl -sk -f https://localhost:%DL_WEB_PORT%/ >NUL 2>&1
        if !ERRORLEVEL! == 0 (
            set VITE_READY=1
            echo       Frontend is ready!
        ) else (
            timeout /t 2 /nobreak >NUL
        )
    )
)

:: Extra settle time for tsx watch to finish compilation
timeout /t 3 /nobreak >NUL

:: --- Done ---
echo.
echo  ============================================
echo   All dev services started!
echo  ============================================
echo.
echo   Frontend:  https://localhost:%DL_WEB_PORT%
echo   API:       https://localhost:%DL_API_PORT%
echo   Swagger:   https://localhost:%DL_API_PORT%/docs
echo   Login:     superadmin / Admin@123
echo.
echo  ============================================
echo.

start https://localhost:%DL_WEB_PORT%

echo Press any key to exit this window (services keep running)...
pause >NUL
