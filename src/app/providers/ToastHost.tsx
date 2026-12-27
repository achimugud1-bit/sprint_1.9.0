import { useStore } from '../../store/useStore';

export default function ToastHost() {
  const toasts = useStore((s) => s.toasts);
  const dismiss = useStore((s) => s.dismissToast);
  if (!toasts.length) return null;
  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 flex flex-col gap-2 items-center">
      {toasts.map((t) => (
        <div key={t.id} className="card flex items-center gap-3 shadow-lg ember border-green/50">
          <span className="text-sm">{t.text}</span>
          {t.undo && (
            <button className="btn !py-0.5 !text-green" onClick={() => { t.undo?.(); dismiss(t.id); }}>
              Undo
            </button>
          )}
          {t.action && (
            <button className="btn !py-0.5 !text-green" onClick={() => { t.action?.run(); dismiss(t.id); }}>
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
