import { useEffect, useState, type ReactNode } from 'react';

/** A section with a header button that collapses or expands its content. The choice is remembered on this device. */
export default function CollapsibleSection({ storageKey, title, meta, children }: {
  storageKey: string;
  title: string;
  meta?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(() => {
    try { return localStorage.getItem(storageKey) !== 'closed'; } catch { return true; }
  });
  useEffect(() => {
    try { localStorage.setItem(storageKey, open ? 'open' : 'closed'); } catch { /* keep the in-memory state */ }
  }, [open, storageKey]);
  return (
    <section className="c-collapsible">
      <button type="button" className="c-collapse-head" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span className={`c-chev ${open ? 'open' : ''}`} aria-hidden="true">›</span>
        <span className="font-semibold text-[15px]">{title}</span>
        {meta && <span className="c-collapse-meta font-mono text-[12.5px] text-muted">{meta}</span>}
        <span className="sr-only">{open ? ' (expanded)' : ' (collapsed)'}</span>
      </button>
      {open && children}
    </section>
  );
}
