# Kiến trúc Sản phẩm & Tính năng — NewJobDay

> **Cập nhật:** 2026-12-13 · **Monorepo:** npm workspaces (`@newjobday/server`, `@newjobday/shared`, `@newjobday/client`, `@newjobday/admin`)

---

## 1. Tổng quan Luồng Hoạt động

```mermaid
flowchart LR
  Sources["6 nguồn API/RSS công khai\n(Freelancer, Remotive, Remote OK,\nHimalayas, Jobicy, WWR)"] --> Scanner["GitHub Actions Scanner\n(mỗi giờ)"]
  Scanner --> PG[("Neon PostgreSQL")]
  Scanner --> Gemini["Gemini AI\n(Chấm điểm / Tóm tắt / Apply Kit)"]
  Scanner --> TG["Telegram Bot & Channel"]

  User["Người dùng / Googlebot"] --> CF["Cloudflare Edge\n(WAF + Bot Fight + Cache + Pages)"]
  CF --> Client["app.newjobday.com\n(Client SPA)"]
  CF --> Admin["admin.newjobday.com\n(Admin SPA)"]
  CF --> API["api.newjobday.com & newjobday.com\n(Node.js 22 API + SSR)"]
  API --> PG
  API --> R2["Cloudflare R2\n(CV PDF: cv/{userId}/current.pdf)"]
  API --> Resend["Resend Email\n(noreply@newjobday.com)"]
  API --> Gemini
```

---

## 2. Các Phân hệ Tính năng Chính

### A. Tài khoản, Xác thực & Pháp lý (PDPD Việt Nam)
- Đăng ký / đăng nhập bằng Email + Mật khẩu (`scrypt`) hoặc **Google OAuth 2.0 (PKCE)**.
- Cookie phiên `njd_user` (`HttpOnly; Secure; SameSite=Lax; Domain=.newjobday.com`) dùng chung mượt giữa `app.newjobday.com`, `admin.newjobday.com` và `api.newjobday.com`.
- Xác minh email qua Resend; trên production bắt buộc `email_verified = true` trước khi dùng các tính năng tốn tài nguyên (Upload CV lên R2, AI Score, AI Apply Kit).
- Hỗ trợ đầy đủ quyền dữ liệu cá nhân: xuất toàn bộ dữ liệu (`GET /api/me/export`, tối đa 3 lần/giờ) và xóa tài khoản hoàn toàn (xóa cả file CV trên R2).

### B. Danh sách Job Cá nhân hóa & Trải nghiệm 30 Job Xem trước
- Mọi người dùng dùng chung 1 kho job trong Neon Postgres; điểm từ khóa được tính động theo hồ sơ từng người và cache gọn trong RAM (`scoreCache` 60 user × 1.500 job, `descCache` 2.000 job).
- **Người dùng mới chưa chọn kỹ năng (`hasProfile === false`):**
  - Hệ thống tự động mở khóa **tối đa 30 job mới nhất nhận người Việt** (`NO_PROFILE_PREVIEW_LIMIT = 30`) thay vì ẩn hết job điểm âm.
  - Khi người dùng duyệt hết 30 job xem trước, giao diện hiện thẻ mời **Bổ sung kỹ năng ngay** (`/onboarding`, mất 2 phút) để mở khóa toàn bộ kho job và xếp job hợp nhất lên đầu.
- **Lọc & Sắp xếp:** Tab *Mới / Đã lưu / Đã nộp / Đã ẩn*, tìm kiếm từ khóa, lọc theo nguồn, công tắc *Chỉ nhận người ở VN*, SWR cache trong `localStorage` (`njd_feed_cache_v1:*`).

### C. Hồ sơ, CV PDF & Chính sách Lưu trữ CV 1 Năm
- Người dùng tạo hồ sơ bằng bảng hỏi hoặc tải **CV PDF (tối đa 2 MB)** cho Gemini phân tích tự động (có checkbox đồng ý riêng).
- CV lưu trên **Cloudflare R2** với key cố định `cv/{userId}/current.pdf` (triệt tiêu 100% file mồ côi khi upload song song) và trần cứng **8 GB** toàn hệ thống (`GLOBAL_CV_MAX_BYTES`).
- **Chính sách tự động dọn CV sau 1 năm (PDPD + chống phình R2):**
  - **Tháng thứ 11 (ngày 330–364 kể từ `cv_uploaded_at`):** Hiện thông báo nhắc trên cả trang **Hồ sơ** và **Feed** rằng CV đã khá cũ và sẽ tự xóa khi tròn 1 năm.
  - **Tròn 1 năm (≥ 365 ngày):** Workflow hàng tuần `NewJobDay Weekly Cleanup` gọi `POST /api/cron/cleanup` xóa CV khỏi R2 & Postgres, ghi `cv_expired_at`. Lần sau người dùng đăng nhập sẽ thấy lời nhắc tải CV mới (tự ẩn ngay khi tải CV mới).

