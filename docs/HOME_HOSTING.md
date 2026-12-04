# Chạy worker render trên PC nhà qua Cloudflare Tunnel

Hướng dẫn này dành cho người chưa từng làm network. Làm lần lượt từ trên xuống, mỗi
bước đều có cách kiểm tra đã đúng chưa.

## Bức tranh tổng thể

```
Trình duyệt ──→ FE (Vercel)
                   │
                   ▼
              BE (Render)  ──── POST /render (kèm X-Api-Key) ────→  Cloudflare  ──→  Worker trên PC nhà
                   ▲                                                  (tunnel)        (cổng 4000)
                   └──────── POST /api/v1/render/callback (tiến độ, kết quả) ─────────────┘

Trình duyệt ──── xem video https://<tunnel>/videos/<file>.mp4 ──→ Cloudflare ──→ Worker
```

- **BE và FE đã deploy thì giữ nguyên.** Chỉ đổi biến `RENDER_SERVICE_URL` của BE để trỏ
  tới địa chỉ tunnel.
- **Cloudflare Tunnel** cho PC nhà một địa chỉ `https://…` công khai mà **không cần mở cổng
  modem/router** và không cần IP tĩnh.
- **Video được phục vụ từ chính PC nhà.** Tắt PC thì video không xem được nữa (xem mục 6).

> **Nên chọn cách nào?** Laptop không bật liên tục thì dùng **cách C (Tailscale Funnel)**:
> miễn phí, không cần tên miền, địa chỉ **cố định**. Render chỉ cấu hình **một lần**; mỗi lần
> bật máy chỉ cần chạy script. Cách A (Quick Tunnel) đổi địa chỉ mỗi lần chạy lại, chỉ hợp để
> thử nhanh.

## Cần chuẩn bị

| Thứ | Ghi chú |
|---|---|
| PC Windows 10/11, macOS hoặc Linux | RAM 8 GB trở lên. Render dùng Chromium, càng nhiều nhân CPU càng nhanh. |
| Node.js 22 trở lên | https://nodejs.org (chọn bản LTS) |
| Git | https://git-scm.com/downloads |
| Quyền vào Render Dashboard của service BE | để sửa biến môi trường |
| Giá trị `RENDER_SERVICE_KEY` đang dùng ở BE | hỏi người quản lý Render; worker và BE phải dùng **cùng một chuỗi** |

---

## Bước 1: Cài worker trên PC nhà

### 1.1 Tải code: hai repo phải nằm cạnh nhau

Worker không có template riêng. Nó dựng video từ template trong repo **STEMotion_FE**, để
video xuất ra giống hệt bản xem trước. Vì vậy phải clone **cả hai** repo vào **cùng một thư
mục cha**:

```bash
mkdir stemotion && cd stemotion
git clone https://github.com/STEMotion-Capstone-FALL-2026/STEMotion_FE.git
git clone https://github.com/STEMotion-Capstone-FALL-2026/STEMotion_RENDER.git
```

Kết quả:

```
stemotion/
├── STEMotion_FE/
└── STEMotion_RENDER/
```

### 1.2 Cài thư viện cho cả hai repo

```bash
cd STEMotion_FE
npm ci
cd ../STEMotion_RENDER
npm ci
```

`npm ci` chạy vài phút. Lần render đầu tiên, Remotion còn tự tải Chrome Headless Shell
(khoảng 100 MB), nên PC cần có mạng.

> **Linux:** Chromium cần thêm vài thư viện hệ thống. Trên Ubuntu/Debian:
> `sudo apt install fonts-noto-core libasound2 libatk-bridge2.0-0 libatk1.0-0 libcairo2 libcups2 libdbus-1-3 libdrm2 libgbm1 libnss3 libpango-1.0-0 libxcomposite1 libxdamage1 libxfixes3 libxkbcommon0 libxrandr2`

### 1.3 Tạo file `.env`

Trong thư mục `STEMotion_RENDER`:

```bash
cp .env.example .env        # Windows (cmd): copy .env.example .env
```

Mở `.env` bằng Notepad hoặc VS Code và điền:

