#!/usr/bin/env bash
set -euo pipefail
PROJECT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
PHONE_IP="${1:-}"
if [[ -z "$PHONE_IP" ]]; then
  read -r -p '请输入手机 Wi-Fi 详情中显示的 IP 地址：' PHONE_IP
fi
if command -v termux-wake-lock >/dev/null; then termux-wake-lock; fi
trap 'command -v termux-wake-unlock >/dev/null && termux-wake-unlock || true' EXIT
export MAHJONG_LAN_IP="$PHONE_IP"
export BROWSER="${PREFIX:-/data/data/com.termux/files/usr}/bin/termux-open-url"
proot-distro login debian --bind "$PROJECT_DIR:/opt/changchun-mahjong" -- bash -c '
  set -e
  cd /opt/changchun-mahjong
  export MAHJONG_LAN_IP="$1" BROWSER="$2"
  exec /root/.venvs/changchun-mahjong/bin/python -m backend.launch --open-browser
' -- "$PHONE_IP" "$BROWSER"
