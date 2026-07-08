@echo off
:: Nightly bridge job — run via Windows Task Scheduler.
:: Task Scheduler entry: Action = "Start a program"
::   Program/script: cmd.exe
::   Arguments: /c "C:\Users\Nate Bogo\Desktop\Finance Analysis Project\bridge\run-nightly.cmd"
::   Start in: C:\Users\Nate Bogo\Desktop\Finance Analysis Project

setlocal
cd /d "C:\Users\Nate Bogo\Desktop\Finance Analysis Project"

:: Log file with date stamp
if not exist logs mkdir logs
set LOGFILE=logs\nightly-%date:~10,4%%date:~4,2%%date:~7,2%.log

echo [%date% %time%] === Nightly run starting === >> "%LOGFILE%"

:: Pull from OpenBudget
echo [%date% %time%] Pulling from OpenBudget… >> "%LOGFILE%"
node bridge/pull.mjs --mode incremental >> "%LOGFILE%" 2>&1
if ERRORLEVEL 1 (
  echo [%date% %time%] ERROR: pull failed >> "%LOGFILE%"
  exit /b 1
)

:: Build ImportBundle
echo [%date% %time%] Building bundle… >> "%LOGFILE%"
node bridge/build-bundle.mjs --mode incremental >> "%LOGFILE%" 2>&1
if ERRORLEVEL 1 (
  echo [%date% %time%] ERROR: build-bundle failed >> "%LOGFILE%"
  exit /b 1
)

:: Backup the database before ingest
if not exist data\backups mkdir data\backups
set BACKUP=data\backups\finplan-%date:~10,4%%date:~4,2%%date:~7,2%.sqlite
copy /y data\finplan.sqlite "%BACKUP%" >nul
echo [%date% %time%] Backup: %BACKUP% >> "%LOGFILE%"

:: Ingest
echo [%date% %time%] Ingesting… >> "%LOGFILE%"
node ingest/ingest.mjs --bundle data/bundle.json >> "%LOGFILE%" 2>&1
if ERRORLEVEL 1 (
  echo [%date% %time%] ERROR: ingest failed >> "%LOGFILE%"
  exit /b 1
)

echo [%date% %time%] === Nightly run complete === >> "%LOGFILE%"
