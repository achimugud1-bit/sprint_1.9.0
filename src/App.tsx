import { HashRouter, NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { AppProvider } from './lib/AppContext';
import Dashboard from './pages/Dashboard';
import Progress from './pages/Progress';
import Settings from './pages/Settings';

// HashRouter works from the file system inside the Capacitor Android WebView
// and on any static host for the PWA.
export default function App() {
  return (
    <AppProvider>
      <HashRouter>
        <div className="mx-auto flex min-h-screen max-w-xl flex-col">
          <header className="sticky top-0 z-10 border-b border-paper/10 bg-ink/95 px-4 py-3 backdrop-blur">
            <h1 className="text-lg font-semibold tracking-tight">
              <span className="text-shopify">Sprint</span> <span className="text-amber">Command</span>
            </h1>
          </header>

          <main className="flex-1 space-y-4 px-4 py-4">
            <Routes>
              <Route path="/" element={<Dashboard />} />
              <Route path="/progress" element={<Progress />} />
              <Route path="/settings" element={<Settings />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </main>

          <nav className="sticky bottom-0 grid grid-cols-3 border-t border-paper/10 bg-ink/95 text-sm backdrop-blur">
            {[
              { to: '/', label: 'Today' },
              { to: '/progress', label: 'Progress' },
              { to: '/settings', label: 'Settings' },
            ].map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                className={({ isActive }) =>
                  `py-3 text-center font-medium ${isActive ? 'text-shopify' : 'text-paper/60'}`
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>
        </div>
      </HashRouter>
    </AppProvider>
  );
}
