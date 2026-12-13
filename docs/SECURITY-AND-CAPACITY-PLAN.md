# Phương án Bảo mật, Chống phá hoại, Kiểm soát Tải & Chi phí Thẻ — NewJobDay (`newjobday.com`)

> **Cập nhật:** 2026-12-13 · **Phạm vi:** Toàn bộ codebase (`server/`, `frontend/`, `infra/`, `.github/`, `Dockerfile`) và hạ tầng PA2 (`newjobday.com`, `app.`, `admin.`, `api.`, Render Free, Neon Postgres, Cloudflare Pages/R2/Workers, Resend, Gemini API).
>
> **Mục tiêu cốt lõi:**
> 1. **Không bao giờ bị trừ tiền oan trên thẻ** (Cloudflare R2 & Gemini API).
> 2. **Không sập hệ thống** khi bị DDoS, bot spam hoặc traffic tăng đột biến trên Render Free (512 MB RAM / 0.1 CPU).
> 3. **Kiểm soát chặt dung lượng lưu trữ & thời gian xử lý** (Neon 0.5 GB, R2 10 GB, Resend 3.000 mail/tháng).

---

## 1. Điều tra Lỗi & Lỗ hổng (CVE) Gần đây của Công nghệ Đang dùng

### 1.1. Kết quả `npm audit` trên repo hiện tại
- Chạy `npm audit` trực tiếp trên `package-lock.json` (110 gói: 31 production, 79 dev): **0 lỗ hổng** (`0 critical, 0 high, 0 moderate, 0 low`).

### 1.2. Các CVE & Lỗi nổi bật gần đây (2025–2026) liên quan đến Stack NewJobDay

| Công nghệ | Phiên bản hiện tại | Lỗi / CVE nổi bật gần đây | Tình trạng trên NewJobDay | Hành động cần làm |
| --- | --- | --- | --- | --- |
| **Node.js 22** | `v22.24.0` (Render) | • `CVE-2026-111497` (*Node2Shell*, CVSS 9.2 — Brotli OOB Write/RCE)<br>• `CVE-2026-143941` / `123863` / `123865` (HTTP/2 remote crash & memory/FD leak)<br>• `CVE-2026-143942` (TLS renegotiation bypass) & `CVE-2026-143948` (PEM hang) | **Đã vá** ở `v22.24.0`.<br>⚠️ **Lưu ý:** Node 22 sẽ **EOL vào tháng 4/2027** (còn ~4 tháng). | Lên kế hoạch nâng lên **Node 24 LTS** vào Q1/2027 (trong `Dockerfile`, `scan.yml`, Render & Cloudflare Pages). |
| **Vite 8** | `v8.3.8` | • `CVE-2026-140097` (CVSS 9.1 — RCE & đọc `.env` qua virtual module, ảnh hưởng tới `8.3.6`)<br>• `CVE-2026-53571` (Windows `server.fs.deny` bypass qua `::$DATA`) | **Đã vá** ở `8.3.8` (và chỉ chạy lúc build, không chạy dev server trên production). | Không bao giờ chạy `vite --host` trên Wi-Fi công cộng khi dev trên máy Windows. |
| **node-postgres (`pg`)** | `^8.23.1` | Cảnh báo bảo mật `sslmode=require` vs `verify-full`: sang `pg v9`, `sslmode=require` sẽ theo chuẩn libpq (không kiểm tra chứng chỉ → nguy cơ MitM nếu không đặt `verify-full`). | Đang hiện warning trong log Render. | Đổi tham số trong `DATABASE_URL` sang `sslmode=verify-full` (Neon hỗ trợ sẵn). |
| **Cloudflare R2** | Gói Free (10 GB, 1M Class A, 10M Class B) | **Denial-of-Wallet (Billing Attack):** Bot spam upload/xóa đốt Class A (\$4.50/1M) hoặc spam tải file đốt Class B (\$0.36/1M) hoặc làm đầy quá 10 GB. R2 *Infrequent Access* không có Free Tier. | Bucket `newjobday-cv` dùng **Standard** (đúng) và **không public** (tốt), nhưng API upload/download đang thiếu rate limit & có race condition rò rỉ file (xem P0-2). | Bật **Budget Alert \$1** trên R2 + khóa cứng trần 8 GB & sửa race condition trong code. |
| **Gemini API (CV PDF & Job)** | `gemini-3.8-flash` / `models` | **Indirect Prompt Injection trong CV PDF & mô tả job** (~1% CV thực tế chứa chữ ẩn/chữ trắng đánh lừa LLM): có thể thao túng điểm `scam_risk` hoặc chèn link lừa đảo vào `ai_highlights` dùng chung cho mọi người. | Chưa bọc delimiter `<untrusted_*>` & chưa tách ranh giới chỉ thị trong `server/src/ai.js`. | Bọc dữ liệu đầu vào bằng XML delimiter + tăng cường system prompt + lọc URL/nội dung bất thường ở output. |
| **Resend** | Free (3.000/tháng, 100/ngày) | **Email Bombing:** Lợi dụng endpoint `/forgot` hoặc `/signup` để xả mail vào hộp thư nạn nhân & đốt sạch quota 100 mail/ngày. | Chưa có cooldown theo từng email và chưa có trần tổng toàn hệ thống. | Thêm cooldown 2 phút/email + tối đa 3 mail/giờ/email + trần 90 mail/ngày toàn server. |