| Biến | Bắt buộc? | Điền gì |
|---|---|---|
| `RENDER_SERVICE_KEY` | **Bắt buộc** | Giống **hệt** `RENDER_SERVICE_KEY` của BE trên Render. Sai một ký tự là BE bị từ chối (401). |
| `API_CALLBACK_URL` | **Bắt buộc** | `https://stemotion-be.onrender.com/api/v1/render/callback`, tức địa chỉ BE thật + `/api/v1/render/callback`. Phải giống **hệt** `RENDER_CALLBACK_URL` của BE, nếu không worker từ chối job. |
| `PUBLIC_BASE_URL` | **Bắt buộc** khi chạy tay | `https://<địa chỉ tunnel>/videos`, lấy ở bước 2. Dùng script ở mục 5 thì script tự điền, không cần sửa tay. |
| `PORT` | Không | Mặc định `4000`. |
| `USE_TTS`, `TTS_PROVIDER`, `TTS_API_KEY` | Không | Giọng đọc. `USE_TTS=false` thì video **không có tiếng**. Giọng FPT.AI: `TTS_PROVIDER=fpt` và `TTS_API_KEY=<key FPT>`. Giọng Google Cloud: `TTS_PROVIDER=google` và `TTS_API_KEY=<key Google>`. Giọng Vbee: `TTS_PROVIDER=vbee`. Đường TTS miễn phí không khai báo đã bị gỡ bỏ theo RF-05. |
| `USE_REDIS`, `USE_MINIO` | Không | Để `false`. PC nhà dùng hàng đợi trong máy và lưu video trên ổ đĩa. |
| `RENDER_FRAME_CONCURRENCY` | Không | Để trống. Máy yếu, render bị treo thì đặt `1`. |

### 1.4 Chạy thử ở máy

```bash
npm start
```

Cửa sổ hiện các dòng như:

```
[server] STEMotion render service listening on :::4000 (http://localhost:4000)
[server] finished clips linked as https://.../videos/<file>.mp4
```

Mở trình duyệt vào http://localhost:4000/health. Thấy `{"status":"UP",…}` là worker đã chạy.
Bấm `Ctrl+C` để dừng.

> Worker lắng nghe trên **mọi card mạng** (`:::4000`, gồm cả IPv4), nên tunnel kết nối được.
> Không đặt `HOST=127.0.0.1` trong `.env`.

---

## Bước 2: Cài Cloudflare Tunnel

### 2.1 Cài `cloudflared`

Trang tải chính thức:
https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/

| Hệ điều hành | Cách cài |
|---|---|
| Windows | Mở PowerShell: `winget install --id Cloudflare.cloudflared`, rồi **đóng và mở lại** cửa sổ. Hoặc tải file `cloudflared-windows-amd64.msi` ở trang trên và cài như phần mềm thường. |
| macOS | `brew install cloudflared` |
| Linux (Ubuntu/Debian) | Tải `cloudflared-linux-amd64.deb` tại https://github.com/cloudflare/cloudflared/releases/latest, rồi `sudo dpkg -i cloudflared-linux-amd64.deb` |

Kiểm tra: `cloudflared --version` in ra số phiên bản là được.

### 2.2 Mở tunnel (cách A: Quick Tunnel, không cần tài khoản)

Worker vẫn đang chạy ở một cửa sổ (bước 1.4). Mở **cửa sổ thứ hai** và chạy:

```bash
cloudflared tunnel --url http://localhost:4000
```

Đợi vài giây, tìm khung như sau:

```
+--------------------------------------------------------------------------------------------+
|  Your quick Tunnel has been created! Visit it at (it may take some time to be reachable):  |
|  https://ten-ngau-nhien-abc-xyz.trycloudflare.com                                          |
+--------------------------------------------------------------------------------------------+
```

Dòng `https://….trycloudflare.com` chính là **địa chỉ tunnel**. Copy lại, từ giờ gọi là
`<TUNNEL>`. Kiểm tra bằng trình duyệt: mở `<TUNNEL>/health`, thấy `{"status":"UP",…}` là thông.

### 2.3 Địa chỉ đổi mỗi lần chạy lại (quan trọng)

