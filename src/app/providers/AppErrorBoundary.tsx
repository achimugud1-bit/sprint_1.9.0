import { Component, type ErrorInfo, type ReactNode } from 'react';

type Props = {
  children: ReactNode;
  fallback?: ReactNode;
};

type State = {
  hasError: boolean;
};

/** Keeps a render failure from blanking the entire application shell. */
export default class AppErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error details may contain user data. Do not forward raw component errors
    // into analytics, local storage, or user-visible messages.
  }

  render(): ReactNode {
    if (!this.state.hasError) return this.props.children;
    if (this.props.fallback) return this.props.fallback;

    return (
      <main className="min-h-screen grid place-items-center bg-ink px-5 py-10 text-cream">
        <section className="w-full max-w-md rounded-2xl border border-line bg-surface p-6 text-center" role="alert">
          <h1 className="font-display text-xl font-bold">Something went wrong</h1>
          <p className="mt-2 text-sm leading-relaxed text-muted">
            Sprint Command could not display this screen. Your saved local records have not been intentionally changed.
          </p>
          <button className="btn mt-5" type="button" onClick={() => window.location.reload()}>
            Reload app
          </button>
        </section>
      </main>
    );
  }
}
