# Starts the render worker on a Windows home PC and makes it public.
# Run start-home-worker.bat (double-click) or:
#   powershell -ExecutionPolicy Bypass -File scripts\start-home-worker.ps1
# Guide: docs/HOME_HOSTING.md
#
# Fixed address (recommended): set WORKER_PUBLIC_URL in .env, for example a
# Tailscale Funnel https://<machine>.<tailnet>.ts.net. Render is configured once
# and this script only starts the worker (and turns Funnel on if it is off).
# Without it a Cloudflare quick tunnel opens first, with a new address each run.
# Closing this window or Ctrl+C stops the worker (and a quick tunnel).
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$log = Join-Path (Get-Location) '.home-tunnel.log'

function Fail($message) {
    Write-Host "LỖI: $message" -ForegroundColor Red
    exit 1
}

if (-not (Test-Path '.env')) { Fail 'chưa có file .env. Chạy: copy .env.example .env rồi điền các key (xem docs/HOME_HOSTING.md, bước 1).' }
if (-not (Test-Path 'node_modules')) { Fail 'chưa cài thư viện. Chạy: npm ci' }
if (-not (Test-Path '..\STEMotion_FE\node_modules')) { Fail 'thiếu ..\STEMotion_FE (đã npm ci chưa?). Worker dựng video từ template của repo FE, hai repo phải nằm cạnh nhau.' }

function EnvValue($name) {
    $line = Get-Content '.env' | Where-Object { $_ -match "^$name=" } | Select-Object -Last 1
    if ($line) { return ($line -split '=', 2)[1].Trim() } else { return '' }
}
$port = EnvValue 'PORT'; if (-not $port) { $port = '4000' }
if (-not (EnvValue 'RENDER_SERVICE_KEY')) { Fail 'RENDER_SERVICE_KEY trong .env đang trống (phải giống hệt RENDER_SERVICE_KEY của BE trên Render).' }
if (-not ((EnvValue 'API_CALLBACK_URL') -like 'https://*')) {
    Fail 'API_CALLBACK_URL trong .env phải là địa chỉ HTTPS của BE, ví dụ https://stemotion-be.onrender.com/api/v1/render/callback'
}

$fixedUrl = $env:WORKER_PUBLIC_URL
if (-not $fixedUrl) { $fixedUrl = EnvValue 'WORKER_PUBLIC_URL' }

