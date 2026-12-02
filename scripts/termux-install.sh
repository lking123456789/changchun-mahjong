#!/usr/bin/env bash
set -euo pipefail
PROJECT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
if ! command -v pkg >/dev/null; then
  echo '请在 Android 的 Termux 中运行此脚本。' >&2; exit 1
fi
pkg install -y proot-distro
if ! proot-distro login debian -- true >/dev/null 2>&1; then
  proot-distro install debian
fi
proot-distro login debian --bind "$PROJECT_DIR:/opt/changchun-mahjong" -- bash -s <<'INSTALL'
set -euo pipefail
apt-get update
DEBIAN_FRONTEND=noninteractive apt-get install -y python3 python3-venv python3-dev build-essential ca-certificates iproute2
python3 -m venv /root/.venvs/changchun-mahjong
/root/.venvs/changchun-mahjong/bin/python -m pip install --upgrade pip
/root/.venvs/changchun-mahjong/bin/python -m pip install -r /opt/changchun-mahjong/backend/requirements.txt
INSTALL
printf '\n安装完成。启动：bash scripts/termux-start.sh 手机的Wi-Fi地址\n'
