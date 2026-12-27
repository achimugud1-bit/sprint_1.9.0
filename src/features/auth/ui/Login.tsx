import { useState, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router-dom';
import { useStore } from '../../../store/useStore';
import { getSupabaseConfigurationError, isConfigured, signInWithEmail, signOutNow, signUpWithEmail } from '../../../lib/supabase';
import { getSyncStatus, subscribeSyncStatus } from '../../../lib/sync';
import FlameLogo from '../../../shared/components/FlameLogo';

/**
 * Cloud sync sign-in. Sync only runs while a session exists — this page creates one.
 * Reachable from More → Cloud sync (and right after saving the keys).
 */
export default function Login() {
  const navigate = useNavigate();
  const toast = useStore((s) => s.toast);
  const authEmail = useStore((s) => s.authEmail);
  const report = useSyncExternalStore(subscribeSyncStatus, getSyncStatus);

  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const configured = isConfigured();
  const configError = getSupabaseConfigurationError();

  const signOut = async () => {
    setErr(null);
    setBusy(true);
    const error = await signOutNow();
    setBusy(false);
    if (error) setErr(error);
    else toast('Signed out on this device — local data kept');
  };

  const submit = async () => {
    if (busy) return;
    setErr(null);
    setNote(null);
    if (!email.trim() || !pw) { setErr('Email and password are both required.'); return; }
    if (mode === 'up' && pw.length < 6) { setErr('Password must be at least 6 characters.'); return; }
    setBusy(true);
    try {
      if (mode === 'in') {
        const e = await signInWithEmail(email, pw);
        if (e) { setErr(e); return; }
        setPw('');
        navigate('/more');
      } else {
        const r = await signUpWithEmail(email, pw);
        if (r === 'confirm') {
          setNote('Check your email for a confirmation link, then sign in here.');
          setPw('');
          setMode('in');
        } else if (typeof r === 'string') {
          setErr(r);
        } else {
          setPw('');
          navigate('/more');
        }
      }
    } finally {
      setBusy(false);
    }
  };

  /* not configured yet → point at the setup sheet */
  if (!configured) {
    return (
      <div className="max-w-[400px] mx-auto mt-6">
        <div className="c-card text-center py-8 px-5">
          <FlameLogo className="w-9 h-9 flame-flicker mx-auto" />
          <h1 className="font-display font-bold text-[22px] mt-3">Cloud sync</h1>
          <p className="text-[13px] text-muted mt-2 leading-relaxed">
            {configError ?? 'Cloud sync isn’t configured yet.'} Add your Project URL and public key in
            <b className="text-cream"> More → Cloud sync</b>. The app works offline without it.
          </p>
          <div className="c-two mt-5">
            <button className="c-btn p" onClick={() => navigate('/more')}>Go to setup</button>
            <button className="c-btn" onClick={() => navigate('/')}>Back to app</button>
          </div>
        </div>
      </div>
    );
  }

  /* already signed in */
  if (authEmail) {
    return (
      <div className="max-w-[400px] mx-auto mt-6">
        <div className="c-card text-center py-8 px-5">
          <FlameLogo className="w-9 h-9 flame-flicker mx-auto" />
          <h1 className="font-display font-bold text-[22px] mt-3">Signed in</h1>
          <p className="text-[13px] text-muted mt-2 break-all">{authEmail}</p>
          <p className={`text-[12.5px] mt-1.5 ${report.state === 'error' ? 'text-danger' : 'text-muted'}`}>
            {report.state === 'error' ? report.message ?? 'Sync needs attention.'
              : 'Use the same Supabase project and account on both devices.'}
          </p>
          {err && <p className="text-[12.5px] text-danger mt-3" role="alert">{err}</p>}
          <div className="c-two mt-5">
            <button className="c-btn p" onClick={() => navigate('/more')}>Cloud sync status</button>
            <button className="c-btn" disabled={busy} onClick={() => void signOut()}>
              {busy ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  /* sign-in / create-account form */
  return (
    <div className="max-w-[400px] mx-auto mt-6">
      <div className="c-card px-5 py-6">
        <div className="text-center">
          <FlameLogo className="w-9 h-9 flame-flicker mx-auto" />
          <h1 className="font-display font-bold text-[22px] mt-3">Cloud sync</h1>
          <div className="c-sub mt-1">{mode === 'in' ? 'Sign in to sync your sprint' : 'One account per person'}</div>
        </div>

        {/* mode switch */}
        <div className="grid grid-cols-2 gap-1 mt-5" style={{ background: 'var(--surface-2)', borderRadius: 12, padding: 3 }}>
          <button
            className={`py-2.5 rounded-[9px] text-sm font-medium transition-colors ${mode === 'in' ? 'bg-green-deep text-cream' : 'text-muted'}`}
            disabled={busy}
            onClick={() => { setMode('in'); setErr(null); setNote(null); }}
          >Sign in</button>
          <button
            className={`py-2.5 rounded-[9px] text-sm font-medium transition-colors ${mode === 'up' ? 'bg-green-deep text-cream' : 'text-muted'}`}
            disabled={busy}
            onClick={() => { setMode('up'); setErr(null); setNote(null); }}
          >Create account</button>
        </div>

        <div className="mt-4 space-y-3">
          <div>
            <label className="label" htmlFor="login-email">Email</label>
            <input
              id="login-email"
              className="input"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </div>
          <div>
            <label className="label" htmlFor="login-password">Password</label>
            <input
              id="login-password"
              className="input"
              type="password"
              autoComplete={mode === 'in' ? 'current-password' : 'new-password'}
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              placeholder={mode === 'up' ? 'at least 6 characters' : '••••••••'}
              onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }}
            />
          </div>
        </div>

        {err && <p className="text-[12.5px] text-danger mt-3" role="alert">{err}</p>}
        {note && <div className="c-alert mt-3" role="status">{note}</div>}

        <button className="c-btn p w-full mt-4" disabled={busy} onClick={() => void submit()}>
          {busy ? 'Working…' : mode === 'in' ? 'Sign in' : 'Create account'}
        </button>

        <div className="flex justify-between mt-4 text-[12.5px]">
          <button className="text-green hover:underline" onClick={() => navigate('/')}>← Back to app</button>
          <span className="text-muted">Same account syncs all your devices</span>
        </div>
      </div>
    </div>
  );
}
