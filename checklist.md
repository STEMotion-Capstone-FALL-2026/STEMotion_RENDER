# Checklist STEMotion_RENDER — đối chiếu đề cương (cập nhật 2026-10-14)
> Trạng thái: treo chờ họp team.


Nguồn chuẩn: `../FA26SE054_STEMOTION_AI_ASSISTED_STEM_VIDEO_PRODUCT_hungld.pdf`, trang 2–4 (GVHD Lại Đức Hùng). Đã đọc trực tiếp PDF; tài liệu 10/10 chỉ dùng làm gợi ý kiểm tra.
Ba diagram được khôi phục trực tiếp từ mxfile nhúng trong `../Diagram/DB Diagram.drawio.png`: các page `Conceptual ERD chính` (zSC5lsinmhmytekVOFV1), `Usecase Diagram chính` (_NVHilQU-TT4CWfU4AiK), `DB Diagram` (hR3o_WWvYJ1BRLBpgeb0). Đối chiếu thêm các PNG Week2 và Usecase. Không dùng bản Phase0 DRAFT thay cho diagram đã accept. PNG không có số dòng: định danh page/cell dùng cho nguồn diagram; từng mục bên dưới vẫn có evidence code file:dòng hoặc commit.
Quy ước: “Đã làm” = có implementation trong phạm vi ghi rõ, không đồng nghĩa đã nghiệm thu/production. “Chưa làm” gồm bug mở và việc chưa xác minh được; “Thiếu” là khoảng cách với PDF/diagram. Todo có thể nhắc lại khoảng cách để giao việc, không phải chức năng độc lập. Phần “Thừa” phân biệt mở rộng thực sự với chi tiết triển khai/hardening vốn phục vụ yêu cầu đã đăng ký. Không có bằng chứng duyệt chính thức các mở rộng trong các nguồn đã đọc.

Snapshot: `main` tại `37d2cde54dff6fe6292d6b1a6e936d5d47de4195`, working tree sạch trước audit. Trạng thái “chưa deploy production” dựa trên thông tin team và evidence preparation local; không truy cập cloud để khẳng định trạng thái runtime hiện tại. Không chạy render/TTS thật trong lượt này.

## ✅ Đã làm

- RD-01: Worker Node/Remotion, bundle composition từ FE cùng source và có Chromium được chuẩn bị trong Docker. Evidence: `src/config.ts:25`, `Dockerfile:17`, `Dockerfile:35`, `Dockerfile:52`.
- RD-02: Có REST enqueue/status/cancel và health; compute endpoints yêu cầu API key. Evidence: `src/server.ts:32`, `src/server.ts:41`, `src/server.ts:213`, `src/server.ts:265`.
- RD-03: Có BullMQ + Redis queue, concurrency lấy từ config, hỗ trợ chạy nhiều instance cùng queue về mặt implementation. Evidence: `src/queue.ts:23`, `src/queue.ts:30`; chưa phải bằng chứng đã scale production.
- RD-04: Có queue in-process tuần tự khi Redis tắt hoặc tạo queue lỗi; đây là fallback local, không bền vững qua restart. Evidence: `src/queue.ts:76`, `src/queue.ts:113`.
- RD-05: Job concurrency và frame concurrency là hai cấu hình riêng: default 1 job, frame concurrency null để Remotion chọn. Evidence: `src/config.ts:54`, `src/config.ts:70`, `src/renderer.ts:120`.
- RD-06: Xuất H.264/yuv420p MP4; worker validate 1920×1080/30fps. Evidence: `src/renderer.ts:100`, `src/renderer.ts:115`, `src/security.ts:25`.
- RD-07: Có callback về BE cho processing/completed/failed, gửi X-Render-Api-Key, throttle progress mỗi khoảng 5 điểm phần trăm. Evidence: `src/callback.ts:11`, `src/callback.ts:21`, `src/callback.ts:42`, `src/renderer.ts:163`, `src/renderer.ts:184`.
- RD-08: Có MinIO upload + presigned URL; khi tắt/upload lỗi mới trả local URL. Báo cáo cũ “MinIO không dùng trong code” không còn đúng cho worker này. Evidence: `src/storage.ts:51`, `src/storage.ts:61`, `src/storage.ts:65`, `src/storage.ts:82`.
- RD-09: Có FPT.AI TTS thật, validate phản hồi/audio và bounded polling; không chỉ nhận trường ttsVoice. Evidence: `src/tts.ts:31`, `src/fptNarration.ts:17`, `src/fptNarration.ts:29`, `src/fptNarration.ts:44`.
- RD-10: Có Google Cloud và free Google TTS, tạo audio theo scene. Evidence: `src/tts.ts:33`, `src/tts.ts:37`, `src/tts.ts:91`.
- RD-11: Có đồng bộ duration scene theo audio đo được + khoảng nghỉ; cập nhật visualPlan duration. Đây là scene timing, KHÔNG phải word-level caption alignment. Evidence: `src/renderer.ts:59`, `src/renderer.ts:66`.
- RD-12: Có TTS preview/sync-durations endpoint được bảo vệ shared key. Evidence: `src/server.ts:109`, `src/server.ts:168`.

