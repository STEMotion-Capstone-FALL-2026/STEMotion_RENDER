# Starts the render worker on a Windows home PC behind a Cloudflare quick tunnel.
# Run start-home-worker.bat (double-click) or:
#   powershell -ExecutionPolicy Bypass -File scripts\start-home-worker.ps1
# Guide: docs/HOME_HOSTING.md
#
# Order matters: the tunnel starts first, because finished clips are linked as
# <tunnel URL>/videos/... (PUBLIC_BASE_URL) and the worker reads that at start.
# Closing this window or Ctrl+C stops the worker; the tunnel is stopped too.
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
$cloudflared = Get-Command cloudflared -ErrorAction SilentlyContinue
if (-not $cloudflared) {
    # Just installed: a window opened before the install does not see the new PATH yet.
    $known = @("${env:ProgramFiles(x86)}\cloudflared\cloudflared.exe", "$env:ProgramFiles\cloudflared\cloudflared.exe",
               "$env:LOCALAPPDATA\Microsoft\WinGet\Links\cloudflared.exe") | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
    if ($known) { $cloudflared = Get-Command $known }
}
if (-not $cloudflared) { Fail 'chưa cài cloudflared (xem docs/HOME_HOSTING.md, bước 2).' }

function EnvValue($name) {
    $line = Get-Content '.env' | Where-Object { $_ -match "^$name=" } | Select-Object -Last 1
    if ($line) { return ($line -split '=', 2)[1].Trim() } else { return '' }
}
$port = EnvValue 'PORT'; if (-not $port) { $port = '4000' }
if (-not (EnvValue 'RENDER_SERVICE_KEY')) { Fail 'RENDER_SERVICE_KEY trong .env đang trống (phải giống hệt RENDER_SERVICE_KEY của BE trên Render).' }
if (-not ((EnvValue 'API_CALLBACK_URL') -like 'https://*')) {
    Fail 'API_CALLBACK_URL trong .env phải là địa chỉ HTTPS của BE, ví dụ https://stemotion-be.onrender.com/api/v1/render/callback'
}

$tunnel = $null
try {
    if ($env:WORKER_PUBLIC_URL) {
        # A named tunnel with a fixed hostname is already running (docs, cách B).
        $url = $env:WORKER_PUBLIC_URL.TrimEnd('/')
    } else {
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

    $env:PUBLIC_BASE_URL = "$url/videos"
    Write-Host ''
    Write-Host '================================================================' -ForegroundColor Green
    Write-Host ' Worker URL (dán vào Render, service BE, tab Environment):'
    Write-Host ''
    Write-Host "   RENDER_SERVICE_URL = $url" -ForegroundColor Yellow
    Write-Host ''
    Write-Host " Video sẽ có link dạng $url/videos/<tên file>.mp4"
    Write-Host ' Quick tunnel đổi địa chỉ mỗi lần chạy lại: lần sau nhớ sửa lại'
    Write-Host ' RENDER_SERVICE_URL trên Render cho khớp.'
    Write-Host ' Dừng worker + tunnel: Ctrl+C hoặc đóng cửa sổ này'
    Write-Host '================================================================' -ForegroundColor Green
    Write-Host ''

    npm start
} finally {
    if ($tunnel -and -not $tunnel.HasExited) { Stop-Process -Id $tunnel.Id -Force -ErrorAction SilentlyContinue }
}
