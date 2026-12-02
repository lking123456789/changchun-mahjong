#!/usr/bin/env bash
set -euo pipefail
PROJECT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
PHONE_IP="${1:-}"
CONFIG_DIR="$HOME/.config/changchun-mahjong"
if [[ -z "$PHONE_IP" && -f "$CONFIG_DIR/lan-ip" ]]; then
  PHONE_IP="$(cat "$CONFIG_DIR/lan-ip")"
fi
if ! proot-distro login debian -- test -x /root/.venvs/changchun-mahjong/bin/python; then
  echo '请先运行安装脚本：bash scripts/termux-install.sh' >&2; exit 1
fi
if [[ -n "$PHONE_IP" ]]; then
  if ! proot-distro login debian --bind "$PROJECT_DIR:/opt/changchun-mahjong" -- bash -c '
    cd /opt/changchun-mahjong/backend
    /root/.venvs/changchun-mahjong/bin/python -c "import sys;from api.network_info import _private_ipv4,_local_bindable;sys.exit(0 if _private_ipv4(sys.argv[1]) and _local_bindable(sys.argv[1]) else 1)" "$1"
  ' -- "$PHONE_IP"; then
    echo '上次的 IP 已不可用，请输入当前手机 Wi-Fi IP。'; PHONE_IP=''
  fi
fi
if [[ -z "$PHONE_IP" ]]; then
  read -r -p '请输入手机 Wi-Fi 详情中显示的 IP 地址：' PHONE_IP
fi
mkdir -p "$CONFIG_DIR"
printf '%s\n' "$PHONE_IP" > "$CONFIG_DIR/lan-ip"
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
