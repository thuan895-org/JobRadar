# Phương án Bảo mật, Chống phá hoại, Kiểm soát Tải & Chi phí Thẻ — NewJobDay (`newjobday.com`)

> **Cập nhật:** 2026-12-13 · **Trạng thái:** ✅ **ĐÃ TRIỂN KHAI HOÀN TẤT GIAI ĐOẠN 1 & GIAI ĐOẠN 2** (commits `69a06e0`, `e2c120e` + Cloudflare Edge)
>
> **Mục tiêu cốt lõi:**
> 1. **Không bao giờ bị trừ tiền oan trên thẻ** (Cloudflare R2 & Gemini API).
> 2. **Không sập hệ thống** khi bị DDoS, bot spam hoặc traffic tăng đột biến trên Render Free (512 MB RAM / 0.1 CPU).
> 3. **Kiểm soát chặt dung lượng lưu trữ & thời gian xử lý** (Neon 0.5 GB, R2 10 GB, Resend 3.000 mail/tháng).

---

## 1. Điều tra Lỗi & Lỗ hổng (CVE) Gần đây của Công nghệ Đang dùng

### 1.1. Kết quả `npm audit`
- Chạy `npm audit` trực tiếp trên `package-lock.json` (110 gói: 31 production, 79 dev): **0 lỗ hổng** (`0 critical, 0 high, 0 moderate, 0 low`).

### 1.2. Các CVE & Lỗi nổi bật (2025–2026) liên quan đến Stack NewJobDay

| Công nghệ | Phiên bản hiện tại | Lỗi / CVE nổi bật gần đây | Tình trạng trên NewJobDay | Hành động |
| --- | --- | --- | --- | --- |
| **Node.js 22** | `v22.24.0` (Render) | • `CVE-2026-111497` (*Node2Shell*, CVSS 9.2 — Brotli OOB Write/RCE)<br>• `CVE-2026-143941` / `123863` / `123865` (HTTP/2 remote crash & memory/FD leak)<br>• `CVE-2026-143942` (TLS renegotiation) & `CVE-2026-143948` (PEM hang) | ✅ **Đã vá** ở `v22.24.0`.<br>⚠️ Node 22 sẽ **EOL tháng 4/2027**. | Nâng lên **Node 24 LTS** vào Q1/2027 (`Dockerfile`, `scan.yml`, Render, Cloudflare Pages). |
| **Vite 8** | `v8.3.8` | • `CVE-2026-140097` (CVSS 9.1 — RCE qua virtual module, ảnh hưởng ≤ `8.3.6`)<br>• `CVE-2026-53571` (Windows `server.fs.deny` bypass qua `::$DATA`) | ✅ **Đã vá** ở `8.3.8` (và chỉ dùng lúc build). | Không chạy `vite --host` trên Wi-Fi công cộng khi dev. |
| **node-postgres (`pg`)** | `^8.23.1` | Cảnh báo `sslmode=require` vs `verify-full` cho `pg v9`. | Đã ghi chú chuyển `sslmode=verify-full`. | Dùng `sslmode=verify-full` trong `DATABASE_URL` Neon. |
| **Cloudflare R2** | Standard Free (10 GB, 1M Class A, 10M Class B) | **Denial-of-Wallet:** Spam upload/xóa đốt Class A (\$4.50/1M), tải file đốt Class B (\$0.36/1M) hoặc vượt 10 GB. | ✅ **Đã khóa cứng:** Key cố định `cv/{userId}/current.pdf` (0 file mồ côi), trần **8 GB** trong code, **Budget Alert \$1** trên R2, tự xóa CV quá 1 năm. | Giám sát qua báo cáo Telegram Admin hàng tuần. |
| **Gemini API** | `gemini-3.8-flash` / `models` | **Indirect Prompt Injection** trong CV PDF & mô tả job + rủi ro đốt quota/tiền. | ✅ **Đã khóa:** Bọc `<untrusted_job>`, thêm `UNTRUSTED_DATA_RULE`, trần tổng **1.000/ngày**, **150/giờ**, tối đa **4** request song song. | Tiếp tục theo dõi mục Chi phí AI trên `admin.newjobday.com`. |
| **Resend** | Free (3.000/tháng, 100/ngày) | **Email Bombing** qua `/forgot`, `/signup`, `/resend-verification`. | ✅ **Đã khóa:** Cooldown tối đa **3 mail/giờ/email** + trần tổng **90 mail/ngày** toàn server. | Đã xác minh live (`emailEnabled: true`). |

