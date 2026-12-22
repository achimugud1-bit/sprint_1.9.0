import type { ReactNode } from 'react';
import { X } from 'lucide-react';

/** Bottom-sheet form host (matches the compact preview: forms slide up from the add button). */
export default function Drawer({
  open, title, onClose, children,
}: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex flex-col justify-end">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div className="relative w-full max-w-lg mx-auto bg-surface border-t border-line rounded-t-[18px] p-5 overflow-y-auto max-h-[86vh] shadow-[0_-12px_40px_rgba(0,0,0,.5)]">
        <div className="flex items-center justify-between mb-4">
          <h2 className="font-display font-bold text-lg">{title}</h2>
          <button className="btn !px-2" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}
