import { Route, Routes } from 'react-router-dom';
import DayView from '../../features/sprint/day/ui/DayView';
import OutreachLog from '../../features/outreach/ui/OutreachLog';
import MoneyLog from '../../features/money/ui/MoneyLog';
import Coach from '../../features/sprint/coach/ui/Coach';
import More from '../../features/more/ui/More';
import Login from '../../features/auth/ui/Login';
import Guide from '../../features/sprint/guide/ui/Guide';
import AiChat from '../../features/ai/chat/ui/AiChat';
import Ritual from '../../features/ritual/ui/Ritual';
import EvidenceScreen from '../../features/evidence/ui/Evidence';
import SettingsScreen from '../../features/settings/ui/Settings';
import NotFoundPage from './NotFoundPage';

/** Central route table for the existing application screens. */
export default function AppRoutes() {
  return (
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
  );
}