---

## 2. Đánh giá Chi tiết Rủi ro Tiềm ẩn khi Đọc lại Toàn bộ Repo

### Những điểm đã kiểm chứng AN TOÀN (Không có lỗ hổng)
- **IDOR (Broken Access Control):** `/api/profile/*`, `/api/feed/*`, `/api/employer/posts/:id/*`, `/api/employer/applications/:id/*`, `/api/admin/*` đều kiểm tra đúng quyền sở hữu (`user.id`) hoặc quyền `admin`.
- **XSS:** `markdown.js` escape HTML trước khi format và lọc URL bằng `safeUrl`; `public-pages.js` escape toàn bộ biến động và `<` trong JSON-LD; frontend không dùng `dangerouslySetInnerHTML`.
- **SQL Injection:** Toàn bộ truy vấn đều dùng tham số hóa (`$1..$N`). *(Ghi chú phòng thủ: nên thêm allowlist tên cột trong `updateUser` và `setUserJob`.)*
- **Open Redirect (`?next=`):** `safeNext` trong `frontend/client/src/router.tsx` chặn đường dẫn ngoài và `//`. *(Nên chặn thêm `/\\` để phòng thủ tuyệt đối.)*

---

### Nhóm P0 — Nghiêm trọng (Gây tốn tiền thẻ trực tiếp, lỗ hổng kinh doanh hoặc sập RAM)

#### P0-1. Tài khoản chưa xác minh email vẫn nhận ngay 7 ngày Pro Trial + `/api/feed/highlights` KHÔNG giới hạn
- **Vị trí:** `server/src/routes-account.js:201-215`, `server/src/accounts.js:27,96-104`, `server/src/routes-feed.js:14-18,325-346,366-395`, `server/src/ai.js:15-22`
- **Rủi ro:**
  - `POST /api/auth/signup` tạo tài khoản và cấp luôn 7 ngày Pro Trial (`hasPro(u) === true`) mà **không cần xác minh email**. Với `perIp = 30 / 15 phút`, 1 IP tạo được ~2.880 tài khoản ảo/ngày.
  - Đặc biệt, `/api/feed/highlights` (`routes-feed.js:345`) **không có giới hạn ngày lẫn rate limit** cho user Trial/Pro → 1 bot có thể quét tóm tắt toàn bộ job trong DB bằng Gemini API.
  - `ai.js` chỉ ghi log `ai_usage` để xem trên Admin, **không có cầu dao ngắt tổng (Global Circuit Breaker)** khi chạm ngưỡng gọi AI mỗi ngày/giờ.
