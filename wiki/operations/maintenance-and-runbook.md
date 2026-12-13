# Sổ tay Vận hành & Xử lý Sự cố (Runbook) — NewJobDay

> Hướng dẫn thao tác nhanh cho các tình huống vận hành thường gặp của **NewJobDay (`newjobday.com`)**.

---

## 1. Lịch Tự động hóa Đang chạy

| Tác vụ | Nền tảng | Tần suất | Mục đích |
| --- | --- | --- | --- |
| **Keep-Alive Ping** | Cloudflare Worker (`newjobday-keepalive`) | Mỗi 10 phút (`*/10 * * * *`) | Gọi `GET https://api.newjobday.com/healthz` giữ ấm Render Free, tránh cold-start. |
| **Quét Job & Thông báo** | GitHub Actions (`NewJobDay Scanner`) | Phút 15 mỗi giờ (`15 * * * *`) | Cào 6 nguồn job, chấm điểm, gửi Telegram cá nhân & channel. |
| **Dọn CV 1 năm & Dọn DB** | GitHub Actions (`NewJobDay Weekly Cleanup`) | Chủ Nhật 10:00 sáng VN (`0 3 * * 0`) | Gọi `POST https://api.newjobday.com/api/cron/cleanup` xóa CV quá 365 ngày trên R2 & Postgres, dọn job cũ > 45 ngày, sessions/tokens/usage cũ, báo Telegram nếu có xóa CV hoặc R2 ≥ 75%. |
| **CI Build & Test** | GitHub Actions (`CI`) | Mỗi push/PR vào `main` | Build Client/Admin SPA + chạy 12 test frontend + 298 test backend. |

---

## 2. Thao tác Thường gặp

### A. Sau khi đăng hoặc sửa bài Blog / Tin tuyển dụng trên `admin.newjobday.com`
Vì trang chủ `/`, `/blog*`, `/viec-lam/*` và `/sitemap.xml` đang được Cloudflare Edge cache **2 giờ** cho khách vãng lai:
- Nếu muốn bài mới hiện ngay lập tức cho mọi người (không chờ 2 giờ):
  - Vào **Cloudflare Dashboard → `newjobday.com` → Caching → Configuration → Purge Cache → Purge Everything** (mất 1 giây).

### B. Chạy tay Scanner hoặc Weekly Cleanup bất cứ lúc nào
- Vào **GitHub Repo → tab Actions** → chọn **NewJobDay Scanner** (hoặc **NewJobDay Weekly Cleanup**) → bấm **Run workflow** (nhánh `main`).

### C. Kiểm tra nhanh sức khỏe toàn hệ thống (10 giây)
1. `https://api.newjobday.com/healthz` → trả về `{"ok":true,"scanning":false}`.
2. `https://api.newjobday.com/api/public/config` → kiểm tra `googleEnabled: true`, `emailEnabled: true`, `billingMode: "live"`.
3. `https://admin.newjobday.com` → xem tab **Nguồn job** (có nguồn nào lỗi không), **Chi phí AI** (lượt gọi & token), và **Báo cáo job**.

---

## 3. Xử lý Cảnh báo & Sự cố

| Tình huống | Dấu hiệu | Cách xử lý |
| --- | --- | --- |
| **Cảnh báo R2 gần đầy (≥ 75% ngưỡng 8 GB)** | Tin nhắn Telegram từ `Weekly Cleanup` hoặc email **Budget Alert \$1** của Cloudflare | 1. Chạy tay **NewJobDay Weekly Cleanup**.<br>2. Vào Cloudflare R2 → **Metrics** kiểm tra xem có tăng bất thường Class A/B không.<br>3. Nếu tăng do người dùng thật đông, cân nhắc nâng `GLOBAL_CV_MAX_BYTES` hoặc giảm hạn lưu CV (mặc định 365 ngày). |
| **Cảnh báo AI chạm trần ngày (`503`)** | Người dùng thấy báo *"Hệ thống AI tạm thời đạt giới hạn an toàn"* | Kiểm tra **Admin → Chi phí AI** xem user nào gọi nhiều bất thường. Nếu là traffic người thật tăng, có thể nâng `GLOBAL_AI_MAX_PER_DAY` (mặc định `1000`) trên Render. |
| **Email không gửi được** | User báo không nhận mail xác minh/reset | Kiểm tra **Resend Dashboard → Logs** xem có chạm giới hạn 100 mail/ngày (Free) hoặc trần code `GLOBAL_EMAIL_MAX_PER_DAY=90` không. |
| **Nút "Tiếp tục với Google" biến mất trên `app.newjobday.com`** | Trang login chỉ còn form Email/Mật khẩu | Kiểm tra trên Render `ALLOWED_ORIGINS` phải có đúng `https://app.newjobday.com,https://admin.newjobday.com` (chú ý chữ `S` ở cuối) và `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` không bị trống. |
| **Render log báo `Telegram /start replies: failed: fetch failed`** | Gặp rớt mạng thoáng qua lúc boot | Chỉ cần **Manual Deploy → Restart** trên Render là webhook tự đăng ký lại (`Telegram /start replies: on (webhook)`). |

---

## 4. Lịch Bảo trì Định kỳ (Theo Quý)
- **Mỗi tháng:** Chạy `npm audit` kiểm tra lỗ hổng mới, xem nhanh **R2 Metrics** và dung lượng **Neon Postgres** (đảm bảo luôn gọn < 200 MB / 500 MB).
- **Quý 1/2027 (trước tháng 4/2027):** Nâng `NODE_VERSION` từ `22` lên **`24`** (Node 24 LTS) đồng bộ ở `Dockerfile`, `.github/workflows/*.yml`, Render và 2 project Cloudflare Pages.
- **Định kỳ 6–12 tháng:** Xoay vòng (rotate) `CRON_SECRET`, `SESSION_SECRET` và kiểm tra Google Search Console index cho `https://newjobday.com/sitemap.xml`.
