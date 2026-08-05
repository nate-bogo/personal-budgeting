@echo off
:: Nightly bridge job — run via Windows Task Scheduler.
:: Task Scheduler entry: Action = "Start a program"
::   Program/script: cmd.exe
::   Arguments: /c "C:\Users\Nate Bogo\Desktop\Claude\Finance Analysis Project\bridge\run-nightly.cmd"
::   Start in: C:\Users\Nate Bogo\Desktop\Claude\Finance Analysis Project
:: (If the Task Scheduler entry above still points at the pre-move path, update its
:: Arguments/Start-in fields too — %~dp0 below fixes this script but Task Scheduler's own
:: "Start a program" fields are separate and were pointed at the old path.)

setlocal
cd /d "%~dp0.."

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

:: Backup the database before ingest. Uses SQLite's own online backup API (via better-sqlite3's
:: db.backup(), see bridge/backup.mjs) instead of a plain file copy — in WAL mode a file copy of
:: just the .sqlite file can miss commits still sitting in the -wal sidecar, with no error raised.
:: Also prunes backups beyond the retention window (data/backups/ was previously unbounded).
echo [%date% %time%] Backing up database… >> "%LOGFILE%"
node bridge/backup.mjs >> "%LOGFILE%" 2>&1
if ERRORLEVEL 1 (
  echo [%date% %time%] ERROR: backup failed >> "%LOGFILE%"
  exit /b 1
)

:: Ingest
echo [%date% %time%] Ingesting… >> "%LOGFILE%"
node ingest/ingest.mjs --bundle data/bundle.json >> "%LOGFILE%" 2>&1
if ERRORLEVEL 1 (
  echo [%date% %time%] ERROR: ingest failed >> "%LOGFILE%"
  exit /b 1
)

echo [%date% %time%] === Nightly run complete === >> "%LOGFILE%"