- **Khắc phục:**
  1. Bắt buộc `user.email_verified === true` mới được dùng các tính năng tốn tài nguyên: **Upload CV lên R2**, **AI phân tích CV**, **AI chấm điểm**, **AI soạn apply kit**, **đăng tin tuyển dụng**, **liên kết Telegram**. *(Tài khoản Google mặc định đã verified nên trải nghiệm người thật vẫn mượt 100%.)*
  2. Giới hạn ngày cho `/api/feed/highlights` cả với Trial/Pro (ví dụ `150` job/ngày/user).
  3. Thêm **Global AI Circuit Breaker** lưu trong DB/RAM (ví dụ `GLOBAL_AI_MAX_PER_DAY=1000`, `GLOBAL_AI_MAX_PER_HOUR=150`) — chạm trần tự động ngắt AI, trả `503` thân thiện và báo Telegram Admin.
  4. Siết rate limit đăng ký (tối đa `5` tài khoản/giờ/IP) và gắn **Cloudflare Turnstile (CAPTCHA 0đ)** vào form Đăng ký & Quên mật khẩu.

#### P0-2. Upload/Download CV không giới hạn + Race Condition rò rỉ file rác trên R2 vĩnh viễn
- **Vị trí:** `server/src/routes-feed.js:286-321`, `server/src/profiles.js:128-162`, `server/src/storage.js:69-85`, `server/src/recruit.js:210-216`
- **Rủi ro:**
  - `POST /api/profile/cv` (khi không truyền `?analyze=1`) **không có rate limit và không có giới hạn ngày**. Kẻ xấu có thể gửi vòng lặp file 2 MB có đầu `%PDF-` đốt Class A ops (PUT + DELETE).
  - **Lỗi Race Condition làm phình R2 vượt 10 GB:** `profiles.js:129-145` đọc `prevKey`, upload key UUID mới lên R2, cập nhật DB rồi mới xóa `prevKey`. Nếu gửi 20 request upload song song cùng lúc, cả 20 đều đọc cùng 1 `prevKey` → 19 file upload mới trở thành **file mồ côi vĩnh viễn trên R2**, không bao giờ bị xóa → vượt 10 GB và **trừ tiền thẻ**!
  - `GET /api/profile/cv` và `GET /api/employer/applications/:id/cv` không có rate limit và nạp toàn bộ file PDF vào RAM (`Buffer.from(await res.arrayBuffer())`) → tải song song nhiều lần dễ đốt Class B ops và làm Render 512 MB bị OOM crash.
- **Khắc phục:**
  1. Dùng **key R2 cố định theo user** (`cv/${userId}/current.pdf`) hoặc khóa giao dịch `SELECT ... FOR UPDATE` → upload mới tự ghi đè file cũ, **triệt tiêu 100% file mồ côi trên R2**.
  2. Thêm **trần dung lượng R2 cứng toàn hệ thống** (`GLOBAL_CV_MAX_BYTES = 8 GB`, tính bằng `SELECT COALESCE(SUM(cv_size), 0) FROM user_profiles`) → luôn dừng trước mức 10 GB miễn phí của Cloudflare 2 GB.
  3. Thêm giới hạn ngày cho upload CV (`3–5` lần/ngày/user) và rate limit cho download CV (`20` lần/15 phút/user).
  4. Stream response từ R2 thẳng về `res` thay vì nạp toàn bộ vào RAM Buffer, và giới hạn tối đa `3–4` tác vụ CV chạy song song toàn server.

#### P0-3. `BILLING_MODE` mặc định là `'mock'` trên Production (Đang hở ngay lúc này!)
- **Vị trí:** `server/src/billing.js:10`, `server/src/routes-account.js:334-339`
- **Rủi ro:** Khi chưa đặt biến `BILLING_MODE` trên Render, server tự mặc định là **`mock`** (kết quả kiểm tra live `/api/public/config` vừa rồi đúng là `"billingMode": "mock"`!). Bất kỳ ai cũng có thể gọi `POST /api/billing/mock-pay` liên tục để tự cộng Pro miễn phí vô hạn và bơm đầy bảng `payments` trên Neon.
- **Khắc phục:**
  - **Làm ngay trong 10 giây trên Render:** Thêm biến môi trường `BILLING_MODE=live` trên Render *(hoặc tắt nút giả lập)* nếu bạn chưa muốn người dùng tự bấm nâng cấp Pro miễn phí.
  - **Trong code:** Đổi mặc định `billingMode()` sang `'live'` khi chạy production (`NODE_ENV === 'production'` hoặc `PUBLIC`), chỉ cho phép `'mock'` khi đặt tường minh `BILLING_MODE=mock` ở môi trường local/test + thêm rate limit cho `mock-pay`.