Quick Tunnel **đổi địa chỉ mỗi lần chạy lại `cloudflared`**, kể cả khi PC khởi động lại. Mỗi
lần như vậy phải:

1. lấy địa chỉ mới (khung ở mục 2.2, hoặc dòng `RENDER_SERVICE_URL = …` mà script ở mục 5 in ra);
2. sửa `PUBLIC_BASE_URL` trong `.env` thành `<TUNNEL mới>/videos` rồi chạy lại worker. Dùng
   script thì bỏ qua bước này, script tự làm;
3. sửa `RENDER_SERVICE_URL` trên Render (bước 3).

**Video đã render trước đó sẽ mất link.** Link video được lưu vào DB theo địa chỉ tunnel lúc
render, nên đổi địa chỉ thì các clip cũ không mở được nữa; phải render lại. Muốn địa chỉ cố
định thì dùng cách B.

### 2.4 Cách B: tunnel có địa chỉ cố định (khuyên dùng khi demo/beta)

Cần một tên miền đã đưa vào Cloudflare (tài khoản Cloudflare miễn phí; tên miền thì phải có
sẵn hoặc mua):

```bash
cloudflared tunnel login                                    # mở trình duyệt, chọn tên miền
cloudflared tunnel create stemotion-worker                  # tạo tunnel, in ra ID
cloudflared tunnel route dns stemotion-worker worker.<ten-mien-cua-ban>
cloudflared tunnel run --url http://localhost:4000 stemotion-worker
```

Địa chỉ `https://worker.<ten-mien-cua-ban>` **không đổi** sau khi PC khởi động lại, nên chỉ cần
cấu hình Render một lần, và link video cũ vẫn dùng được. Khi dùng script ở mục 5 với cách B,
đặt trước `WORKER_PUBLIC_URL=https://worker.<ten-mien-cua-ban>` và tự chạy
`cloudflared tunnel run …` ở một cửa sổ riêng.

### 2.5 Cách C: Tailscale Funnel, địa chỉ cố định, không cần tên miền (khuyên dùng)

1. Cài Tailscale: https://tailscale.com/download (Windows: `winget install --id Tailscale.Tailscale`).
2. Mở Tailscale, bấm **Log in**, đăng nhập bằng Google hoặc GitHub (gói cá nhân miễn phí).
3. Mở terminal và chạy:

   ```bash
   tailscale funnel --bg 4000
   ```

   Lần đầu lệnh này in ra một đường link `https://login.tailscale.com/f/funnel?...`. Mở link và
   bấm **Enable** để cho phép Funnel; lệnh sẽ tự chạy tiếp và in ra:

   ```
   Available on the internet:
   https://<tên-máy>.<tên-mạng>.ts.net/
   |-- proxy http://127.0.0.1:4000
   ```

4. Địa chỉ `https://<tên-máy>.<tên-mạng>.ts.net` là **cố định**. Ghi vào `.env` của worker:

   ```
   WORKER_PUBLIC_URL=https://<tên-máy>.<tên-mạng>.ts.net
   PUBLIC_BASE_URL=https://<tên-máy>.<tên-mạng>.ts.net/videos
   ```

5. Lần đầu bật, DNS công khai có thể mất **tới khoảng 10 phút** mới cập nhật. Trong lúc đó, mở
   địa chỉ từ máy khác (ví dụ điện thoại tắt Wi-Fi) có thể chưa vào được; đợi rồi thử lại.

`--bg` giữ Funnel chạy nền và **tự bật lại sau khi khởi động máy**. Có `WORKER_PUBLIC_URL`
trong `.env` thì script ở mục 5 không mở Cloudflare nữa, chỉ kiểm tra Funnel rồi chạy worker.
Tắt Funnel: `tailscale funnel --https=443 off`.

---

## Bước 3: Cấu hình BE trên Render

Tên biến lấy từ code BE (`application-cloud.yml`: `app.integration.render.*`). **Không có biến
nào tên `WORKER_URL`.**