### D. Trí tuệ nhân tạo (Gemini AI)
- **Tóm tắt 10 điểm chính (`/api/feed/highlights`):** Tải lười (lazy-load) khi cuộn tới job, lưu cache dùng chung cho toàn bộ người dùng. Hạn mức: Free `20` job/ngày, Trial/Pro `150` job/ngày.
- **AI Chấm điểm phù hợp & Cảnh báo lừa đảo (`/api/feed/:id/ai-score`):** Gói Trial/Pro, tối đa `200` lần/ngày.
- **AI Soạn bộ Apply (`/api/feed/:id/apply-kit`):** Viết proposal, giá bid, milestones, trả lời câu hỏi form — tối đa `40` bộ/ngày, chống gọi trùng song song.
- **Phòng vệ AI:** Cầu dao ngắt tổng (`GLOBAL_AI_MAX_PER_DAY = 1000`, `GLOBAL_AI_MAX_PER_HOUR = 150`, tối đa `4` request song song), bọc delimiter `<untrusted_job>` chống Prompt Injection.

### E. Gói Dịch vụ & Thanh toán
- Tài khoản mới nhận **Dùng thử 7 ngày**, sau đó về **Free** hoặc nâng cấp **Pro (79.000đ/tháng)**.
- `BILLING_MODE` tự động mặc định là **`live`** trên production/Render (fail-closed, không lộ `mock-pay`); hỗ trợ VietQR động khi cấu hình `BANK_BIN`, `BANK_ACCOUNT`, `BANK_HOLDER`.

### F. Tuyển dụng trực tiếp (Phase 2), Blog SEO & Quảng cáo
- Nhà tuyển dụng đăng tin tại `/employer` (tối đa 5 tin mở/chờ duyệt), Admin duyệt tại `admin.newjobday.com`. Tin được duyệt xuất hiện trong feed (nguồn `NewJobDay`, huy hiệu `✓ Đã xác minh`), có trang công khai `/viec-lam/<id>` với JSON-LD `JobPosting` và tự đóng sau 30 ngày.
- Trang chủ `/`, `/blog`, `/blog/<slug>`, `/viec-lam/<id>`, `/sitemap.xml`, `/robots.txt`, `/ads.txt` render SSR từ backend và được cache 2 giờ trên Cloudflare Edge cho khách vãng lai/Googlebot.
- Quảng cáo AdSense chỉ tải script sau khi khách bấm **Đồng ý** trên banner (`njd_ads_consent`); gói Pro không có quảng cáo.

---

## 3. Cấu trúc Mã nguồn Monorepo

```text
server/
  src/
    server.js            HTTP server, timeouts, global limiter, CSP, /api/cron/scan & /api/cron/cleanup
    http.js              Cookie, CORS, CSRF checkSameOrigin, async gzip, body timeouts, CF-Connecting-IP
    db.js                Neon Postgres pool, schema migrations, daily_usage, global_usage, pruneMaintenance
    accounts.js          scrypt password, sessions, tokens, sequential exportUserData, PDPD deleteUser
    routes-account.js    Auth, Google OAuth PKCE, forgot/reset (per-email cap), billing, admin APIs
    profiles.js          Skill catalog, R2 deterministic key, 8GB cap, cvRetentionInfo, pruneExpiredCvs
    storage.js           Zero-dependency AWS SigV4 client cho Cloudflare R2
    routes-feed.js       Feed cá nhân hóa, 30-job preview, CV upload/download caps, AI score/kit/highlights
    ai.js                Gemini client, global circuit breaker, concurrency cap, prompt injection delimiters
    email.js             Resend client + global daily email cap (90/ngày)
    telegram.js          Telegram Bot webhook & formatting
    telegram-users.js    Liên kết Telegram cá nhân, giờ nghỉ, bản tin Channel hằng ngày
    recruit.js           Đăng tin tuyển dụng, duyệt tin, ứng tuyển, quản lý ứng viên
    public-pages.js      SSR Landing, Blog, /viec-lam/*, sitemap.xml, robots.txt, ads.txt
    sources.js / run.js  Quét 6 nguồn job công khai + chấm điểm + thông báo
  test/                  13 file test backend (298 checks, dùng PGlite in-memory + mock dịch vụ ngoài)
frontend/
  shared/                Design tokens WCAG 2.2 AA (light/dark), API client, UI components
  client/                Client SPA (React + Vite 8 + Tailwind) -> app.newjobday.com
  admin/                 Admin SPA -> admin.newjobday.com
  test/                  12 bài test frontend (API, WCAG contrast, a11y guards, build verification)
infra/cf-keepalive/      Cloudflare Worker Cron giữ ấm Render mỗi 10 phút
.github/workflows/
  ci.yml                 Build + test:frontend + test backend trên mỗi push/PR
  scan.yml               NewJobDay Scanner (quét job + AI + Telegram mỗi giờ)
  weekly-cleanup.yml     NewJobDay Weekly Cleanup (mỗi Chủ Nhật 10h VN: xóa CV > 1 năm + dọn DB)
wiki/                    Toàn bộ tài liệu dự án (thư mục này)
```

---

## 4. Chạy Local & Kiểm thử

```bash
# Cài đặt & build (trên Windows PowerShell dùng npm.cmd)
npm install
npm run build

# Chạy server + dev frontend
npm start            # http://localhost:4321
npm run dev:client   # http://localhost:5173/app/
npm run dev:admin    # http://localhost:5174/admin/

# Kiểm thử tự động (không cần mạng / DB thật)
npm run test:frontend   # 12/12 tests
npm test                # 298/298 checks trên 13 file
```
