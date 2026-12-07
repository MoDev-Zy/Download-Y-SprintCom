#!/data/data/com.termux/files/usr/bin/sh
# Phone-only offline mode. Run inside Termux on ONE Android phone (the one that also makes the hotspot):
#   sh termux-setup.sh          first time (needs internet once)  -> installs Node + openssl, downloads map libs, starts the intercom
#   sh start-lan.sh             next times (no internet needed)
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1 || ! command -v openssl >/dev/null 2>&1; then
  pkg update -y && pkg install -y nodejs openssl-tool || { echo "Install failed - check internet and try again."; exit 1; }
fi
[ -d public/vendor ] || node vendor.js
command -v termux-wake-lock >/dev/null 2>&1 && termux-wake-lock    # keeps the phone awake so the server keeps running
[ -f .env ] || cp .env.example .env 2>/dev/null
exec sh start-lan.sh
