# Wiki Dự án NewJobDay (`newjobday.com` — *"New job đây!"*)

> Trung tâm tài liệu kỹ thuật, kiến trúc hạ tầng, bảo mật và vận hành của **NewJobDay** — nền tảng tổng hợp việc làm remote & freelance dành cho người Việt.

---

## Bản đồ Tài liệu

| Thư mục | Tài liệu | Nội dung chính |
| --- | --- | --- |
| **`architecture/`** | [overview.md](architecture/overview.md) | Kiến trúc tổng thể sản phẩm, tính năng cốt lõi (Feed 30-job preview, Hồ sơ & CV 1 năm, AI Gemini, Telegram, Tuyển dụng, Blog/SEO, Kiểm thử). |
| **`architecture/`** | [infrastructure-pa2.md](architecture/infrastructure-pa2.md) | Hạ tầng PA2 Cloud-Agnostic 0đ đang chạy live trên `newjobday.com` (Cloudflare DNS/Pages/R2/WAF/Cache/Worker, Render, Neon, Resend, GH Actions, lộ trình Scale). |
| **`security/`** | [security-and-capacity-plan.md](security/security-and-capacity-plan.md) | Báo cáo CVE 2025–2026, kết quả audit toàn repo, phòng vệ 4 lớp (khóa chi phí thẻ R2/Gemini/Resend, chống DDoS/Prompt Injection/Slowloris) & trạng thái đã triển khai. |
| **`operations/`** | [environment-and-secrets.md](operations/environment-and-secrets.md) | Bảng tra cứu đầy đủ 100% biến môi trường & secrets trên Render, Cloudflare Pages, Cloudflare Worker, GitHub Actions, Resend, R2 và Google OAuth. |
| **`operations/`** | [maintenance-and-runbook.md](operations/maintenance-and-runbook.md) | Sổ tay vận hành định kỳ (Weekly Cleanup xóa CV 1 năm, Purge Cache sau khi đăng blog, xử lý cảnh báo R2/AI/Telegram, nâng cấp Node 24 LTS). |
| **`history/`** | [handoff-newjobday.md](history/handoff-newjobday.md) | Lịch sử quyết định rebrand `JobRadar` → `NewJobDay`, lựa chọn PA2 và các mốc commit quan trọng. |

---

## Địa chỉ Production đang chạy Live

- **Trang chủ SEO & Blog:** https://newjobday.com
- **Ứng dụng người dùng (Client SPA):** https://app.newjobday.com
- **Trang quản trị (Admin SPA):** https://admin.newjobday.com
- **Backend REST API:** https://api.newjobday.com (`/healthz`)
