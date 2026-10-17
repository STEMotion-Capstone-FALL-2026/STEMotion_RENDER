#!/usr/bin/env bash
# Starts the render worker on a home PC and makes it public.
# macOS, Linux, or Git Bash on Windows. Guide: docs/HOME_HOSTING.md
#
#   bash scripts/start-home-worker.sh
#
# Fixed address (recommended): set WORKER_PUBLIC_URL in .env, for example a
# Tailscale Funnel https://<machine>.<tailnet>.ts.net. Render is configured once
# and this script only starts the worker (and turns Funnel on if it is off).
# Without it a Cloudflare quick tunnel opens first, with a new address each run,
# because finished clips are linked as <URL>/videos/... (PUBLIC_BASE_URL).
# Ctrl+C stops the worker (and a quick tunnel).
set -euo pipefail

cd "$(dirname "$0")/.."
LOG=".home-tunnel.log"

fail() { echo "LỖI: $*" >&2; exit 1; }

[ -f .env ] || fail "chưa có file .env. Chạy: cp .env.example .env rồi điền các key (xem docs/HOME_HOSTING.md, bước 1)."
[ -d node_modules ] || fail "chưa cài thư viện. Chạy: npm ci"
[ -d ../STEMotion_FE/node_modules ] || fail "thiếu ../STEMotion_FE (đã npm ci chưa?). Worker dựng video từ template của repo FE, hai repo phải nằm cạnh nhau."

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

FIXED_URL="${WORKER_PUBLIC_URL:-$(value WORKER_PUBLIC_URL)}"
if [ -n "$FIXED_URL" ]; then
  URL="${FIXED_URL%/}"
  case "$URL" in
    *.ts.net)
      # Tailscale Funnel: on by default after a reboot (--bg), but make sure.
      TS="$(command -v tailscale || true)"
      [ -z "$TS" ] && [ -x "/c/Program Files/Tailscale/tailscale.exe" ] && TS="/c/Program Files/Tailscale/tailscale.exe"
      [ -n "$TS" ] || fail "WORKER_PUBLIC_URL là địa chỉ Tailscale nhưng máy chưa cài Tailscale (xem docs/HOME_HOSTING.md, cách C)."
      if ! "$TS" funnel status 2>&1 | grep -q "Funnel on" || ! "$TS" funnel status 2>&1 | grep -q ":${PORT}"; then
        echo "Đang bật Tailscale Funnel cho cổng ${PORT}..."
        "$TS" funnel --bg "$PORT"
      fi
      ;;
  esac
else
  command -v cloudflared >/dev/null 2>&1 || fail "chưa cài cloudflared (xem docs/HOME_HOSTING.md, bước 2), hoặc đặt WORKER_PUBLIC_URL trong .env."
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

# Optional: the backend's ai-service runs on this PC too (Docker), on Funnel port AI_FUNNEL_PORT.
AI_URL=""
AI_CONTAINER="$(value AI_SERVICE_CONTAINER)"
if [ -n "$AI_CONTAINER" ]; then
  AI_FUNNEL_PORT="$(value AI_FUNNEL_PORT)"; AI_FUNNEL_PORT="${AI_FUNNEL_PORT:-8443}"
  AI_LOCAL_PORT="$(value AI_LOCAL_PORT)"; AI_LOCAL_PORT="${AI_LOCAL_PORT:-8000}"
  if ! command -v docker >/dev/null 2>&1; then
    echo "Bỏ qua ai-service: máy chưa cài Docker."
  elif ! docker start "$AI_CONTAINER" >/dev/null 2>&1; then
    echo "Không chạy được container $AI_CONTAINER (Docker chưa mở hoặc chưa tạo container)."
  else
    case "$URL" in
      *.ts.net)
        TS="$(command -v tailscale || true)"
        [ -z "$TS" ] && [ -x "/c/Program Files/Tailscale/tailscale.exe" ] && TS="/c/Program Files/Tailscale/tailscale.exe"
        if [ -n "$TS" ]; then
          "$TS" funnel status 2>&1 | grep -q ":${AI_FUNNEL_PORT}" || "$TS" funnel --bg "--https=${AI_FUNNEL_PORT}" "$AI_LOCAL_PORT"
          AI_URL="${URL}:${AI_FUNNEL_PORT}"
        fi
        ;;
    esac
  fi
fi

export PUBLIC_BASE_URL="${URL}/videos"

cat <<EOF

================================================================
 Worker URL (giá trị RENDER_SERVICE_URL của BE trên Render):

   RENDER_SERVICE_URL = ${URL}

 Video sẽ có link dạng ${URL}/videos/<tên file>.mp4
$( [ -n "$AI_URL" ] && echo "   AI_SERVICE_URL     = ${AI_URL}" )
$( [ -n "$FIXED_URL" ] && echo " Địa chỉ cố định: Render đã đúng thì không cần sửa gì." || printf ' Quick tunnel đổi địa chỉ mỗi lần chạy lại: nhớ sửa lại
 RENDER_SERVICE_URL trên Render cho khớp.' )
 Dừng worker: Ctrl+C
================================================================

EOF

npm start
