import { lazy, Suspense } from 'react';
import { Route, Routes } from 'react-router-dom';

// Keep the first screen light; each feature is loaded when its route is opened.
const DayView = lazy(() => import('../../features/sprint/day/ui/DayView'));
const OutreachLog = lazy(() => import('../../features/outreach/ui/OutreachLog'));
const MoneyLog = lazy(() => import('../../features/money/ui/MoneyLog'));
const Coach = lazy(() => import('../../features/sprint/coach/ui/Coach'));
const More = lazy(() => import('../../features/more/ui/More'));
const Login = lazy(() => import('../../features/auth/ui/Login'));
const Guide = lazy(() => import('../../features/sprint/guide/ui/Guide'));
const AiChat = lazy(() => import('../../features/ai/chat/ui/AiChat'));
const Ritual = lazy(() => import('../../features/ritual/ui/Ritual'));
const EvidenceScreen = lazy(() => import('../../features/evidence/ui/Evidence'));
const SettingsScreen = lazy(() => import('../../features/settings/ui/Settings'));
import NotFoundPage from './NotFoundPage';

function RouteLoading() {
  return (
    <div
      className="min-h-[35vh] grid place-items-center text-muted font-mono text-sm"
      role="status"
      aria-live="polite"
    >
      Loading screen…
    </div>
  );
}

/** Central route table; feature screens are split into on-demand chunks. */
export default function AppRoutes() {
  return (
    <Suspense fallback={<RouteLoading />}>
      <Routes>
        <Route path="/" element={<DayView />} />
        <Route path="/log" element={<OutreachLog />} />
        <Route path="/money" element={<MoneyLog />} />
        <Route path="/coach" element={<Coach />} />
        <Route path="/guide" element={<Guide />} />
        <Route path="/ai" element={<AiChat />} />
        <Route path="/more" element={<More />} />
        <Route path="/login" element={<Login />} />
        <Route path="/ritual" element={<Ritual />} />
        <Route path="/evidence" element={<EvidenceScreen />} />
        <Route path="/settings" element={<SettingsScreen />} />
        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </Suspense>
  );
}