$tunnel = $null
try {
    if ($fixedUrl) {
        $url = $fixedUrl.TrimEnd('/')
        if ($url -like '*.ts.net') {
            # Tailscale Funnel: on by default after a reboot (--bg), but make sure.
            $ts = Get-Command tailscale -ErrorAction SilentlyContinue
            if (-not $ts -and (Test-Path "$env:ProgramFiles\Tailscale\tailscale.exe")) { $ts = Get-Command "$env:ProgramFiles\Tailscale\tailscale.exe" }
            if (-not $ts) { Fail 'WORKER_PUBLIC_URL là địa chỉ Tailscale nhưng máy chưa cài Tailscale (xem docs/HOME_HOSTING.md, cách C).' }
            $status = (& $ts.Source funnel status 2>&1) -join "`n"
            if ($status -notmatch 'Funnel on' -or $status -notmatch ":$port") {
                Write-Host "Đang bật Tailscale Funnel cho cổng $port..."
                & $ts.Source funnel --bg $port | Out-Host
            }
        }
    } else {
        $cloudflared = Get-Command cloudflared -ErrorAction SilentlyContinue
        if (-not $cloudflared) {
            # Just installed: a window opened before the install does not see the new PATH yet.
            $known = @("${env:ProgramFiles(x86)}\cloudflared\cloudflared.exe", "$env:ProgramFiles\cloudflared\cloudflared.exe",
                       "$env:LOCALAPPDATA\Microsoft\WinGet\Links\cloudflared.exe") | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
            if ($known) { $cloudflared = Get-Command $known }
        }
        if (-not $cloudflared) { Fail 'chưa cài cloudflared (xem docs/HOME_HOSTING.md, bước 2), hoặc đặt WORKER_PUBLIC_URL trong .env.' }
        Set-Content -Path $log -Value '' -Encoding utf8
        # cloudflared prints the quick tunnel address on stderr.
        $tunnel = Start-Process -FilePath $cloudflared.Source -ArgumentList @('tunnel', '--url', "http://localhost:$port", '--no-autoupdate') `
            -RedirectStandardError $log -RedirectStandardOutput (Join-Path (Get-Location) '.home-tunnel.out.log') -WindowStyle Hidden -PassThru
        $url = $null
        for ($i = 0; $i -lt 60 -and -not $url; $i++) {
            Start-Sleep -Seconds 1
            if ($tunnel.HasExited) { Fail "cloudflared đã dừng. Xem $log" }
            $match = Select-String -Path $log -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($match) { $url = $match.Matches[0].Value }
        }
        if (-not $url) { Fail "không lấy được địa chỉ tunnel sau 60 giây. Xem $log" }
    }

    # Optional: the backend's ai-service runs on this PC too (Docker), on Funnel port AI_FUNNEL_PORT.
    $aiContainer = EnvValue 'AI_SERVICE_CONTAINER'
    $aiUrl = $null
    if ($aiContainer) {
        $aiFunnelPort = EnvValue 'AI_FUNNEL_PORT'; if (-not $aiFunnelPort) { $aiFunnelPort = '8443' }
        $aiLocalPort = EnvValue 'AI_LOCAL_PORT'; if (-not $aiLocalPort) { $aiLocalPort = '8000' }
        if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
            Write-Host 'Bỏ qua ai-service: máy chưa cài Docker.' -ForegroundColor Yellow
        } else {
            docker info *> $null
            if ($LASTEXITCODE -ne 0 -and (Test-Path "$env:ProgramFiles\Docker\Docker\Docker Desktop.exe")) {
                Write-Host 'Đang mở Docker Desktop cho ai-service...'
                Start-Process "$env:ProgramFiles\Docker\Docker\Docker Desktop.exe"
                for ($i = 0; $i -lt 40; $i++) { Start-Sleep 3; docker info *> $null; if ($LASTEXITCODE -eq 0) { break } }
            }
            docker start $aiContainer *> $null
            if ($LASTEXITCODE -ne 0) {
                Write-Host "Không chạy được container $aiContainer (Docker chưa sẵn sàng hoặc chưa tạo container)." -ForegroundColor Yellow
            } elseif ($url -like '*.ts.net') {
                $ts = Get-Command tailscale -ErrorAction SilentlyContinue
                if (-not $ts -and (Test-Path "$env:ProgramFiles\Tailscale	ailscale.exe")) { $ts = Get-Command "$env:ProgramFiles\Tailscale	ailscale.exe" }
                if ($ts) {
                    $status = (& $ts.Source funnel status 2>&1) -join "`n"
                    if ($status -notmatch ":$aiFunnelPort") { & $ts.Source funnel --bg "--https=$aiFunnelPort" $aiLocalPort | Out-Host }
                    $aiUrl = "${url}:$aiFunnelPort"
                }
            }
        }
    }

    $env:PUBLIC_BASE_URL = "$url/videos"
    Write-Host ''
    Write-Host '================================================================' -ForegroundColor Green
    Write-Host ' Worker URL (giá trị RENDER_SERVICE_URL của BE trên Render):'
    Write-Host ''
    Write-Host "   RENDER_SERVICE_URL = $url" -ForegroundColor Yellow
    Write-Host ''
    Write-Host " Video sẽ có link dạng $url/videos/<tên file>.mp4"
    if ($aiUrl) { Write-Host "   AI_SERVICE_URL     = $aiUrl" -ForegroundColor Yellow }
    if ($fixedUrl) {
        Write-Host ' Địa chỉ cố định: Render đã đúng thì không cần sửa gì.'
    } else {
        Write-Host ' Quick tunnel đổi địa chỉ mỗi lần chạy lại: nhớ sửa lại'
        Write-Host ' RENDER_SERVICE_URL trên Render cho khớp.'
    }
    Write-Host ' Dừng worker: Ctrl+C hoặc đóng cửa sổ này'
    Write-Host '================================================================' -ForegroundColor Green
    Write-Host ''

    npm start
} finally {
    if ($tunnel -and -not $tunnel.HasExited) { Stop-Process -Id $tunnel.Id -Force -ErrorAction SilentlyContinue }
}