1. Vào https://dashboard.render.com và chọn service **BE** (`stemotion-be`).
2. Mở tab **Environment**.
3. Sửa hoặc thêm 3 biến:

   | Biến | Giá trị |
   |---|---|
   | `RENDER_SERVICE_URL` | `<TUNNEL>`, ví dụ `https://ten-ngau-nhien-abc-xyz.trycloudflare.com`. **Không** có `/` ở cuối, **không** thêm `/videos`. |
   | `RENDER_SERVICE_KEY` | Cùng chuỗi với `RENDER_SERVICE_KEY` trong `.env` của worker. |
   | `RENDER_CALLBACK_URL` | `https://stemotion-be.onrender.com/api/v1/render/callback`, giống **hệt** `API_CALLBACK_URL` của worker. |

4. Bấm **Save Changes**. Render tự deploy lại BE (khoảng 1–3 phút); đợi trạng thái về **Live**.

---

## Bước 4: Kiểm tra từ đầu đến cuối

### 4.1 Kiểm tra tunnel và key (từ máy bất kỳ)

```bash
# Không cần key: phải ra {"status":"UP",...}
curl https://<TUNNEL>/health

# Có key đúng: phải ra 404 {"error":"Job not found"}. 404 là ĐÚNG, nghĩa là key đã được chấp nhận.
curl -H "X-Api-Key: <RENDER_SERVICE_KEY>" https://<TUNNEL>/render-status/kiem-tra

# Không có key: phải ra 401. Chứng tỏ người lạ không gọi được.
curl https://<TUNNEL>/render-status/kiem-tra
```

Trên Windows dùng `curl.exe` thay cho `curl` trong PowerShell.

### 4.2 Render thử từ FE

1. Mở FE (Vercel), đăng nhập bằng tài khoản **Producer**.
2. Mở một dự án có kịch bản **đã được duyệt**, bấm **Kết xuất**.
3. Nhìn cửa sổ worker trên PC nhà, phải lần lượt thấy:
   - `[server] queued job …`: worker đã nhận job từ BE;
   - `[bundler] 100%`: chỉ có ở job đầu tiên sau khi bật worker, mất khoảng 30–60 giây;
   - tiến độ phần trăm tăng dần.
4. Trên FE, thanh tiến độ chạy tới 100%, rồi video chuyển sang **chờ Reviewer duyệt**. Bấm xem
   video phải phát được; link có dạng `<TUNNEL>/videos/….mp4`.

### 4.3 Khi có lỗi

| Hiện tượng | Nguyên nhân thường gặp |
|---|---|
| FE báo không gửi được job; log BE có `Could not reach the render service` | `RENDER_SERVICE_URL` sai/cũ, hoặc worker/tunnel chưa chạy. Mở `<TUNNEL>/health` để thử. |
| Log BE có lỗi 401 khi gọi worker | `RENDER_SERVICE_KEY` hai bên khác nhau. |
| Worker trả `Callback URL must match API_CALLBACK_URL` | `API_CALLBACK_URL` (worker) và `RENDER_CALLBACK_URL` (BE) không giống hệt nhau. |
| Worker render xong nhưng FE mãi không cập nhật; log worker có `[callback] … responded 401/403` | Key sai. Có `could not reach` thì địa chỉ callback sai, hoặc BE đang ngủ (gói free của Render ngủ sau 15 phút không dùng; mở FE một lần để đánh thức). |
| Video render xong nhưng không phát được trên FE | `PUBLIC_BASE_URL` vẫn là `http://localhost…` hoặc là địa chỉ tunnel cũ. Phải là `<TUNNEL hiện tại>/videos`, bắt đầu bằng `https`. |
| Video không có tiếng | `USE_TTS=false`. Xem bảng ở bước 1.3. |
| Không xuất bản được (`An LMS embed requires a public HTTPS video URL`) | Link video không phải HTTPS. Sửa `PUBLIC_BASE_URL` rồi render lại. |

---

## Bước 5: Chạy hằng ngày bằng script (khuyên dùng)

Script làm hết các việc: kiểm tra `.env`, lo phần địa chỉ công khai, chạy worker, rồi in ra địa
chỉ cần có trên Render.

- Có `WORKER_PUBLIC_URL` trong `.env` (cách C hoặc cách B): dùng địa chỉ cố định đó. Với địa chỉ
  `*.ts.net`, script tự bật Funnel nếu đang tắt. **Không phải sửa Render.**
