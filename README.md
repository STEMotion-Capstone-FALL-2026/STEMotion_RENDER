# STEMotion Render Service

Dịch vụ kết xuất video Remotion cho STEMotion. Nhận job từ Core API (Spring Boot),
render ra MP4 và đẩy tiến độ ngược về API.

Remotion cần Node.js + headless Chromium nên không chạy được trong JVM — đó là lý do
service này tách riêng, đúng như đề xuất trong tài liệu capstone.

## Vị trí trong hệ thống

```
React FE :3000  ──→  Spring Boot :8080  ──→  AI service :8000  →  OpenAI
  Remotion Player          │
  (xem trước)              └──→  Render Service :4000  →  Queue → Worker
                                   @remotion/renderer      (Chromium headless)
                                         │
                                         └── POST /api/v1/render/callback (tiến độ)
```

## Dùng chung composition với FE

Service này **không copy** code Remotion. Nó bundle thẳng file
`STEMotion_FE/src/remotion/index.ts`, tức là cùng bộ composition mà Player đang
preview. Nhờ vậy video xuất ra luôn khớp với bản xem trước.

Alias `@/...` trong source FE được resolve lại trong `src/bundler.ts` (giống alias
trong `vite.config.ts`).

## Chạy

```bash
npm install
cp .env.example .env
npm run dev
```

Kiểm tra: `curl http://localhost:4000/health`

### Chạy trên PC nhà, public qua Cloudflare Tunnel

Xem [docs/HOME_HOSTING.md](docs/HOME_HOSTING.md): cài đặt, mở tunnel, cấu hình BE trên Render
(`RENDER_SERVICE_URL`), kiểm tra end-to-end, và script `scripts/start-home-worker.*`.

### Chạy bằng Docker

Dịch vụ đóng gói luôn composition của `STEMotion_FE`, nên ba repo phải nằm cạnh
nhau (`STEMotion_BE`, `STEMotion_FE`, `STEMotion_RENDER`). Từ `STEMotion_BE`:

```bash
docker compose up -d --build render
docker compose logs -f render
```

Hoặc build riêng image từ thư mục này:

```bash
docker build --build-context fe=../STEMotion_FE -t stemotion-render .
docker run -d -p 4000:4000 --shm-size=1g stemotion-render
```

- Sửa template trong FE thì phải build lại image, vì composition nằm sẵn trong image.
- `--shm-size=1g` là bắt buộc: Chromium cần nhiều bộ nhớ chia sẻ hơn mức 64 MB mặc định.
- Tiến trình chạy từ thư mục FE để Tailwind tìm thấy `tailwind.config.ts`.
- `remotion` của dịch vụ được ghim cùng phiên bản với FE (4.0.549); nâng FE thì nâng cả ở đây.

## Cấu hình (.env)

| Biến | Mặc định | Ghi chú |
|---|---|---|
| `PORT` | `4000` | |
| `RENDER_SERVICE_KEY` | *(rỗng)* | Phải trùng `RENDER_SERVICE_KEY` trong `STEMotion_BE/.env`. Rỗng = tắt auth, chỉ dùng khi dev |
| `API_CALLBACK_URL` | `http://localhost:8080/api/v1/render/callback` | Nơi đẩy tiến độ về |
| `PUBLIC_BASE_URL` | `http://localhost:4000/videos` | Base URL của file MP4 trả về API |
| `USE_REDIS` | `false` | `true` để dùng BullMQ + Redis |
| `RENDER_CONCURRENCY` | `1` | Mỗi job chiếm một Chromium, tăng cẩn thận |

### Về queue

Đề tài yêu cầu **BullMQ + Redis** để scale worker theo chiều ngang. Service hỗ trợ
đầy đủ, bật bằng `USE_REDIS=true`.

Khi chưa có Redis, service tự chạy **queue in-process** (job xếp hàng tuần tự trong
một tiến trình) để demo được end-to-end mà không cần dựng thêm hạ tầng. Lên
production thì bắt buộc bật Redis.

Chạy Redis nhanh bằng Docker:

```bash
docker run -d --name stemotion-redis -p 6379:6379 redis:7-alpine
```

## API

### `POST /render`

Header `X-Api-Key` nếu có cấu hình key.

```json
{
  "jobId": "uuid-tu-Spring",
  "composition": "FullSTEMVideo",
  "inputProps": { "script": { "...": "STEMScript" } },
  "width": 1920,
  "height": 1080,
  "fps": 30,
  "ttsVoice": "banmai",
  "callbackUrl": "http://localhost:8080/api/v1/render/callback"
}
```

Trả `202`:

```json
{ "jobId": "...", "status": "QUEUED", "estimatedSeconds": 46 }
```

### `DELETE /render/:jobId`

Huỷ job còn trong hàng đợi. `204` nếu huỷ được, `404` nếu không tìm thấy.

### `GET /health`

### `GET /videos/:file.mp4`

Phục vụ file đã render xong.

## Callback đẩy về API

Trong lúc render, service POST về `callbackUrl`:

```json
{
  "jobId": "...",
  "status": "PROCESSING",
  "progress": 65,
  "stage": "Đang kết xuất khung hình...",
  "videoUrl": null
}
```

Khi xong: `status: "COMPLETED"`, `progress: 100`, kèm `videoUrl`.
Khi lỗi: `status: "FAILED"` kèm `errorMessage`.

Callback lỗi **không** làm hỏng job đang render — chỉ ghi log, vì video vẫn đang
được tạo và API có thể poll lại trạng thái.

## Lưu ý vận hành

- **Lần render đầu chậm** (~60-90s) vì webpack phải bundle. Các lần sau dùng lại
  bundle đã cache, nhanh hơn nhiều. Restart service sẽ xoá cache.
- **Giọng đọc:** `USE_TTS=true` thì worker sinh giọng cho từng cảnh bằng nhà cung cấp ở `TTS_PROVIDER`
  (`fpt`, `google` hoặc `vbee`) rồi ghép vào composition; `ttsVoice` của từng job chọn giọng.
  `USE_TTS=false` thì video xuất ra không có tiếng.
- **Lưu video:** `USE_MINIO=true` thì mỗi MP4 render xong được đưa lên bucket MinIO
  (`MINIO_BUCKET`, mặc định `stemotion-clips`), là nơi lưu chính. Link trả về API vẫn là
  `PUBLIC_BASE_URL/<file>.mp4` của worker: worker đọc file từ MinIO và phát lại (có Range),
  nên link không hết hạn và MinIO không cần mở ra Internet. `MINIO_DELETE_LOCAL=true` xoá
  bản trong `output/` sau khi MinIO giữ đủ dung lượng; upload lỗi thì giữ bản local và phát
  từ đó. Clip bị thu hồi chuyển sang `quarantine/` (cả trong `output/` lẫn MinIO).
  Clip render trước khi bật MinIO: `npm run backfill:videos` (chạy lại an toàn).
  Không bật MinIO thì MP4 nằm ở `output/` như trước.
- **Tệp đính kèm của nhận xét** (`.docx`, `.pdf`, ảnh, tối đa 10 MB): API gửi tới worker qua
  `PUT /attachments/<mã>.<đuôi>` kèm khoá nội bộ; worker giữ ở `attachments/` trong MinIO, hoặc
  `output/attachments/` khi không bật MinIO. Worker tắt thì nhận xét chữ vẫn gửi được, chỉ phần
  tệp báo chưa gửi được. Sao lưu `output/` thì nhớ cả thư mục này.
