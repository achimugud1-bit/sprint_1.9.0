import { useId, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';
import './Drawer.css';

const focusable = 'button, input:not([type="hidden"]), select, textarea, a[href], [tabindex], [contenteditable="true"]';

/** Bottom-sheet form host. The browser makes the rest of the page inert while it is open. */
export default function Drawer({
  open, title, onClose, children,
}: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const titleId = useId();
  const sheet = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const pressedBackdrop = useRef(false);

  useLayoutEffect(() => {
    const dialog = sheet.current;
    if (!open || !dialog) return;
    const opener = document.activeElement;
    pressedBackdrop.current = false;
    dialog.showModal();
    close.current?.focus({ preventScroll: true });

    // Some mobile browsers resize only the visual viewport when the keyboard appears.
    const viewport = window.visualViewport;
    const resize = () => {
      if (!viewport || Math.abs(viewport.scale - 1) > 0.05) {
        dialog.style.removeProperty('--sheet-bottom');
        dialog.style.removeProperty('--sheet-max-height');
        return;
      }
      dialog.style.setProperty('--sheet-bottom', `${Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)}px`);
      dialog.style.setProperty('--sheet-max-height', `${viewport.height * 0.86}px`);
    };
    resize();
    window.addEventListener('resize', resize);
    viewport?.addEventListener('resize', resize);
    viewport?.addEventListener('scroll', resize);
    return () => {
      window.removeEventListener('resize', resize);
      viewport?.removeEventListener('resize', resize);
      viewport?.removeEventListener('scroll', resize);
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);

  function wrapTab(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.key !== 'Tab' || event.defaultPrevented) return;
    const tabStops = [...event.currentTarget.querySelectorAll<HTMLElement>(focusable)].filter((element) =>
      element.tabIndex >= 0 && !element.matches(':disabled') && element.getClientRects().length &&
      getComputedStyle(element).visibility === 'visible');
    const first = tabStops[0];
    const last = tabStops[tabStops.length - 1];
    if (!first || !last) { event.preventDefault(); return; }
    if (document.activeElement === (event.shiftKey ? first : last)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  }

  function outside(dialog: HTMLDialogElement, x: number, y: number) {
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    return x < left || x >= right || y < top || y >= bottom;
  }

  if (!open) return null;
  return (
    <dialog ref={sheet} className="form-drawer" aria-modal="true" aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onKeyDown={wrapTab}
      onPointerDown={(event) => {
        pressedBackdrop.current = event.target === event.currentTarget && outside(event.currentTarget, event.clientX, event.clientY);
      }}
      onClick={(event) => {
        const dismiss = pressedBackdrop.current && event.target === event.currentTarget && outside(event.currentTarget, event.clientX, event.clientY);
        pressedBackdrop.current = false;
        if (dismiss) onClose();
      }}
    >
      <div className="flex items-center justify-between mb-4">
        <h2 id={titleId} className="font-display font-bold text-lg">{title}</h2>
        <button ref={close} type="button" className="btn !px-2" onClick={onClose} aria-label="Close"><X size={16} /></button>
      </div>
      {children}
    </dialog>
  );
}