- Không có: mở Cloudflare Quick Tunnel và **tự đặt `PUBLIC_BASE_URL` theo địa chỉ mới**. Phải sửa
  Render mỗi lần (cách A).

- **Windows:** nhấp đúp `scripts\start-home-worker.bat`.
- **macOS / Linux / Git Bash:** `bash scripts/start-home-worker.sh`

Cửa sổ hiện:

```
================================================================
 Worker URL (dán vào Render, service BE, tab Environment):

   RENDER_SERVICE_URL = https://ten-ngau-nhien-abc-xyz.trycloudflare.com
...
================================================================
```

So với `RENDER_SERVICE_URL` trên Render: khác thì sửa theo bước 3. Giữ cửa sổ này mở; đóng
cửa sổ hoặc bấm `Ctrl+C` là dừng cả worker lẫn tunnel.

### Chạy nền bằng PM2 (tuỳ chọn)

Dùng khi không muốn giữ cửa sổ mở. PM2 giữ một địa chỉ tunnel cho tới khi tắt máy.

```bash
npm install -g pm2
# Mở tunnel trước để lấy địa chỉ (xem bằng: pm2 logs stemotion-tunnel)
pm2 start cloudflared --name stemotion-tunnel -- tunnel --url http://localhost:4000 --no-autoupdate
# Sửa PUBLIC_BASE_URL trong .env theo địa chỉ vừa có, rồi chạy worker
pm2 start npm --name stemotion-worker -- start
pm2 save
```

- Windows: nếu `pm2 start npm …` báo lỗi, dùng
  `pm2 start src/server.ts --name stemotion-worker --interpreter node --interpreter-args="--import tsx"`.
- Xem log: `pm2 logs`. Dừng: `pm2 stop all`.

### Giữ PC không ngủ

Windows: **Settings → System → Power** → *Sleep* = **Never** khi cắm sạc. macOS: **System
Settings → Battery/Energy** → bật "Prevent automatic sleeping".

---

## Chạy thêm ai-service (OpenAI) trên cùng PC (tuỳ chọn)

BE dùng `ai-service` (FastAPI, thư mục `STEMotion_BE/services/ai`) khi `AI_SERVICE_MODE=remote`.
Có thể chạy nó trên chính PC này và public qua cổng Funnel **8443** (cổng 443 đã dành cho worker):

1. Tạo `STEMotion_BE/services/ai/.env` (không commit):

   ```
   AI_PROVIDER=openai
   OPENAI_API_KEY=<key OpenAI>
   OPENAI_MODEL_DRAFT=gpt-4.1
   OPENAI_MODEL_LIGHT=gpt-4o-mini
   AI_SERVICE_SHARED_KEY=<chuỗi bí mật ngẫu nhiên, giống trên Render>
   AI_MONTHLY_BUDGET_USD=5
   WHISPER_STARTUP_MODE=optional
   ```

   Thêm `AI_SERVICE_SHARED_KEY` (cùng giá trị) và `WHISPER_STARTUP_MODE=optional` vào
   `STEMotion_BE/.env`, vì docker compose lấy hai biến này từ đó.
2. Từ `STEMotion_BE`: `docker compose up -d --no-deps ai-service`, rồi
   `docker update --restart unless-stopped stemotion_be-ai-service-1` để container tự chạy lại cùng Docker.
3. Public: `tailscale funnel --bg --https=8443 8000`. Kiểm tra `https://<tên-máy>.<tên-mạng>.ts.net:8443/health`.
   Không chạy `tailscale funnel 8000` (không có `--https=8443`), vì lệnh đó chiếm cổng 443 của worker.
4. Trong `.env` của worker: `AI_SERVICE_CONTAINER=stemotion_be-ai-service-1`. Từ đó script ở mục 5 tự
   mở Docker Desktop, chạy container, bật Funnel 8443 và in ra `AI_SERVICE_URL`.
5. Trên Render (service BE): `AI_SERVICE_MODE=remote`, `AI_SERVICE_URL=https://<tên-máy>.<tên-mạng>.ts.net:8443`,
   `AI_SERVICE_SHARED_KEY=<cùng chuỗi bí mật>`.