---

## 2. Kết quả Audit Toàn bộ Repo & Trạng thái Xử lý

### Điểm đã kiểm chứng AN TOÀN từ đầu
- **IDOR (Broken Access Control):** Mọi endpoint `/api/profile/*`, `/api/feed/*`, `/api/employer/*`, `/api/admin/*` kiểm tra đúng quyền sở hữu hoặc quyền `admin`.
- **XSS:** `markdown.js` escape HTML + lọc URL `safeUrl`; `public-pages.js` escape toàn bộ biến động & `<` trong JSON-LD; frontend không dùng `dangerouslySetInnerHTML`.
- **SQL Injection:** Toàn bộ câu lệnh SQL đều dùng tham số hóa (`$1..$N`).
- **Open Redirect (`?next=`):** `safeNext` trong `router.tsx` chặn đường dẫn ngoài và `//`.

### Bảng Trạng thái Các Rủi ro P0 / P1 / P2 Đã Xử lý

| Mã | Rủi ro phát hiện | Trạng thái | Giải pháp đã triển khai |
| --- | --- | :---: | --- |
| **P0-1** | Acc chưa xác minh email vẫn dùng AI/R2 + `/api/feed/highlights` không giới hạn + thiếu cầu dao tổng AI | ✅ **Đã vá** (`69a06e0`) | Bắt buộc `email_verified` trên production (`REQUIRE_VERIFIED_EMAIL`), giới hạn Trial/Pro `150` highlights/ngày, bảng `global_usage` khóa tổng **1.000 AI/ngày & 150/giờ**, tối đa **4** AI song song. |
| **P0-2** | Upload/Download CV không giới hạn + Race Condition rò rỉ file mồ côi trên R2 vĩnh viễn | ✅ **Đã vá** (`69a06e0`) | Key R2 cố định `cv/{userId}/current.pdf`, trần cứng **`GLOBAL_CV_MAX_BYTES = 8 GB`** (trả `503`), tối đa `5` upload/ngày & `30` tải/15p, **tự xóa CV quá 1 năm hàng tuần + nhắc trước ở tháng thứ 11**. |
| **P0-3** | `BILLING_MODE` mặc định `'mock'` trên production (hở `/api/billing/mock-pay`) | ✅ **Đã vá** (`69a06e0`) | `billingMode()` mặc định `'live'` khi có `RENDER` hoặc `NODE_ENV=production` (đã xác minh live: `"billingMode":"live"`) + thêm rate limit cho `mock-pay`. |
| **P1-4** | Rủi ro tràn RAM 512 MB (`scoreCache` 1.5M object, `feed()` thiếu `LIMIT`, `exportUserData` chiếm trọn pool DB) | ✅ **Đã vá** (`69a06e0`) | Giảm `SCORE_CACHE_USERS=60`, `SCORE_CACHE_PER_USER=1500`, `DESC_CACHE_MAX=2000`; `LIMIT 2000` cho `feed()`/`warmFeed()`; `exportUserData` chạy tuần tự + giới hạn 3 lần/giờ. |
| **P1-5** | Email Bombing đốt sạch hạn mức 100 mail/ngày của Resend | ✅ **Đã vá** (`69a06e0`) | Giới hạn `3` mail/giờ/email trên `/forgot` & `/resend-verification` + trần tổng `GLOBAL_EMAIL_MAX_PER_DAY = 90`. |
| **P1-6** | Prompt Injection trong mô tả job & CV PDF đầu độc `ai_highlights` | ✅ **Đã vá** (`69a06e0`) | Bọc `<untrusted_job>` và bổ sung `UNTRUSTED_DATA_RULE` vào system prompt của mọi lệnh gọi Gemini. |
| **P1-7** | Thiếu HTTP timeouts (Slowloris), `gzipSync` chặn event loop, `apply-kit` đua song song | ✅ **Đã vá** (`69a06e0`) | Đặt `headersTimeout=15s`, `requestTimeout=60s`, `keepAliveTimeout=65s`, body-read timeout `15s/25s`; nén `gzip` bất đồng bộ cho payload ≥ 16 KB; chặn trùng `kitInflight`. |
| **P1-8** | CSP chưa tách `/admin` & `_headers` còn rộng `connect-src https:` | ✅ **Đã vá** (`69a06e0`) | Tách `ADMIN_CSP` (bỏ AdSense), siết `_headers` trên Cloudflare Pages về đúng `https://api.newjobday.com` (đã xác minh live). |
| **P2-9..15** | `TRUST_PROXY_HOPS` sau CF+Render, `?key=` trên cron, admin lockout, `failures` map không trần, thiếu `"` ở Telegram `esc()`, GH Actions permissions, `worker.js` body cancel, auto-prune DB | ✅ **Đã vá** (`69a06e0`) | Thêm `TRUST_CLOUDFLARE=1` (`CF-Connecting-IP`), bỏ `GET`/`?key=` trên `/api/cron/scan` (chỉ `POST` + `Bearer`), khóa login theo `${ip}:${email}`, thay `failures` bằng bounded `limiter`, thêm `&quot;` cho Telegram, `permissions: { contents: read }`, `res.body?.cancel()`, `pruneMaintenance` dọn `jobs` > 45 ngày + `POST /api/cron/cleanup`. |