## ❌ Chưa làm

- RD-13: Chưa có bằng chứng production deployment; bộ GCP chỉ chuẩn bị local, evidence ghi productionChanged=false/cloudResourcesCreated=false. Smoke cũ chỉ clip 2 giây, ttsVerified=false. Evidence: `deploy/gcp/PREPARATION_EVIDENCE.json:9`, `deploy/gcp/PREPARATION_EVIDENCE.json:31`, `deploy/gcp/README.md:5`.
- RD-14: Chưa có forced alignment Whisper/caption timestamp từng từ trong production pipeline; chỉ tính duration audio toàn scene. Evidence: `src/tts.ts:13`, `src/renderer.ts:59`, `src/types.ts:24`; tìm src/package không có Whisper implementation.
- RD-15: Không có chuỗi tự động FPT → Google Cloud → free như seed cũ: FPT enabled return trực tiếp và throw làm fail job; Google Cloud null mới rơi xuống free. Evidence: `src/tts.ts:66`, `src/tts.ts:79`, `src/tts.ts:124`.
- RD-16: Chưa có durable callback retry/outbox: HTTP non-2xx chỉ warn, network lỗi bị nuốt; comment nói BE có thể polling nhưng không đủ chứng minh recovery end-to-end. Evidence: `src/callback.ts:7`, `src/callback.ts:27`, `src/callback.ts:30`.
- RD-17: Cancel đang chạy chưa thực sự abort renderMedia: in-process chỉ xóa Set; BullMQ gọi remove có thể bị khóa khi active. Evidence: `src/queue.ts:56`, `src/queue.ts:89`, `src/queue.ts:104`, `src/renderer.ts:108`. Đây là giới hạn đọc từ code, chưa chạy race test.

## ⚠️ Thiếu so với đề cương

- RD-18: Fallback open-source viXTTS/Coqui theo PDF tr.3 chưa có; free google-tts-api là dịch vụ Google, không phải self-hosted open-source TTS engine. Evidence: `src/tts.ts:5`, `src/tts.ts:37`, `src/tts.ts:79`.
- RD-19: Queue durable/worker pool chưa là default: USE_REDIS mặc định false và concurrency 1; chưa nghiệm thu ~300 jobs/ngày (PDF tr.3). Evidence: `src/config.ts:48`, `src/config.ts:54`, `src/queue.ts:117`.
- RD-20: Retry do BE sở hữu (worker attempts=1), nhưng BE requeue cùng jobId trong khi queue giữ failed jobs; chưa đủ bằng chứng retry ba lần chạy lại được với BullMQ. Evidence: `src/queue.ts:47`, `src/queue.ts:52`, `../STEMotion_BE/src/main/java/com/stemotion/domain/production/service/RenderService.java:202`.
- RD-21: Output idempotency mới theo jobId filename/queue ID, chưa theo composition version và chưa khóa trùng ở in-process (PDF tr.3). Evidence: `src/renderer.ts:100`, `src/queue.ts:87`, `src/types.ts:8`.
- RD-22: Runtime status lưu Map trong memory, mất khi restart/không shared giữa replicas; polling không phải durable job ledger. Evidence: `src/server.ts:28`, `src/server.ts:41`; PDF tr.3 reliability/scalability.
- RD-23: Object storage còn optional và presigned URL default 7 ngày; chưa có refresh link lâu dài cho library hoặc bằng chứng encryption-at-rest. Evidence: `src/config.ts:79`, `src/config.ts:88`, `src/storage.ts:61`, `src/storage.ts:65`; PDF tr.3–4.
- RD-24: Callback chưa trả measured duration/caption data về BE, nên QA dựa script không đủ chứng minh audio/caption sync. Evidence: `src/types.ts:24`, `src/renderer.ts:163`; PDF tr.3, diagram DB scenes.captions_data.
- RD-25: Chưa có benchmark clip 60–90s dưới 5 phút trên worker pool; smoke 2s không thay thế NFR này. Evidence: `deploy/gcp/PREPARATION_EVIDENCE.json:12`, `deploy/gcp/PREPARATION_EVIDENCE.json:13`; PDF tr.3.

