import { Link } from 'react-router-dom';

export default function NotFoundPage() {
  return (
    <section className="mx-auto max-w-xl px-5 py-16 text-center" role="status">
      <p className="font-mono text-xs uppercase tracking-widest text-muted">404 · Not found</p>
      <h1 className="mt-3 font-display text-2xl font-bold text-cream">This page is not in your sprint.</h1>
      <p className="mt-2 text-sm text-muted">The address may have changed, but your saved work is still here.</p>
      <Link className="btn mt-6 inline-flex" to="/">Back to Today</Link>
    </section>
  );
}
