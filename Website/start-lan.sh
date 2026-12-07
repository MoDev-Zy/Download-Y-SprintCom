#!/bin/sh
# Offline / LAN mode for Linux, macOS, Raspberry Pi and Android (Termux).
# 1) Turn on the phone hotspot (or join the same Wi-Fi). No mobile data needed.
# 2) Run:  sh start-lan.sh
cd "$(dirname "$0")"
[ -f .env ] && set -a && . ./.env && set +a
export LAN_MODE=1
exec node server.js
