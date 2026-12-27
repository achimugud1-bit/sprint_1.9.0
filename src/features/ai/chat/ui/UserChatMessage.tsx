import { useId, useLayoutEffect, useRef, useState } from 'react';
import { FileText, Pencil } from 'lucide-react';
import type { AiMsg } from '../model/aiChat';

export default function UserChatMessage({ message, time, onEdit, busy }: {
  message: AiMsg;
  time: string;
  onEdit: () => void;
  busy: boolean;
}) {
  const id = useId();
  const textRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [long, setLong] = useState(false);
  const text = /^APPROVED p\w+$/.test(message.text) ? 'Approved' : message.text;

  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el) { setLong(false); return; }
    const measure = () => {
      const lineHeight = Number.parseFloat(getComputedStyle(el).lineHeight);
      setLong(el.scrollHeight > lineHeight * 6 + 1);
    };
    measure();
    if (!window.ResizeObserver) return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, expanded]);

  return (
    <div className="ai-user-message">
      <div className="ai-bubble-user">
        {message.images && message.images.length > 0 && (
          <div className="ai-user-images">
            {message.images.map((url, i) => <img key={i} src={url} alt={`Attached image ${i + 1}`} />)}
          </div>
        )}
        {message.docs?.map((doc, i) => (
          <div className="ai-user-document" key={i}><FileText size={15} aria-hidden="true" /> {doc.name}</div>
        ))}
        {text && <div ref={textRef} id={id} className={`ai-user-text${expanded ? '' : ' ai-user-preview'}`}>{text}</div>}
        {long && <button className="ai-see-more" aria-controls={id} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'See less' : 'See more'}
        </button>}
      </div>
      <div className="ai-meta">
        <span>{time}</span>
        <button onClick={onEdit} disabled={busy} aria-label="Edit message" title="Edit message"><Pencil size={13} /></button>
      </div>
    </div>
  );
}
