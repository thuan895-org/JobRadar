# Hướng dẫn Triển khai Hạ tầng PA2 (Cloud-Agnostic, 0đ khởi đầu)

Tài liệu này hướng dẫn từng bước tách biệt **Frontend (Cloudflare Pages)**, **Backend API (Render Free / Docker VPS)**, **Object Storage (Cloudflare R2)**, **Database (Neon Postgres)**, **Background Scanner (GitHub Actions)** và **Keep-Alive Worker (Cloudflare Workers)** trên **1 root domain duy nhất** (ví dụ `yourdomain.com`).

---

## 1. Bản đồ Subdomain & DNS (Cloudflare DNS — 0đ)

Sau khi mua domain (khuyên dùng Cloudflare Registrar hoặc trỏ Nameserver về Cloudflare DNS miễn phí):

| Subdomain | Loại bản ghi | Giá trị | Proxy (Đám mây) | Mục đích |
| --- | --- | --- | :---: | --- |
| `app.yourdomain.com` | CNAME (tự tạo khi gắn Custom Domain trên Cloudflare Pages) | `<client-project>.pages.dev` | Bật (Cam) | Client SPA (Edge VN) |
| `admin.yourdomain.com` | CNAME (tự tạo khi gắn Custom Domain trên Cloudflare Pages) | `<admin-project>.pages.dev` | Bật (Cam) | Admin SPA (Edge VN) |
| `api.yourdomain.com` | CNAME (theo hướng dẫn Custom Domain của Render/VPS) | `<service>.onrender.com` | Tắt (Xám) lúc xác minh TLS, sau bật Cam (SSL Full Strict) | Backend REST API |
| `yourdomain.com` | CNAME / A (theo Render Custom Domain) | `<service>.onrender.com` | Bật (Cam) | Landing, `/blog`, `/viec-lam/*` (SSR SEO + AdSense) |

> **Quan trọng:** Vì `app.`, `admin.`, `api.` và root domain dùng chung 1 root domain (`yourdomain.com`), trình duyệt xem tất cả là **same-site**. Cookie phiên `HttpOnly; SameSite=Lax; Secure; Domain=.yourdomain.com` hoạt động ổn định trên cả Safari/iOS/Brave mà không bị chặn third-party cookie.

---

## 2. Triển khai Backend API (`api.yourdomain.com` & `yourdomain.com`)

Trên **Render** (hoặc bất kỳ VPS/Fly.io/Railway nào chạy [Dockerfile](../Dockerfile)):
1. Thêm 2 Custom Domain: `api.yourdomain.com` và `yourdomain.com`.
2. Cấu hình các biến môi trường sau trong **Render → Environment**:

```env
# Địa chỉ các tầng (thay yourdomain.com bằng domain thật của bạn)
PUBLIC_URL=https://api.yourdomain.com
CLIENT_URL=https://app.yourdomain.com
ADMIN_URL=https://admin.yourdomain.com
SITE_URL=https://yourdomain.com

# Bảo mật CORS & Cookie dùng chung subdomain
ALLOWED_ORIGINS=https://app.yourdomain.com,https://admin.yourdomain.com
COOKIE_DOMAIN=.yourdomain.com

# Tắt quét job trong tiến trình web khi đã bật GitHub Actions Scanner (Bước 6)
DISABLE_IN_PROCESS_SCAN=1
LEGACY_AI_SCORE=off
```

---

## 3. Triển khai Frontend lên Cloudflare Pages (0đ, băng thông không giới hạn)

Tạo **2 project Cloudflare Pages** kết nối cùng 1 repo GitHub:

### Project 1: Client (`app.yourdomain.com`)
- **Build command:** `npm run build:client`
- **Build output directory:** `frontend/client/dist`
- **Environment variables (Production):**
  - `NODE_VERSION` = `22`
  - `VITE_BASE` = `/`
  - `VITE_API_BASE` = `https://api.yourdomain.com`
  - `VITE_SITE_URL` = `https://yourdomain.com`
  - `VITE_ADMIN_URL` = `https://admin.yourdomain.com`
- Gắn Custom Domain: `app.yourdomain.com`.

### Project 2: Admin (`admin.yourdomain.com`)
- **Build command:** `npm run build:admin`
- **Build output directory:** `frontend/admin/dist`
- **Environment variables (Production):**
  - `NODE_VERSION` = `22`
  - `VITE_BASE` = `/`
  - `VITE_API_BASE` = `https://api.yourdomain.com`
  - `VITE_CLIENT_URL` = `https://app.yourdomain.com`