---

### Nhóm P1 — Cao (Treo RAM/CPU Render 512 MB, Prompt Injection, Email Bombing, CSP)

#### P1-4. Rủi ro tràn RAM 512 MB trên Render (`scoreCache` + truy vấn không `LIMIT` + `ILIKE`)
- **Vị trí:** `server/src/routes-feed.js:83-91,154-166,180-205`, `server/src/db.js:14`, `server/src/accounts.js:119-125`
- **Rủi ro:**
  - `scoreCache` giữ tối đa `300 users × 5.000 jobs = 1.500.000` object trong RAM + `descCache` ~30 MB → dễ vượt 512 MB RAM Render.
  - `feed()` và `warmFeed()` truy vấn job 21 ngày **không có `LIMIT`**, và tìm kiếm `?q=` chạy `j.description ILIKE '%...%'` (full table scan).
  - `exportUserData()` chạy 5 câu query song song (`Promise.all`) trong khi `pool.max = 5` → 1 người bấm xuất dữ liệu liên tục có thể chiếm trọn pool DB.
- **Khắc phục:** Giảm `SCORE_CACHE_USERS = 60`, `SCORE_CACHE_PER_USER = 1500`, `DESC_CACHE_MAX = 2000`; thêm `LIMIT 2000` cho `feed()`/`warmFeed()`; đổi `exportUserData` sang chạy tuần tự + rate limit (3 lần/giờ/user); rate limit riêng cho `?q=` trên `/api/feed`.

#### P1-5. Email Bombing & Đốt sạch hạn mức 100 mail/ngày của Resend
- **Vị trí:** `server/src/routes-account.js:24-25,201-215,258-275`, `server/src/recruit.js:253-255`
- **Rủi ro:** `/signup`, `/resend-verification`, `/forgot` chỉ có `perIp = 30 / 15 phút`, **không có cooldown theo địa chỉ email** và không có trần ngày toàn hệ thống → 1 IP xả hết 100 mail/ngày của Resend trong chưa đầy 1 tiếng hoặc spam hộp thư người khác.
- **Khắc phục:** Thêm cooldown `2 phút/email`, tối đa `3 mail/giờ/email` và trần tổng `GLOBAL_EMAIL_MAX_PER_DAY = 90` (tối đa ~2.700 mail/tháng, luôn dưới ngưỡng 3.000 của Resend Free).

#### P1-6. Prompt Injection qua Mô tả Job & CV PDF (Đầu độc `ai_highlights` dùng chung)
- **Vị trí:** `server/src/ai.js:128-147,158-172,212-235,262-272`
- **Rủi ro:** Mô tả job từ nguồn ngoài / nhà tuyển dụng và nội dung CV được nối thẳng vào prompt Gemini. Kẻ xấu có thể chèn câu lệnh ẩn để qua mặt bộ lọc `scam_risk` hoặc nhét link lừa đảo vào `jobs.ai_highlights` (được lưu cache dùng chung cho **toàn bộ người dùng**).
- **Khắc phục:** Bọc toàn bộ nội dung không tin cậy trong thẻ `<untrusted_job>` / `<untrusted_cv>`, thêm luật chống injection rõ ràng trong system prompt, và lọc bỏ URL lạ trong `ai_highlights` trước khi lưu DB.

#### P1-7. Thiếu HTTP Server Timeout (Slowloris), `gzipSync` chặn Event Loop & `apply-kit` đua song song
- **Vị trí:** `server/src/server.js:127-294`, `server/src/http.js:25,37-47,220-229`, `server/src/routes-feed.js:387`
- **Rủi ro:**
  - Node `http.createServer` chưa đặt `headersTimeout`, `requestTimeout`, `keepAliveTimeout`, và `readRaw`/`readBytes` chưa có timeout đọc body → dễ bị tấn công Slowloris giữ mở hàng trăm socket làm nghẽn Render.
  - `http.js:25` dùng `gzipSync()` đồng bộ cho mọi phản hồi ≥ 1 KB → khi nhiều người tải `/api/feed` cùng lúc sẽ chặn đứng event loop Node.js.
  - Gửi nhiều request `apply-kit` với `regenerate: true` cùng lúc vượt qua `kitInflight` deduplication → gọi trùng Gemini API.
