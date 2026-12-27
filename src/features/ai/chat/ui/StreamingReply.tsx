import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import RenderMd from '../../../../shared/components/RenderMd';
import { nextLength, TYPING_TICK_MS } from '../../../../lib/typing';

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

/** Animate only the display of the latest reply, independently of its saved text. */
export default function StreamingReply({
  text, status, segment, onGrow,
}: { text: string; status?: string; segment: number; onGrow: () => void }) {
  const [shown, setShown] = useState(0);
  const [showFull, setShowFull] = useState(false);
  const textRef = useRef(text);
  textRef.current = text;
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia(REDUCED_MOTION).matches);
  const instant = showFull || reducedMotion;
  const animating = !instant && shown < text.length;
  const visible = instant ? text : text.slice(0, shown);

  useLayoutEffect(() => setShown(0), [segment]);
  useEffect(() => {
    const media = window.matchMedia(REDUCED_MOTION);
    const update = (event: MediaQueryListEvent) => {
      if (event.matches) setShowFull(true);
      setReducedMotion(event.matches);
    };
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    if (!animating) return;
    const timer = window.setInterval(() => setShown((n) => nextLength(n, textRef.current)), TYPING_TICK_MS);
    return () => window.clearInterval(timer);
  }, [animating, segment]);

  useLayoutEffect(() => { onGrow(); }, [visible, status, onGrow]);

  return <>
    {visible && (status || animating
      ? <div className={reducedMotion ? undefined : 'ai-typing'}><RenderMd text={visible} /></div>
      : <RenderMd text={visible} />)}
    {status && <span className="ai-thinking" role="status">
      {reducedMotion ? `${status}…` : <>{status}<i>.</i><i>.</i><i>.</i></>}
    </span>}
    {animating && <button className="btn mt-2" onClick={() => setShowFull(true)}>Show full</button>}
  </>;
}
