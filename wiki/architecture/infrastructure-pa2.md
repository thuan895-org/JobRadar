# Hạ tầng PA2 Cloud-Agnostic — NewJobDay (`newjobday.com`)

> **Trạng thái:** ✅ **ĐÃ TRIỂN KHAI LIVE 100%** (2026-12-13) · **Chi phí vận hành hiện tại:** **0đ/tháng** (chỉ tốn phí mua tên miền `newjobday.com` trên Spaceship).

---

## 1. Bản đồ Subdomain & DNS (Cloudflare DNS — Full Setup)

Registrar: **Spaceship** → Nameservers trỏ về Cloudflare (`dina.ns.cloudflare.com`, `ernest.ns.cloudflare.com`), DNSSEC tắt tại Spaceship, SSL/TLS mode trên Cloudflare: **Full (strict)**.

| Domain / Subdomain | Loại | Giá trị đích | Proxy | Vai trò |
| --- | :---: | --- | :---: | --- |
| `newjobday.com` | `A` | `216.24.57.1` (Render) | ☁️ Cam (Proxied) | Landing, `/blog`, `/viec-lam/*`, `/sitemap.xml` (SSR + Edge Cache) |
| `www.newjobday.com` | `CNAME` | `jobradar-irur.onrender.com` | ☁️ Cam (Proxied) | Redirect về `newjobday.com` |
| `api.newjobday.com` | `CNAME` | `jobradar-irur.onrender.com` | ☁️ Cam (Proxied) | Backend Node.js 22 REST API (Render Free) |
| `app.newjobday.com` | `CNAME` | `newjobday-client.pages.dev` | ☁️ Cam (Proxied) | Client SPA trên Cloudflare Pages (Edge VN) |
| `admin.newjobday.com` | `CNAME` | `newjobday-admin.pages.dev` | ☁️ Cam (Proxied) | Admin SPA trên Cloudflare Pages (Edge VN) |
| Bản ghi Email Resend | `TXT`/`MX` | SPF / DKIM / MX (`send`) | ☁️ Xám (DNS only) | Xác thực gửi mail `noreply@newjobday.com` (Verified) |

> **Lợi ích cùng root domain:** `app.`, `admin.`, `api.` và `newjobday.com` là **same-site**, nên cookie `HttpOnly; Secure; SameSite=Lax; Domain=.newjobday.com` hoạt động ổn định trên mọi trình duyệt kể cả Safari/iOS/Brave.

---

## 2. Cấu hình Từng Thành phần Hạ tầng

### A. Frontend — Cloudflare Pages (0đ, băng thông không giới hạn)
2 project nối cùng repo `thuan895-org/JobRadar` (nhánh `main`), kèm file `_headers` siết chặt CSP:
- **`newjobday-client` (`app.newjobday.com`):** Build `npm run build:client` → output `frontend/client/dist`.
- **`newjobday-admin` (`admin.newjobday.com`):** Build `npm run build:admin` → output `frontend/admin/dist`.

### B. Backend API + SSR — Render Free (Docker-ready qua `Dockerfile`)
- Runtime: Node.js `v22.24.0` (`NODE_VERSION=22`), Start: `npm start`, Health check: `/healthz`.
- Đã bật `DISABLE_IN_PROCESS_SCAN=1` (web server chỉ tập trung phục vụ người dùng & SEO, không gánh tác vụ quét nền).
- Đã bật `TRUST_CLOUDFLARE=1` để đọc đúng IP thật từ `CF-Connecting-IP`.

### C. Lưu trữ Dữ liệu — Neon Postgres & Cloudflare R2
- **Neon PostgreSQL (Free 0.5 GB):** Lưu users, profiles, jobs, user_jobs, blog posts, job_posts, applications, quotas (`daily_usage`, `global_usage`).
- **Cloudflare R2 (`newjobday-cv`, vùng APAC, Standard, Free 10 GB):**
  - Token quyền tối thiểu (`newjobday-cv-rw`: *Object Read & Write* riêng bucket `newjobday-cv`).
  - Đã bật **Budget Alert \$1** trên R2 Billing Dashboard.
  - Code giới hạn trần cứng **8 GB** (`GLOBAL_CV_MAX_BYTES`) + key cố định `cv/{userId}/current.pdf` (0 file mồ côi) + tự xóa CV quá 1 năm.

### D. Email & Xác thực
- **Resend (Free 3.000 mail/tháng):** Domain `newjobday.com` (vùng Tokyo `ap-northeast-1`) đã **Verified**, gửi từ `NewJobDay <noreply@newjobday.com>`, trần code 90 mail/ngày.
- **Google OAuth 2.0:** Redirect URI `https://api.newjobday.com/api/auth/google/callback`, Branding hiển thị `NewJobDay`.

### E. Tự động hóa Nền (0đ)
1. **Cloudflare Keep-Alive Worker (`newjobday-keepalive`):** Cron `*/10 * * * *` (mỗi 10 phút) ping `GET https://api.newjobday.com/healthz` giữ ấm Render Free 24/7.
2. **GitHub Actions Scanner ([.github/workflows/scan.yml](../../.github/workflows/scan.yml)):** Chạy phút 15 mỗi giờ (`15 * * * *`) thực thi `npm run fetch` (cào 6 nguồn, chấm Gemini, gửi Telegram).
3. **GitHub Actions Weekly Cleanup ([.github/workflows/weekly-cleanup.yml](../../.github/workflows/weekly-cleanup.yml)):** Chạy mỗi Chủ Nhật 03:00 UTC (10:00 sáng VN) gọi `POST https://api.newjobday.com/api/cron/cleanup` xóa CV quá 1 năm (R2 + Postgres), dọn DB và báo cáo Telegram Admin.

### F. Lớp Phòng vệ & Tăng tốc Cloudflare Edge (0đ)
- **Bot Fight Mode:** Đã bật (`Security → Bots`).
- **WAF Rate Limiting Rule (`Limit Auth API`):** `URI Path starts with /api/auth/` vượt **10 requests / 10 giây** → **Block 10 giây**.
- **Cache Rule (`Cache Public SSR`):** Cache Edge cho `newjobday.com/` + `/blog*` + `/viec-lam/*` + `/sitemap.xml` khi không có cookie `njd_user` (Ignore cache-control header, Edge TTL `2 hours`).

---

## 3. Lộ trình Scale (Không sửa 1 dòng code)

| Quy mô | Hạ tầng | Chi phí ước tính | Thao tác chuyển đổi |
| --- | --- | :---: | --- |
| **0 → 500 user** | Cloudflare Pages + R2 + Worker + Render Free + Neon Free + GH Actions | **0đ/tháng** | Trạng thái đang chạy live hiện tại |
| **500 → 10.000 user** | Giữ nguyên Cloudflare Pages + R2 + Neon; chuyển `api.` từ Render Free sang **VPS Singapore/VN** hoặc **Fly.io `sin`** chạy [Dockerfile](../../Dockerfile) | **~\$5–7/tháng** | Build & run Docker trên VPS + đổi 1 dòng DNS `api.` trên Cloudflare (latency VN ~35 ms) |
| **10.000+ user** | Nhiều instance API sau Cloudflare Load Balancer + Neon Scale + Worker Scanner container | **\$25+/tháng** | Scale nhiều replica từ cùng Docker image + Redis cache nếu cần |