- **Khắc phục:** Đặt `headersTimeout = 15000`, `requestTimeout = 60000`, `keepAliveTimeout = 65000`, thêm body-read timeout `15000` ms; chuyển `gzipSync` sang `gzip` bất đồng bộ (hoặc để Cloudflare nén); chặn gọi song song khi `kitInflight.has(key)` đang chạy; giới hạn concurrency Gemini AI toàn server (`AI_MAX_CONCURRENT = 4`).

#### P1-8. Lỗ hổng cấu hình CSP & `_headers`
- **Vị trí:** `server/src/server.js:104-125`, `frontend/client/public/_headers:8`, `frontend/admin/public/_headers:8`
- **Rủi ro:** `/admin` đang dùng chung `APP_CSP` (cho phép script quảng cáo AdSense); các trang SSR công khai (`/`, `/blog/*`, `/viec-lam/*`) chưa có CSP; file `_headers` trên Cloudflare Pages cho phép `connect-src https:` và `form-action https:` tới bất kỳ domain HTTPS nào.
- **Khắc phục:** Tách `ADMIN_CSP` (bỏ toàn bộ `AD_HOSTS`), thêm CSP cho SSR public pages, và siết `connect-src` / `form-action` trong `_headers` về đúng `https://api.newjobday.com` (+ AdSense cho riêng client).

---

### Nhóm P2 — Trung bình (Tăng cường phòng thủ & Vệ sinh hạ tầng)

| Mã | Vấn đề & Vị trí | Khắc phục |
| --- | --- | --- |
| **P2-9** | `TRUST_PROXY_HOPS` mặc định `= 1` (`http.js:151`): khi chạy sau **Cloudflare + Render (2 lớp proxy)**, `hops=1` sẽ gộp nhiều người dùng Việt Nam cùng chung IP của 1 node Cloudflare thành 1 bucket rate limit! Ngoài ra `X-Forwarded-Host` chưa giới hạn theo chế độ proxy. | Hỗ trợ ưu tiên đọc `CF-Connecting-IP` khi bật `TRUST_CLOUDFLARE=1` (hoặc đặt `TRUST_PROXY_HOPS=2` trên Render), giúp rate limit nhận đúng IP thật của từng người dùng. |
| **P2-10** | `/api/cron/scan` chấp nhận `GET` và `?key=<CRON_SECRET>` (`server.js:94-99,137-143`) → dễ lộ secret vào log proxy/browser. | Chỉ chấp nhận `POST` + header `Authorization: Bearer <CRON_SECRET>`, bỏ `?key=`. |
| **P2-11** | `perEmail` khóa đăng nhập 15 phút từ bất kỳ IP nào (`routes-account.js:25`) → kẻ xấu có thể cố tình khóa tài khoản Admin. | Đổi khóa rate limit sai mật khẩu sang cặp `${ip}:${email}` kết hợp backoff. |
| **P2-12** | Map `failures` trong `server.js:68,183` không có giới hạn `maxKeys` khi có >1.000 IP trong 15 phút. | Thay bằng `limiter(10, 15 * 60000)` có sẵn `maxKeys` trong `http.js`. |
| **P2-13** | Hàm `esc()` trong `telegram.js:4` và `telegram-users.js` chưa escape dấu `"` → URL job có dấu `"` làm hỏng HTML `<a href="...">` và báo lỗi 400 từ Telegram. | Thêm `.replace(/"/g, '&quot;')`. |
| **P2-14** | Nhà tuyển dụng tải CV ứng viên (`recruit.js:210`) luôn lấy CV *hiện tại* mới nhất của ứng viên, kể cả sau khi tin đã đóng hoặc ứng viên cập nhật CV mới cho công ty khác. | Giới hạn tải CV trong 60 ngày kể từ lúc ứng tuyển hoặc chỉ khi tin chưa đóng lâu, và ghi rõ trong nội dung đồng ý. |
| **P2-15** | SSR `/` và `/sitemap.xml` truy vấn DB trực tiếp với `no-store` mỗi lượt tải; `scrypt` chưa giới hạn chạy song song; `worker.js` chưa gọi `res.body?.cancel()`; GitHub Actions thiếu `permissions: { contents: read }`. | Cache thống kê trang chủ & `sitemap.xml` 5–15 phút trong RAM + Cloudflare Cache Rule; giới hạn tối đa 4 `scrypt` song song; thêm `res.body?.cancel()` trong `worker.js`; thêm `permissions: { contents: read }` vào `.github/workflows/*.yml`; mở rộng `pruneMaintenance()` dọn `jobs` > 45 ngày chưa ai lưu, `daily_usage` > 14 ngày, `ai_usage` > 90 ngày. |

