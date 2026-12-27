import { useEffect, useState, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router-dom';
import { useStore } from '../../../store/useStore';
import { getSupabaseConfigurationError, isConfigured, onPasswordRecovery, requestPasswordReset, signInWithEmail, signOutNow, signUpWithEmail, updatePassword } from '../../../lib/supabase';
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

  const [mode, setMode] = useState<'in' | 'up' | 'reset' | 'update'>('in');
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => onPasswordRecovery(() => {
    setMode('update');
    setErr(null);
    setNote('Choose a new password for your account.');
  }), []);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('recovery') === '1' && window.location.hash.includes('access_token=')) {
      setNote('Verifying your recovery link…');
    }
  }, []);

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
    if (!email.trim() && (mode === 'in' || mode === 'up' || mode === 'reset')) { setErr('Enter your email address.'); return; }
    if ((mode === 'in' || mode === 'up' || mode === 'update') && !pw) { setErr('Enter your password.'); return; }
    if ((mode === 'up' || mode === 'update') && pw.length < 6) { setErr('Password must be at least 6 characters.'); return; }
    setBusy(true);
    try {
      if (mode === 'reset') {
        const e = await requestPasswordReset(email);
        if (e) setErr(e);
        else setNote('If an account uses that email, a password reset link will arrive shortly. Check your inbox and spam folder.');
      } else if (mode === 'update') {
        const e = await updatePassword(pw);
        if (e) setErr(e);
        else {
          setPw('');
          setNote('Your password has been updated. You can now sign in with it.');
          setMode('in');
          window.history.replaceState({}, '', '/login');
        }
      } else if (mode === 'in') {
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
  if (authEmail && mode !== 'update') {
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
          <div className="c-sub mt-1">{mode === 'in' ? 'Sign in to sync your sprint' : mode === 'up' ? 'One account per person' : mode === 'reset' ? 'Reset your password' : 'Choose a new password'}</div>
        </div>

        {/* mode switch */}
        {mode !== 'reset' && mode !== 'update' && <div className="grid grid-cols-2 gap-1 mt-5" style={{ background: 'var(--surface-2)', borderRadius: 12, padding: 3 }}>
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
        </div>}

        <div className="mt-4 space-y-3">
          <div>
            <label className="label">Email</label>
            <input
              className="input"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </div>
          {mode !== 'reset' && <div>
            <label className="label">Password</label>
            <input
              className="input"
              type="password"
              autoComplete={mode === 'in' ? 'current-password' : 'new-password'}
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              placeholder={mode === 'up' ? 'at least 6 characters' : '••••••••'}
              onKeyDown={(e) => { if (e.key === 'Enter') void submit(); }}
            />
          </div>}
        </div>

        {err && <p className="text-[12.5px] text-danger mt-3" role="alert">{err}</p>}
        {note && <div className="c-alert mt-3" role="status">{note}</div>}

        <button className="c-btn p w-full mt-4" disabled={busy} onClick={() => void submit()}>
          {busy ? 'Working…' : mode === 'in' ? 'Sign in' : mode === 'up' ? 'Create account' : mode === 'reset' ? 'Send reset link' : 'Update password'}
        </button>

        <div className="flex justify-between mt-4 text-[12.5px]">
          <button className="text-green hover:underline" onClick={() => navigate('/')}>← Back to app</button>
          {mode === 'in' ? <button className="text-green hover:underline" disabled={busy} onClick={() => { setMode('reset'); setErr(null); setNote(null); }}>Forgot password?</button>
            : mode === 'reset' || mode === 'update' ? <button className="text-green hover:underline" disabled={busy} onClick={() => { setMode('in'); setErr(null); setNote(null); }}>Back to sign in</button>
            : <span className="text-muted">Same account syncs all your devices</span>}
        </div>
      </div>
    </div>
  );
}
