#!/usr/bin/env bash
# Starts the render worker on a home PC behind a Cloudflare quick tunnel.
# macOS, Linux, or Git Bash on Windows. Guide: docs/HOME_HOSTING.md
#
#   bash scripts/start-home-worker.sh
#
# Order matters: the tunnel starts first, because finished clips are linked as
# <tunnel URL>/videos/... (PUBLIC_BASE_URL) and the worker reads that at start.
# Ctrl+C stops both the worker and the tunnel.
set -euo pipefail

cd "$(dirname "$0")/.."
LOG=".home-tunnel.log"

fail() { echo "LỖI: $*" >&2; exit 1; }

[ -f .env ] || fail "chưa có file .env. Chạy: cp .env.example .env rồi điền các key (xem docs/HOME_HOSTING.md, bước 1)."
[ -d node_modules ] || fail "chưa cài thư viện. Chạy: npm ci"
[ -d ../STEMotion_FE/node_modules ] || fail "thiếu ../STEMotion_FE (đã npm ci chưa?). Worker dựng video từ template của repo FE, hai repo phải nằm cạnh nhau."
command -v cloudflared >/dev/null 2>&1 || fail "chưa cài cloudflared (xem docs/HOME_HOSTING.md, bước 2)."

value() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- | tr -d '\r'; }
PORT="$(value PORT)"; PORT="${PORT:-4000}"
[ -n "$(value RENDER_SERVICE_KEY)" ] || fail "RENDER_SERVICE_KEY trong .env đang trống (phải giống hệt RENDER_SERVICE_KEY của BE trên Render)."
case "$(value API_CALLBACK_URL)" in
  https://*) ;;
  *) fail "API_CALLBACK_URL trong .env phải là địa chỉ HTTPS của BE, ví dụ https://stemotion-be.onrender.com/api/v1/render/callback" ;;
esac

TUNNEL_PID=""
cleanup() { [ -n "$TUNNEL_PID" ] && kill "$TUNNEL_PID" 2>/dev/null || true; }
trap cleanup EXIT INT TERM

if [ -n "${WORKER_PUBLIC_URL:-}" ]; then
  # A named tunnel with a fixed hostname is already running (docs, cách B).
  URL="${WORKER_PUBLIC_URL%/}"
else
  : > "$LOG"
  cloudflared tunnel --url "http://localhost:${PORT}" --no-autoupdate >"$LOG" 2>&1 &
  TUNNEL_PID=$!
  URL=""
  for _ in $(seq 1 60); do
    URL="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOG" | head -1 || true)"
    [ -n "$URL" ] && break
    kill -0 "$TUNNEL_PID" 2>/dev/null || fail "cloudflared đã dừng. Xem $LOG"
    sleep 1
  done
  [ -n "$URL" ] || fail "không lấy được địa chỉ tunnel sau 60 giây. Xem $LOG"
fi

export PUBLIC_BASE_URL="${URL}/videos"

cat <<EOF

================================================================
 Worker URL (dán vào Render, service BE, tab Environment):

   RENDER_SERVICE_URL = ${URL}

 Video sẽ có link dạng ${URL}/videos/<tên file>.mp4
 Quick tunnel đổi địa chỉ mỗi lần chạy lại: lần sau nhớ sửa lại
 RENDER_SERVICE_URL trên Render cho khớp.
 Dừng worker + tunnel: Ctrl+C
================================================================

EOF

npm start