## ➕ Thừa so với đề cương (làm ngoài đề cương, chưa được duyệt chính thức)

- RD-26: M14 validate nghiêm 1080p30 + truyền ttsVoice là chi tiết hardening đã thêm, KHÔNG phải chức năng ngoài đề cương: output này đã đăng ký. Evidence: `src/security.ts:25`, `src/tts.ts:27`, `src/renderer.ts:41`.
- RD-27: N08 chuyển API key Google sang x-goog-api-key, không query/Bearer; là sửa transport phục vụ TTS đã đăng ký, không phải sản phẩm thừa. Evidence: `src/googleCloudNarration.ts:8`, `src/googleCloudNarration.ts:13`, `docs/TRACK2_N08_2026-10-11.md:1`.
- RD-28: M01 audit/accept-ignore thuộc BE staging, chưa instrument các cuộc gọi worker TTS; yêu cầu monitoring vốn đã có trong PDF/diagram. Không ghi worker đã có M01. Evidence: `src/tts.ts:107`; BE `5b90623:docs/TRACK2_M01_2026-10-11.md`.
- RD-29: Step 1 narrative arc và dynamic scene pacing là mở rộng ở BE/FE; worker chỉ tiêu thụ scenes và ghi đè timing theo TTS, không tự tạo narrative arc. Chưa có duyệt chính thức chính sách pacing mới. Evidence: `src/renderer.ts:37`, `src/renderer.ts:66`; BE commits `0525475`, `3c13c06`.
- RD-30: PNG frames/CRF16 và frame parallelism là tối ưu chất lượng cụ thể ngoài mô tả MP41080p chung của PDF; cần đo chi phí CPU/storage. Evidence: `src/config.ts:61`, `src/config.ts:70`, `src/renderer.ts:116`.
- RD-31: GCP Compute Engine VM e2-medium là phương án hạ tầng cụ thể khác Cloud Run/AWS EC2 được nêu; mới preparation, chưa duyệt như thay đổi chuẩn kiến trúc. Evidence: `deploy/gcp/README.md:7`, `deploy/gcp/create-vm.ps1:1`; PDF tr.4.

## 📝 Todo

- [CHỜ HỌP] RD-32: Chốt nơi chạy worker production và owner vận hành; sau quyết định mới deploy/smoke có audio thật. Lượt checklist này không deploy. Evidence: `deploy/gcp/README.md:5`, `deploy/gcp/PREPARATION_EVIDENCE.json:17`.
- [CHỜ HỌP] RD-33: Đặt Whisper forced alignment tại worker sau TTS: input audio + narration đã biết, output timestamps từng từ, phối hợp BE persist/QA và FE editor; không biến task thành STT. Evidence: `src/renderer.ts:38`, `src/renderer.ts:59`, `src/types.ts:24`.
- [CHỜ HỌP] RD-34: Chốt FPT fail job hay fallback có thông báo, Google/free/open-source policy và chi phí; cập nhật README đang nói TTS chưa tích hợp. Evidence: `src/tts.ts:66`, `src/tts.ts:79`, `README.md:146`.
- RD-35: Kiểm thử Redis retry cùng ID, cancel active, callback mất mạng và restart; bổ sung durable state/recovery theo kết quả. Evidence: `src/queue.ts:47`, `src/queue.ts:56`, `src/callback.ts:27`, `src/server.ts:28`.
- RD-36: Benchmark job concurrency riêng frame concurrency với clip 60–90s và tải ngày; lưu số liệu trước tuyên bố đạt SLA. Evidence: `src/config.ts:54`, `src/config.ts:70`, `deploy/gcp/PREPARATION_EVIDENCE.json:12`.
- [CHỜ HỌP] RD-37: Thống nhất callback duration/caption contract, usage logging cho TTS, object-storage link lifecycle và encryption-at-rest. Evidence: `src/types.ts:24`, `src/tts.ts:107`, `src/config.ts:88`, `src/storage.ts:61`.

Tự review 2026-10-14: chọn ngẫu nhiên 4 mục bằng seed 20261014 (RD-35, RD-12, RD-10, RD-31), mở lại code tại evidence để đối chiếu; kiểm tra tồn tại file/số dòng cho toàn bộ citations. Đã sửa citation callback failure của RENDER từ dòng ngoài file sang dòng 184. Chỉ audit tài liệu; không chạy lại test suite, không gọi production. Các kết quả test/smoke cũ đều được ghi là evidence có sẵn.
