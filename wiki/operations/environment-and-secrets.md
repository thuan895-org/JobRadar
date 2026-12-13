# Bảng Biến Môi trường & Secrets — NewJobDay (`newjobday.com`)

> **Quy tắc bảo mật:** Không bao giờ commit giá trị secret thật vào git (`.env`, `server/.env`, `profile.md` đã nằm trong `.gitignore`). Tài liệu này chỉ lưu **tên biến** và **giá trị mẫu / vai trò** để tra cứu nhanh khi vận hành hoặc chuyển server.

---

## 1. Render Web Service (`api.newjobday.com` & `newjobday.com`)

| Nhóm | Tên biến | Giá trị Production / Ghi chú |
| --- | --- | --- |
| **Runtime & URLs** | `NODE_VERSION` | `22` *(Nâng lên `24` trước tháng 4/2027)* |
| | `PUBLIC_URL` | `https://api.newjobday.com` |
| | `CLIENT_URL` | `https://app.newjobday.com` |
| | `ADMIN_URL` | `https://admin.newjobday.com` |
| | `SITE_URL` | `https://newjobday.com` |
| **Bảo mật & Proxy** | `ALLOWED_ORIGINS` | `https://app.newjobday.com,https://admin.newjobday.com` |
| | `COOKIE_DOMAIN` | `.newjobday.com` |
| | `TRUST_CLOUDFLARE` | `1` *(Đọc IP thật từ `CF-Connecting-IP`)* |
| | `APP_PASSWORD` | Mật khẩu trang `/classic` (≥ 8 ký tự) |
| | `SESSION_SECRET` | Chuỗi random 64 hex ký tự |
| | `CRON_SECRET` | Chuỗi random 64 hex ký tự *(khớp với GitHub Actions)* |
| | `ADMIN_EMAILS` | Danh sách email Admin (phân tách bằng dấu phẩy) |
| **Database & R2** | `DATABASE_URL` | Neon pooled connection string *(khuyên dùng `sslmode=verify-full`)* |
| | `R2_ENDPOINT` | `https://<ACCOUNT_ID>.r2.cloudflarestorage.com` *(không có tên bucket)* |
| | `R2_BUCKET` | `newjobday-cv` |
| | `R2_ACCESS_KEY_ID` | Access Key của token `newjobday-cv-rw` |
| | `R2_SECRET_ACCESS_KEY` | Secret Key của token `newjobday-cv-rw` |
| **AI, Email, OAuth** | `GEMINI_API_KEY` | API Key từ Google AI Studio |
| | `RESEND_API_KEY` | `re_...` từ Resend |
| | `EMAIL_FROM` | `NewJobDay <noreply@newjobday.com>` |
| | `GOOGLE_CLIENT_ID` | OAuth 2.0 Client ID (`NewJobDay web`) |
| | `GOOGLE_CLIENT_SECRET` | OAuth 2.0 Client Secret |
| **Telegram & Scanner** | `TELEGRAM_BOT_TOKEN` | Token từ `@BotFather` |
| | `TELEGRAM_CHAT_ID` | Chat ID Admin nhận cảnh báo & thông báo |
| | `TELEGRAM_CHANNEL_ID` | *(Tùy chọn)* `@newjobday_vn` khi lập channel công khai |
| | `TELEGRAM_CHANNEL_URL` | *(Tùy chọn)* `https://t.me/newjobday_vn` |
| | `DISABLE_IN_PROCESS_SCAN` | `1` *(Quét job do GitHub Actions chạy riêng)* |
| | `LEGACY_AI_SCORE` | `off` |
| **Pháp lý & Thanh toán** | `LEGAL_OPERATOR` | `NewJobDay` |
| | `CONTACT_EMAIL` | `contact@newjobday.com` |
| | `BILLING_MODE` | Mặc định tự là `live` trên Render *(chỉ điền `BANK_NAME`, `BANK_ACCOUNT`, `BANK_HOLDER`, `BANK_BIN` khi mở thu phí VietQR)* |
| **Trần bảo vệ (tùy chọn)** | `GLOBAL_CV_MAX_BYTES` | Mặc định `8589934592` (8 GB) |
| | `GLOBAL_AI_MAX_PER_DAY` | Mặc định `1000` |
| | `GLOBAL_AI_MAX_PER_HOUR` | Mặc định `150` |
| | `AI_MAX_CONCURRENT` | Mặc định `4` |
| | `GLOBAL_EMAIL_MAX_PER_DAY` | Mặc định `90` |
| | `REQUIRE_VERIFIED_EMAIL` | Mặc định tự bật (`1`) trên Render/production |

---

## 2. Cloudflare Pages

### Project `newjobday-client` (`app.newjobday.com`)
- **Build command:** `npm run build:client` · **Output:** `frontend/client/dist`
- **Biến môi trường:**
  - `NODE_VERSION` = `22`
  - `VITE_BASE` = `/`
  - `VITE_API_BASE` = `https://api.newjobday.com`
  - `VITE_SITE_URL` = `https://newjobday.com`
  - `VITE_ADMIN_URL` = `https://admin.newjobday.com`

### Project `newjobday-admin` (`admin.newjobday.com`)
- **Build command:** `npm run build:admin` · **Output:** `frontend/admin/dist`
- **Biến môi trường:**
  - `NODE_VERSION` = `22`
  - `VITE_BASE` = `/`
  - `VITE_API_BASE` = `https://api.newjobday.com`
  - `VITE_CLIENT_URL` = `https://app.newjobday.com`

---

## 3. Cloudflare Keep-Alive Worker (`newjobday-keepalive`)
- **Variable (Production):** `API_URL` = `https://api.newjobday.com`
- **Cron Trigger:** Mỗi `10` phút (`*/10 * * * *`)

---

## 4. GitHub Actions Secrets (`thuan895-org/JobRadar`)
Dùng cho **NewJobDay Scanner** (`scan.yml`) và **NewJobDay Weekly Cleanup** (`weekly-cleanup.yml`):

| Secret | Bắt buộc cho | Giá trị |
| --- | --- | --- |
| `DATABASE_URL` | `scan.yml` | Connection string Neon |
| `GEMINI_API_KEY` | `scan.yml` | API Key Gemini |
| `TELEGRAM_BOT_TOKEN` | `scan.yml` | Bot token |
| `TELEGRAM_CHAT_ID` | `scan.yml` | Chat ID Admin |
| `PUBLIC_URL` | `scan.yml`, `weekly-cleanup.yml` | `https://api.newjobday.com` |
| `CLIENT_URL` | `scan.yml` | `https://app.newjobday.com` |
| `SITE_URL` | `scan.yml` | `https://newjobday.com` |
| `CRON_SECRET` | `weekly-cleanup.yml` | Khớp `CRON_SECRET` trên Render |
| `TELEGRAM_CHANNEL_ID` / `_URL` | *(Tùy chọn)* `scan.yml` | Khi lập channel Telegram công khai |
