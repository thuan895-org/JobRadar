# Lịch sử Chuyển giao & Các Quyết định Cốt lõi — NewJobDay (`newjobday.com`)

> **Mục đích:** Lưu giữ lịch sử các quyết định kiến trúc quan trọng (chọn tên miền `newjobday.com`, rebrand 100% từ `JobRadar`, chọn kiến trúc PA2 Cloud-Agnostic 0đ thay vì 100% Cloudflare Workers + D1) và chuỗi commit phát triển của dự án.
>
> **Cập nhật lần cuối:** 2026-12-13 (tất cả Bước A & Bước B trong tài liệu chuyển giao ban đầu đều đã hoàn thành 100% và lên live).

---

## 1. Các Quyết định Cốt lõi Đã Chốt

1. **Tên miền chính thức:** **`newjobday.com`** (mua trên Spaceship, sạch lịch sử spam/thương hiệu).
2. **Đổi thương hiệu 100% sang `NewJobDay`:**
   - Tiếng Anh: *New Job Day* (mỗi ngày một cơ hội việc làm mới).
   - Tiếng Việt: **"New job đây!"** (thân thiện, dễ nhớ, hợp bản tin sáng Telegram & SEO).
3. **Chọn Kiến trúc PA2 (Cloud-Agnostic, 0đ khởi đầu, không vendor lock-in):**
   - Tách Frontend SPA lên Cloudflare Pages (`app.newjobday.com`, `admin.newjobday.com`), giữ Backend Node.js 22 + Docker chuẩn (`api.newjobday.com` + SSR `newjobday.com`), giữ Neon PostgreSQL, dùng Cloudflare R2 cho CV PDF, Resend cho email, GitHub Actions cho Scanner & Weekly Cleanup, và Cloudflare Worker cho Keep-Alive.
   - **Lý do loại phương án 100% Cloudflare Workers Free + D1:** Workers Free giới hạn cứng 10 ms CPU / 50 subrequests (xung đột với cào job, batch Gemini AI, Telegram, `scrypt`); D1 khóa vào SQLite 10 GB và thiếu hệ sinh thái PostgreSQL (`pgvector`, ACID, full-text search).

---

## 2. Lịch sử Các Mốc Commit Chính (`main`)

| Commit | Nội dung chính |
| --- | --- |
| `fb54a42` | **Bảo mật & độ tin cậy Backend (P0 + P1):** Chặn Google OAuth pre-account takeover, giới hạn byte body, proxy-safe `clientIp` + bounded rate limiter + `checkSameOrigin` CSRF, Postgres `withTx`, batch `getJobsByIds`, live VietQR `BANK_BIN`, hoàn thiện PDPD export/delete. |
| `20f3cdb` | **Sửa lỗi & UX Frontend (P0 + P1):** VietQR thật, sửa Admin Pro expiry & `unflag`, StrictMode Verify, `?next=`, bỏ double fetch + `AbortController`, dịch lỗi tập trung, `ErrorBoundary`, menu mobile/keyboard. |
| `83647dc` | **Khả năng mở rộng (P2):** Bảng `daily_usage` bền vững, 8 DB indexes, `pruneMaintenance()`, gửi Telegram song song 5 worker, `LEGACY_AI_SCORE=off`. |
| `6dc3311` | **Nâng cấp UI/UX & WCAG 2.2 AA:** Nâng tương phản màu, `prefers-reduced-motion`, `:focus-visible`, `ThemeToggle`, `ConfirmDialog`/`PromptDialog`, `ToastProvider` + Undo, `Skeleton`/`SkipLink`, xóa sạch `confirm()`/`prompt()`/`alert()`. |
| `3247fdb` | **Cloudflare R2 Storage & Frontend Tests:** Viết AWS SigV4 client không phụ thuộc ngoài (`server/src/storage.js`) + bộ test frontend tự động `frontend/test/frontend.test.mjs`. |
| `489a70e` | **Hotfix Production Render:** Sửa lỗi `scoreCache` đẩy mất phần tử khi DB vượt 1.500 job sang `rowScores` cục bộ theo request. |
| `6617a1e` | **Tăng tốc Feed & Xóa màn hình trắng:** Gzip tự động, `warmFeed()`, SWR `localStorage` cache (`feed-cache.ts`), `AppShellSkeleton` & `FeedSkeleton`. |
| `d1b8cb2` | **Tăng tốc tải lần đầu:** Gzip + RAM cache Vite immutable assets trong `static.js`, `warmDescriptions()`, dời lượt scan đầu 15 giây sau khi boot. |
| `13fb046` | **Hạ tầng PA2 tách biệt BE–FE:** CORS whitelist (`ALLOWED_ORIGINS`), `COOKIE_DOMAIN`, tách 4 URL (`PUBLIC_URL`, `CLIENT_URL`, `ADMIN_URL`, `SITE_URL`), `DISABLE_IN_PROCESS_SCAN=1`, `_headers`, `Dockerfile`, `.github/workflows/scan.yml`, `infra/cf-keepalive/`. |
| `08400d5` | **Bước A — Rebrand 100% sang NewJobDay (`newjobday.com`):** Đổi toàn bộ UI, SEO/SSR, Email, Telegram, `@newjobday/*` workspaces, cookie/storage `njd_*`, giữ tương thích ngược tin cũ trong Neon. |
| `69a06e0` | **Hardening Bảo mật 4 Lớp & Chính sách CV 1 năm:** Khóa `BILLING_MODE` mặc định `live`, trần cứng R2 8 GB + key cố định `current.pdf`, bắt buộc `emailVerified` trên production, bảng `global_usage` khóa tổng AI & Email, giảm RAM cache, HTTP timeouts + async gzip, Prompt Injection delimiters, `ADMIN_CSP`, `TRUST_CLOUDFLARE=1`, `POST /api/cron/cleanup` + `weekly-cleanup.yml` + cảnh báo CV 11 tháng / 1 năm. |
| `e2c120e` | **UX Người dùng mới (30 Job Xem trước):** Mở khóa tối đa 30 job mới nhất nhận người Việt cho tài khoản chưa tạo hồ sơ kỹ năng, sau đó mời bổ sung kỹ năng để mở toàn bộ kho job. |