Không có Whisper weights thì `ai-service` vẫn chạy (`WHISPER_STARTUP_MODE=optional`), chỉ phần căn phụ đề
bằng Whisper chưa dùng được và `/ready` trả 503. Laptop tắt thì các tính năng AI trên web cũng ngừng.

## Chạy cả render và ai-service bằng Docker (không cần chạy worker native)

Dùng khi muốn một chỗ bật/tắt cho cả hai. File `STEMotion_BE/docker-compose.home.yml` chồng lên `docker-compose.yml`:

- render đọc cấu hình từ **`STEMotion_RENDER/.env`** (link Funnel, key của BE đang deploy, TTS, Whisper), gọi ai-service bằng tên `ai-service:8000`;
- video ghi vào thư mục **`STEMotion_RENDER/output` của máy** (cùng thư mục với worker native), nên link video cũ vẫn mở được;
- không cần `minio` (`USE_MINIO=false`) và không cần container `backend` (BE chạy trên Render).

```bash
cd STEMotion_BE
docker compose -f docker-compose.yml -f docker-compose.home.yml up -d --build ai-service render
```

- Chỉ chạy **một** trong hai: container render **hoặc** `npm start` native (cùng cổng 4000).
- Đổi code worker hoặc template FE → chạy lại lệnh trên (có `--build`).
- Kiểm tra: `https://<máy>.ts.net/health` (render) và `https://<máy>.ts.net:8443/health` (ai-service) đều trả `UP`.
- Chỉ dùng `docker-compose.yml` một mình là chế độ chạy thử toàn bộ ở local (link video `localhost`, không TTS) — **không** dùng cho web đang deploy.

## 6. Checklist mỗi khi PC khởi động lại

**Dùng cách C (Tailscale Funnel):** chỉ cần chạy `scripts\start-home-worker.bat`
(hoặc `bash scripts/start-home-worker.sh`), đợi thấy `listening on`. Xong. Render và link video
cũ vẫn đúng.

**Dùng cách A (Quick Tunnel):**

1. Chạy `scripts\start-home-worker.bat` (Windows) hoặc `bash scripts/start-home-worker.sh`.
2. Copy dòng `RENDER_SERVICE_URL = …` mà script in ra.
3. Nếu khác giá trị trên Render: sửa `RENDER_SERVICE_URL` (bước 3), **Save**, đợi **Live**.
4. Mở `<TUNNEL>/health` thấy `UP`.
5. Báo nhóm: clip render **trước** lần khởi động lại sẽ mất link nếu địa chỉ tunnel đã đổi
   (cách A); cần render lại clip nào đang chờ duyệt hoặc đã xuất bản.

## Bảo mật

- Các route tốn tài nguyên hoặc lộ thông tin (`/render`, `/render/:jobId`, `/tts-preview`,
  `/sync-durations`, `/render-status/:jobId`, `/videos/for-script/:scriptId`,
  `POST /videos/:filename/quarantine`) đều cần header `X-Api-Key`. Thiếu key trả 401; worker chưa
  cấu hình key thì trả 503.
- Khi một clip bị gỡ xuất bản, BE gọi `POST /videos/<file>.mp4/quarantine`: file được chuyển vào
  `OUTPUT_DIR/quarantine/` (không xoá) và không còn phát qua `/videos/…`, kể cả trong mã nhúng LMS
  đã dán ở nơi khác. Muốn khôi phục thì chuyển file về lại `OUTPUT_DIR` bằng tay.
- Công khai, không cần key: `/health` (kiểm tra sống), `/videos/<file>.mp4`, `/audio/…` và
  `/images/…`. Đây là file mà trình duyệt và trình render phải mở trực tiếp, vì thẻ `<video>`
  không gửi được header.
- **Không** đưa `RENDER_SERVICE_KEY` vào FE hay commit lên git. File `.env` đã được git bỏ qua.
- Ai biết địa chỉ tunnel đều mở được `/health` và các file video. Đừng đăng địa chỉ tunnel
  công khai.