- Gắn Custom Domain: `admin.yourdomain.com`.

---

## 4. Bật Cloudflare R2 lưu CV PDF (0đ tới 10 GB)

Code SigV4 R2 đã có sẵn trong [server/src/storage.js](../server/src/storage.js).
1. Vào **Cloudflare Dashboard → R2 → Create bucket** (ví dụ tên `newjobday-cv`, chọn vùng APAC).
2. Vào **Manage R2 API Tokens → Create API token** (quyền *Object Read & Write* riêng cho bucket `newjobday-cv`).
3. Thêm 4 biến vào **Render → Environment**:
   ```env
   R2_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
   R2_BUCKET=newjobday-cv
   R2_ACCESS_KEY_ID=<access-key>
   R2_SECRET_ACCESS_KEY=<secret-key>
   ```
4. Khởi động lại server và kiểm tra log khởi động hiện: `CV storage: Cloudflare R2 / S3`.

---

## 5. Bật Email hệ thống (Resend — 0đ) & Cập nhật Google OAuth

### Resend (3.000 mail/tháng miễn phí)
1. Vào **Resend → Domains → Add Domain** nhập `yourdomain.com`, thêm các bản ghi DNS (SPF/DKIM) vào Cloudflare DNS.
2. Tạo API Key và điền vào Render:
   ```env
   RESEND_API_KEY=re_...
   EMAIL_FROM=NewJobDay <noreply@newjobday.com>
   ```

### Google OAuth
1. Vào **Google Cloud Console → APIs & Services → Credentials → OAuth 2.0 Client**.
2. Cập nhật **Authorised redirect URIs** thành:
   ```text
   https://api.yourdomain.com/api/auth/google/callback
   ```

---

## 6. Bật Keep-Alive Worker & Independent Scanner (0đ)

### A. Chống ngủ Render bằng Cloudflare Worker Cron ([infra/cf-keepalive](../infra/cf-keepalive))
1. Sửa `API_URL` trong [infra/cf-keepalive/wrangler.toml](../infra/cf-keepalive/wrangler.toml) thành `https://api.yourdomain.com`.
2. Deploy bằng Wrangler:
   ```bash
   cd infra/cf-keepalive
   npx wrangler login
   npx wrangler deploy
   ```
   Worker sẽ tự ping `/healthz` mỗi 10 phút giúp Render Free luôn ấm (~120 ms, không còn cold-start 15–30s).

### B. Tách luồng quét job sang GitHub Actions ([.github/workflows/scan.yml](../.github/workflows/scan.yml))
1. Vào **GitHub Repo → Settings → Secrets and variables → Actions → New repository secret**.
2. Thêm các secret: `DATABASE_URL` (bắt buộc), `GEMINI_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TELEGRAM_CHANNEL_ID`, `TELEGRAM_CHANNEL_URL`, `PUBLIC_URL`, `CLIENT_URL`, `SITE_URL`.
3. Chạy thử 1 lần bằng tay tại tab **Actions → NewJobDay Scanner → Run workflow**.
4. Khi thấy chạy xanh, đặt `DISABLE_IN_PROCESS_SCAN=1` trên Render để web API dành 100% CPU & RAM phục vụ người dùng.

---

## 7. Lộ trình Scale (Không sửa 1 dòng code)

| Quy mô | Hạ tầng | Chi phí ước tính | Thao tác chuyển đổi |
| --- | --- | :---: | --- |
| **0 → 500 user** | Cloudflare Pages + R2 + Worker + Render Free + Neon Free + GH Actions | **0đ/tháng** | Trạng thái sau khi làm xong Bước 1–6 |
| **500 → 10.000 user** | Giữ nguyên Cloudflare Pages + R2 + Neon; chuyển `api.` từ Render Free sang **VPS Singapore/VN** hoặc **Fly.io `sin`** chạy [Dockerfile](../Dockerfile) | **~$5–7/tháng** | Chạy `docker build && docker run` trên VPS + đổi 1 dòng DNS `api.` trên Cloudflare (latency VN giảm xuống ~35 ms) |
| **10.000+ user** | Nhiều instance API sau Cloudflare Load Balancer + Neon Scale + tách Worker Scanner container | **$25+/tháng** | Bật nhiều replica từ cùng Docker image + thêm Redis cache nếu cần |
