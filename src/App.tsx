import { HashRouter } from 'react-router-dom';
import AppShell from './app/layout/AppShell';
import AppErrorBoundary from './app/providers/AppErrorBoundary';

export default function App() {
  return (
    <HashRouter>
      <AppErrorBoundary>
        <AppShell />
      </AppErrorBoundary>
    </HashRouter>
  );
}
