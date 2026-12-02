@echo off
title SmartPark IoT - Puente Arduino USB
cd /d "%~dp0"
powershell -NoLogo -NoExit -ExecutionPolicy Bypass -File "%~dp0arduino-bridge.ps1"
