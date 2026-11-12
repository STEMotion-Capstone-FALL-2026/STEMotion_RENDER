# Báo cáo Triển khai RF-05: Gỡ bỏ đường TTS miễn phí không khai báo trong Worker Render

Ngày: 2026-11-13
Nhánh thực hiện: `fix/rf05-remove-free-google-tts`
Commit triển khai: `9815337` (`fix(tts): remove the undeclared free Google TTS path (RF-05)`)
Trạng thái: Hoàn thành, 36/36 test PASS, build clean.

---

## 1. Kiểm kê (Bước 1)

1. **`synthesizeWithFreeGoogle`:**
   - `src/tts.ts:98`: Định nghĩa hàm gọi `google-tts-api.getAllAudioBase64` tới endpoint translate của Google mà không dùng API key.
   - `src/tts.ts:127`: Khai báo trong `defaultProviders.free`.
   - `src/server.ts:10`: Import dư thừa, không còn sử dụng trực tiếp trong endpoint nào (các route `/tts-preview` và render queue đã chuyển sang dùng `synthesizeSingleText`).
2. **`providers.free` & `NarrationProviders.free`:**
   - `src/tts.ts:120`: Khai báo kiểu `free: (text: string, outPath: string) => Promise<number | null>`.
   - `src/tts.ts:147`: Nhánh `case 'free'` gọi `providers.free(text, outPath)`.
   - `src/ttsDispatch.test.ts:18, 46, 77, 81, 84`: Các fixture và mock truyền `free`.
   - `src/vbeeNarration.test.ts:115`: Provider mock `free: fail`.
3. **Chuỗi `'free'` và `'google-free'`:**
   - `src/tts.ts:30`: `'google-free'` nằm trong union kiểu `NarrationTrack['provider']`.
   - `src/tts.ts:146-147`: Nhánh `case 'free'` trả về `provider: 'google-free'`.
   - `src/config.ts:105`: Ghi chú về fallback.
   - `src/ttsDispatch.test.ts:36, 46, 55, 72`: Test case kiểm thử dispatcher cho provider `'free'`.
   - `docs/HOME_HOSTING.md:95`: Hướng dẫn cấu hình `TTS_PROVIDER=free`.
4. **Dependency `google-tts-api`:**
   - `package.json:25`: `"google-tts-api": "^2.0.2"`.
   - `package.json:41`: Override cho axios `0.33.0`.
   - `package-lock.json`: Khóa phiên bản và transitive dependencies.
   - `docs/DEPENDENCY_REMEDIATION_2026-10-10.md:3`: Tài liệu remediation cũ.
5. **Endpoint trong `src/server.ts`:**
   - `GET /tts-preview?text=...`: Sử dụng `synthesizeSingleText` dựa trên provider đang cấu hình (`fpt`, `google`, `vbee`), cache file mp3 cục bộ. Khi TTS tắt hoặc gặp lỗi, trả về 500 kèm thông báo lỗi rõ ràng, tuyệt đối không âm thầm gọi ra dịch vụ ngoài không khai báo.

---

## 2. Các thay đổi đã thực hiện (Bước 2, 3, 4, 6)

1. **Gỡ bỏ code và kiểu dữ liệu:**
   - Đã xóa hàm `synthesizeWithFreeGoogle` và import `googleTTS` trong `src/tts.ts`.
   - Loại bỏ `free` khỏi interface `NarrationProviders` và object `defaultProviders`.
   - Loại bỏ `'google-free'` khỏi kiểu `NarrationTrack['provider']`.
   - Loại bỏ import `synthesizeWithFreeGoogle` trong `src/server.ts`.
2. **Xử lý cấu hình `TTS_PROVIDER=free` (Fail-Fast):**
   - Thêm hàm `validateTtsProvider` trong `src/config.ts`.
   - Khi khởi động worker (`src/server.ts`), gọi `validateTtsProvider(config.tts.provider)` ngay trước khi lắng nghe cổng. Nếu `TTS_PROVIDER=free`, worker dừng ngay với lỗi rõ ràng: `"free provider removed, use fpt|google|vbee|none"`.
   - Trong `src/tts.ts`, hàm `synthesizeSingleText` có nhánh `case 'free'` ném lỗi `"free provider removed, use fpt|google|vbee|none"` để ngăn chặn bất kỳ luồng runtime nào cố gắng kích hoạt provider này.
3. **Gỡ bỏ dependency:**
   - Đã chạy `npm uninstall google-tts-api` để xóa package và cập nhật `package-lock.json`.
   - Đã xóa override `google-tts-api` trong `package.json`.
4. **Cập nhật tài liệu:**
   - Cập nhật `docs/HOME_HOSTING.md:95` ghi rõ các provider hợp lệ (`fpt`, `google`, `vbee`) và thông báo đường TTS miễn phí đã bị gỡ theo RF-05.
   - Cập nhật `docs/DEPENDENCY_REMEDIATION_2026-10-10.md`.

---

## 3. Cập nhật và bổ sung kiểm thử (Bước 5)

1. **`src/ttsDispatch.test.ts`:**
   - Gỡ bỏ test case `'free'` trong bài test dispatch provider.
   - Thêm test `TTS_PROVIDER=free produces a clear configuration error and rejects dispatch without external calls` kiểm chứng cả `validateTtsProvider('free')` và `synthesizeSingleText` đều ném lỗi `"free provider removed, use fpt|google|vbee|none"`.
2. **`src/server.test.ts`:**
   - Thêm test case `worker fails fast on startup when TTS_PROVIDER=free` kiểm tra tiến trình worker thật khởi động với `TTS_PROVIDER=free` thoát ngay lập tức với mã lỗi khác 0 và stderr chứa thông báo cấu hình lỗi.
3. **`src/vbeeNarration.test.ts`:**
   - Loại bỏ thuộc tính `free: fail` khỏi mock providers để khớp với interface mới.

---

## 4. Kết quả Tự kiểm tra (Verification)

1. **`npm test`:**
   - 36 tests run, 36 passed, 0 failed, 0 skipped.
2. **`npm run build`:**
   - `tsc --noEmit` hoàn thành sạch sẽ, 0 lỗi kiểu dữ liệu.
3. **`npm ci`:**
   - Cài đặt dependency sạch sẽ theo `package-lock.json`.
4. **Lệnh grep kiểm tra sạch từ khóa cấm:**
   - `grep -rn 'google-tts-api\|synthesizeWithFreeGoogle\|google-free' src package.json docs .env.example deploy` -> Không còn bất kỳ kết quả nào (ngoại trừ file báo cáo này).
5. **Git Push URL:**
   - `git config --get remote.origin.pushurl` = `DISABLED`.

---

## 5. Nội dung cập nhật hồ sơ SDD 1.3

> **SDD 1.3 Update:**
> "Worker chỉ dùng các dịch vụ TTS đã khai báo: FPT.AI, Google Cloud TTS, Vbee; đường TTS miễn phí đã gỡ ở commit 9815337."

---

## 6. Blocker

Blocker: none.