---

## 3. Kiến trúc Phòng vệ 4 Lớp Đang Hoạt động

```mermaid
flowchart TB
  Attacker["Bot / Kẻ phá hoại / Traffic đột biến"]

  subgraph L1["Lớp 1 — Cloudflare Edge (0đ — ĐÃ BẬT)"]
    WAF["WAF Rate Limit Rule (/api/auth/*: 10 req/10s)"]
    Bot["Bot Fight Mode"]
    Cache["Cache Rule (/, /blog*, /viec-lam/*, /sitemap.xml — 2h)"]
  end

  subgraph L2["Lớp 2 — Node.js API Hardening (Render 512 MB — ĐÃ DEPLOY)"]
    Timeout["HTTP Timeouts + Async Gzip + Global Limiter (CF-Connecting-IP)"]
    Gate["Bắt buộc emailVerified cho R2 & AI + Concurrency Cap (AI<=4)"]
    Caps["Trần cứng toàn hệ thống: R2 <= 8GB · AI <= 1000/ngày · Email <= 90/ngày"]
    AI["Prompt Injection Delimiters + BILLING_MODE=live"]
  end

  subgraph L3["Lớp 3 — Dữ liệu & Tự dọn dẹp (ĐÃ DEPLOY)"]
    R2Key["R2 Key cố định cv/{userId}/current.pdf (0 file mồ côi)"]
    Prune["Weekly Cleanup (Chủ Nhật 10h VN): Xóa CV > 365 ngày + Dọn DB > 45 ngày"]
  end

  subgraph L4["Lớp 4 — Khóa tài chính & Giám sát (ĐÃ BẬT)"]
    Budget["Cloudflare R2 Budget Alert ($1)"]
    Alert["Telegram Admin tự báo khi xóa CV hoặc R2 >= 75%"]
  end

  Attacker --> WAF --> Bot --> Cache --> Timeout --> Gate --> Caps --> R2Key
  Caps --> AI
  Prune --> L4
```

---

## 4. Hạng mục Nâng cấp Trung hạn (Giai đoạn 3 — Tùy chọn khi tăng trưởng)
1. **Cloudflare Turnstile (CAPTCHA 0đ):** Gắn vào form Đăng ký & Quên mật khẩu nếu thấy bot tạo tài khoản tăng cao.
2. **Nâng cấp Node.js 22 → Node.js 24 LTS:** Thực hiện trước **tháng 4/2027** (trước khi Node 22 EOL).
3. **Chỉ mục `pg_trgm` GIN trên Postgres:** Bổ sung khi bảng `jobs` vượt 20.000 dòng để tìm kiếm `?q=` luôn nhanh dưới 20 ms.
4. **Thanh toán VietQR tự động (SePay / Casso):** Tích hợp webhook tự cộng ngày Pro khi có nhiều khách hàng trả phí.
