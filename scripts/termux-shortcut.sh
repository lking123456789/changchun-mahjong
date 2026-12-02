#!/usr/bin/env bash
set -euo pipefail
if [[ -z "${PREFIX:-}" ]] || ! command -v pkg >/dev/null; then
  echo '请在手机 Termux 内运行。' >&2; exit 1
fi
PROJECT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
mkdir -p "$HOME/.shortcuts"
SHORTCUT="$HOME/.shortcuts/长春麻将"
printf '#!%s/bin/bash\ncd -- %q\nexec bash scripts/termux-start.sh\n' "$PREFIX" "$PROJECT_DIR" > "$SHORTCUT"
chmod 700 "$SHORTCUT"
echo '已创建“长春麻将”按钮脚本。'
echo '安装与 Termux 同来源的 Termux:Widget，然后在桌面添加该小组件，点击“长春麻将”。'
echo '首次输入手机 IP，之后同一 IP 下直接启动；IP 变了会重新提示。'
