import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

export default function ChatSidebar({ open, onClose, children }: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!open || !el) return;
    if (!el.open) el.showModal();
    return () => { if (el.open) el.close(); };
  }, [open]);

  return (
    <dialog
      ref={dialog}
      className="ai-sidebar"
      aria-labelledby="ai-sidebar-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      {open && <div className="ai-sidebar-inner">
        <div className="ai-sidebar-head">
          <h2 className="font-display text-lg font-semibold" id="ai-sidebar-title">Chats</h2>
          <button className="ai-icon" onClick={onClose} aria-label="Close chats" autoFocus><X size={20} /></button>
        </div>
        {children}
      </div>}
    </dialog>
  );
}
