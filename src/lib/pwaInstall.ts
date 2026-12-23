type InstallChoice = { outcome: 'accepted' | 'dismissed' };
type InstallPrompt = Event & {
  prompt: () => Promise<InstallChoice | void>;
  userChoice: Promise<InstallChoice>;
};

type InstallState = 'unavailable' | 'ready' | 'prompting' | 'accepted' | 'dismissed' | 'installed' | 'failed';
let state: InstallState = 'unavailable';
let deferred: InstallPrompt | undefined;
let started = false;
const listeners = new Set<() => void>();

function setState(next: InstallState) {
  if (next === state) return;
  state = next;
  for (const notify of listeners) notify();
}

export const getInstallState = () => state;
export function subscribeInstall(notify: () => void): () => void {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

export function captureInstallPrompt() {
  if (started) return;
  started = true;
  if (window.matchMedia?.('(display-mode: standalone)').matches) setState('installed');
  window.addEventListener('beforeinstallprompt', (event) => {
    if (state === 'installed' || state === 'prompting') return;
    const prompt = event as InstallPrompt;
    if (typeof prompt.prompt !== 'function') return;
    event.preventDefault();
    deferred = prompt;
    setState('ready');
  });
  window.addEventListener('appinstalled', () => {
    deferred = undefined;
    setState('installed');
  });
}

export async function requestInstall(): Promise<void> {
  const prompt = deferred;
  if (!prompt) return;
  deferred = undefined; // Consume before invoking the browser, even if it throws or rejects.
  setState('prompting');
  try {
    const choice = (await prompt.prompt()) ?? await prompt.userChoice;
    if (state !== 'installed') setState(choice.outcome);
  } catch {
    if (state !== 'installed') setState('failed');
  }
}
