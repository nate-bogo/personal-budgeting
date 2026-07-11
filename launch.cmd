@echo off
cd /d "%~dp0"
start "" "http://127.0.0.1:3000"
npx nodemon --watch api --watch core --ext mjs api/server.mjs