---

## 3. Phương án Phòng vệ 4 Lớp & Nâng cấp Đề xuất

```mermaid
flowchart TB
  Attacker["Bot / Kẻ phá hoại / Traffic đột biến"]

  subgraph L1["Lớp 1 — Cloudflare Edge (0đ, chặn trước khi tới Render)"]
    WAF["WAF Rate Limit Rule (/api/auth/* & /api/*)"]
    Bot["Bot Fight Mode + Turnstile CAPTCHA (Signup/Forgot)"]
    Cache["Cache Rules (/, /blog/*, /viec-lam/* — 10 phút)"]
  end

  subgraph L2["Lớp 2 — Node.js API Hardening (Render 512 MB)"]
    Timeout["HTTP Timeouts + Async Gzip + Global IP Limiter (CF-Connecting-IP)"]
    Gate["Bắt buộc emailVerified cho R2 & AI + Concurrency Cap (AI<=4, CV<=3)"]
    Caps["Trần cứng toàn hệ thống: R2 <= 8GB · AI <= 1000/ngày · Email <= 90/ngày"]
    AI["Prompt Injection Delimiters + Output Sanitizer"]
  end

  subgraph L3["Lớp 3 — Dữ liệu & Tự dọn dẹp (Neon 0.5 GB & R2 10 GB)"]
    R2Key["R2 Key cố định cv/{userId}/current.pdf (0 file mồ côi)"]
    Prune["Auto-Prune trong Scanner: jobs > 45d, daily_usage > 14d, ai_usage > 90d"]
  end

  subgraph L4["Lớp 4 — Khóa tài chính & Giám sát"]
    Budget["Cloudflare R2 Budget Alert ($1) + Google Cloud Billing Alert"]
    Alert["Cảnh báo Telegram Admin khi R2 >= 75% hoặc AI >= 80% trần ngày"]
  end

  Attacker --> WAF --> Bot --> Cache --> Timeout --> Gate --> Caps --> R2Key
  Caps --> AI
  Prune --> L4
```

---

## 4. Lộ trình Triển khai Đề xuất (Theo Thứ tự Ưu tiên)

### Giai đoạn 1 — Làm ngay trong 5 phút (Không cần sửa code, 0đ)
1. **Cloudflare R2 → Billing Dashboard → `+ Add Budget Alert`:** đặt cảnh báo ở mức **\$1**.
2. **Cloudflare (`newjobday.com`) → Security → Bots:** bật **Bot Fight Mode**.
3. **Cloudflare → Security → WAF → Rate limiting rules (1 rule miễn phí):**
   - `Hostname equals api.newjobday.com` AND `URI Path starts with /api/auth/` → vượt **10 requests / 10 giây** → **Block**.
4. **Cloudflare → Caching → Cache Rules:** cache 10 phút cho `newjobday.com/`, `/blog*`, `/viec-lam/*`, `/sitemap.xml` khi không có cookie `njd_user`.
5. **Render → Environment:**
   - Thêm `BILLING_MODE=live` *(nếu chưa muốn người dùng tự bấm nâng cấp Pro giả lập — sửa ngay lỗ hổng P0-3)*.
   - Đổi `DATABASE_URL` (hoặc giữ nguyên và thêm `sslmode=verify-full`) để sạch cảnh báo `pg`.
   - Kiểm tra **Google Cloud / AI Studio** xem key Gemini đang ở Free Tier hay có gắn thẻ; nếu có gắn thẻ, đặt **Budget Alert** và giới hạn **RPD/RPM** trên Google Cloud.

