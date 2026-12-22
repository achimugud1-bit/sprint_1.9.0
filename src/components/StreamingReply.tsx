import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import RenderMd from './RenderMd';
import { nextLength } from '../lib/typing';

/** A reply that types itself out, with a cursor. `shownRef` reports how far it got. */
export default function StreamingReply({
  text, status, shownRef, onGrow,
}: { text: string; status: string; shownRef: MutableRefObject<number>; onGrow: () => void }) {
  const [shown, setShown] = useState(0);
  const textRef = useRef(text);
  textRef.current = text;

  useEffect(() => {
    const timer = setInterval(() => {
      setShown((n) => nextLength(Math.min(n, textRef.current.length), textRef.current));
    }, 30);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    shownRef.current = shown;
    onGrow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);

  if (!text) {
    return (
      <span className="ai-thinking" role="status">
        {status}<i>.</i><i>.</i><i>.</i>
      </span>
    );
  }
  return <div className="ai-typing"><RenderMd text={text.slice(0, shown)} /></div>;
}
