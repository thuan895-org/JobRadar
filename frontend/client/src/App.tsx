import { useEffect } from 'react';
import { ErrorBoundary, Logo, Skeleton, ToastProvider } from '@newjobday/shared';
import { navigate, safeNext, useRoute } from './router';
import { SessionProvider, useSession } from './session';
import { Consent, Forgot, Login, Reset, Signup, Verify } from './pages/auth';
import { FeedPage } from './pages/feed';
import { Account } from './pages/account';
import { Onboarding, ProfilePage } from './pages/profile';
import { CheckoutPage, PricingPage, TelegramPage } from './pages/plans';
import { ApplicantsPage, EmployerPage, JobDetailPage, MyApplicationsPage } from './pages/recruit';
import { Privacy, Terms } from './pages/legal';

const PUBLIC: Record<string, () => React.JSX.Element> = { '/terms': Terms, '/privacy': Privacy, '/verify': Verify, '/reset': Reset };
const GUEST_ONLY: Record<string, () => React.JSX.Element> = { '/login': Login, '/signup': Signup, '/forgot': Forgot };
const PRIVATE: Record<string, () => React.JSX.Element> = { '/': FeedPage, '/account': Account, '/onboarding': Onboarding, '/profile': ProfilePage, '/pricing': PricingPage, '/checkout': CheckoutPage, '/telegram': TelegramPage, '/employer': EmployerPage, '/applications': MyApplicationsPage };
const TITLES: Record<string, string> = {
  '/': 'Danh sách job',
  '/login': 'Đăng nhập',
  '/signup': 'Đăng ký',
  '/forgot': 'Quên mật khẩu',
  '/reset': 'Đặt mật khẩu mới',
  '/verify': 'Xác minh email',
  '/terms': 'Điều khoản sử dụng',
  '/privacy': 'Chính sách quyền riêng tư',
  '/account': 'Tài khoản',
  '/onboarding': 'Tạo hồ sơ',
  '/profile': 'Hồ sơ',
  '/pricing': 'Gói dịch vụ',
  '/checkout': 'Thanh toán gói Pro',
  '/telegram': 'Thông báo Telegram',
  '/employer': 'Đăng tuyển',
  '/applications': 'Đơn đã gửi',
};

function Redirect({ to }: { to: string }) {
  useEffect(() => navigate(to, { replace: true }), [to]);
  return null;
}

function AppShellSkeleton() {
  return (
    <div className="min-h-screen" role="status" aria-busy="true" aria-label="Đang tải NewJobDay">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-3">
          <Logo />
          <div className="flex items-center gap-2">
            <Skeleton className="h-9 w-9 rounded-lg" />
            <Skeleton className="h-9 w-9 rounded-full" />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-5xl space-y-4 px-4 py-8">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-4 w-72" />
        <Skeleton className="h-32 w-full rounded-2xl" />
        <Skeleton className="h-32 w-full rounded-2xl" />
      </main>
    </div>
  );
}

function Routes() {
  const { path, search } = useRoute();
  const { user, loading } = useSession();
  useEffect(() => {
    const label = user?.needsConsent ? 'Đồng ý điều khoản'
      : path.startsWith('/jobs/') ? 'Chi tiết việc làm'
      : path.startsWith('/employer/') ? 'Ứng viên'
      : TITLES[path] ?? 'Ứng dụng';
    document.title = `${label} — NewJobDay`;
  }, [path, user?.needsConsent]);
  if (PUBLIC[path]) { const Page = PUBLIC[path]; return <Page />; }
  if (loading) return <AppShellSkeleton />;
  if (GUEST_ONLY[path]) { const Page = GUEST_ONLY[path]; return user ? <Redirect to={safeNext(search.get('next'))} /> : <Page />; }
  if (!user) {
    const dest = path !== '/' ? `/login?next=${encodeURIComponent(path + window.location.search)}` : '/login';
    return <Redirect to={dest} />;
  }
  if (user.needsConsent) return <Consent />;
  const job = path.match(/^\/jobs\/([a-z0-9]{12})$/);
  if (job) return <JobDetailPage postId={job[1]} />;
  const applicants = path.match(/^\/employer\/([a-z0-9]{12})$/);
  if (applicants) return <ApplicantsPage postId={applicants[1]} />;
  const Page = PRIVATE[path];
  return Page ? <Page /> : <Redirect to="/" />;
}

export default function App() {
  return (
    <ErrorBoundary>
      <ToastProvider>
        <SessionProvider>
          <Routes />
        </SessionProvider>
      </ToastProvider>
    </ErrorBoundary>
  );
}