### Giai đoạn 2 — Hardening Code Backend & Frontend (Theo TDD — Triển khai trong 1–2 PR)
- **PR1 (Khóa chi phí & Chống sập P0 + P1 cốt lõi):**
  - Bắt buộc `email_verified` trước khi Upload CV / gọi AI / đăng tuyển.
  - Sửa Race Condition R2 bằng key cố định `cv/${userId}/current.pdf` + trần cứng `GLOBAL_CV_MAX_BYTES = 8 GB` + giới hạn upload/download CV + stream download.
  - Thêm trần ngày cho `/api/feed/highlights` (Trial/Pro), **Global AI Daily/Hourly Circuit Breaker**, **Global Email Daily Cap (90/ngày)** + cooldown 2 phút/email.
  - Mặc định `BILLING_MODE='live'` trên production.
  - Giảm kích thước `scoreCache`/`descCache`, thêm `LIMIT` cho `feed()`, chạy tuần tự `exportUserData`, thêm HTTP timeouts + async `gzip` + concurrency cap cho AI & `scrypt`.
  - Hỗ trợ `TRUST_CLOUDFLARE=1` (`CF-Connecting-IP`) để rate limit nhận đúng IP người dùng thật qua Cloudflare + Render.
- **PR2 (Chống Prompt Injection, CSP, CV Retention 1 năm & Vệ sinh hạ tầng P1/P2):**
  - Bọc delimiter `<untrusted_*>` cho mọi prompt Gemini + lọc URL trong `ai_highlights`.
  - Tách `ADMIN_CSP`, thêm CSP cho SSR pages, siết `_headers` trên Cloudflare Pages.
  - Bỏ `?key=` trên `/api/cron/scan` (chỉ nhận `POST` + `Bearer`), sửa `esc()` thiếu `"` trên Telegram, thêm `res.body?.cancel()` trong `worker.js`, thêm `permissions: { contents: read }` cho GitHub Actions, mở rộng `pruneMaintenance()` dọn DB định kỳ + gửi cảnh báo Telegram khi gần chạm ngưỡng.
  - **Chính sách lưu trữ CV 1 năm (PDPD + chống phình R2 vĩnh viễn):**
    - Workflow hàng tuần `.github/workflows/weekly-cleanup.yml` (Chủ Nhật 03:00 UTC = 10:00 sáng VN) gọi `POST /api/cron/cleanup` (`Authorization: Bearer <CRON_SECRET>`) để xóa mọi CV có `cv_uploaded_at` quá **365 ngày** trên cả Cloudflare R2 lẫn Postgres, đồng thời ghi `cv_expired_at` và chạy `pruneMaintenance()`.
    - Từ **tháng thứ 11 (ngày 330–364)**: hiển thị cảnh báo nhắc người dùng tải CV mới vì CV cũ sắp bị xóa tự động khi tròn 1 năm.
    - Sau **tròn 1 năm (≥ 365 ngày)**: khi người dùng đăng nhập lại, hiển thị thông báo CV cũ đã tự động xóa để bảo mật & yêu cầu tải CV mới (tự ẩn ngay khi tải CV mới).

### Giai đoạn 3 — Nâng cấp Trung hạn (Tùy chọn khi có người dùng thật tăng lên)
1. **Gắn Cloudflare Turnstile (CAPTCHA 0đ)** vào form Đăng ký & Quên mật khẩu trên `app.newjobday.com` (xác minh token tại `api.newjobday.com`).
2. **Nâng cấp Node.js 22 → Node.js 24 LTS** trước tháng 4/2027 (trước khi Node 22 EOL).
3. **Tối ưu tìm kiếm Postgres (`pg_trgm` GIN index)** khi số lượng job vượt 20.000 dòng để `?q=` không bao giờ quét toàn bảng.
4. **Cổng thanh toán VietQR tự động (SePay / Casso)** thay cho duyệt tay khi có nhiều khách mua Pro.
