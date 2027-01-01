import { useLayoutEffect, useState, type CSSProperties } from 'react';

import { measureKeyboard, type KeyboardState } from './keyboardViewport';

export function useChatViewport() {
  const [view, setView] = useState<{ height: number | null; top: number; open: boolean }>({ height: null, top: 0, open: false });
  useLayoutEffect(() => {
    const vv = window.visualViewport;
    let previous: KeyboardState | undefined;
    let frame = 0;
    const update = () => {
      const field = document.activeElement;
      const editing = field instanceof HTMLElement && (field.isContentEditable || field.matches(
        'textarea, input:not([type]), input:is([type=text], [type=search], [type=email], [type=number], [type=password], [type=url], [type=tel])',
      ));
      const zoomed = vv && Math.abs(vv.scale - 1) > 0.05;
      const height = Math.round(!zoomed && vv ? vv.height : window.innerHeight);
      const top = Math.round(!zoomed && vv ? vv.offsetTop : 0);
      if (!zoomed) previous = measureKeyboard(previous, {
        width: window.innerWidth, height, layoutHeight: window.innerHeight, editing,
      });
      const next = { height: zoomed ? null : height, top, open: previous?.open ?? false };
      setView((old) => old.height === next.height && old.top === next.top && old.open === next.open ? old : next);
    };
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(update); };
    update();
    window.addEventListener('resize', schedule);
    vv?.addEventListener('resize', schedule);
    vv?.addEventListener('scroll', schedule);
    document.addEventListener('focusin', schedule);
    document.addEventListener('focusout', schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', schedule);
      vv?.removeEventListener('resize', schedule);
      vv?.removeEventListener('scroll', schedule);
      document.removeEventListener('focusin', schedule);
      document.removeEventListener('focusout', schedule);
    };
  }, []);
  return {
    keyboardOpen: view.open,
    viewportStyle: view.height === null ? undefined : {
      '--ai-visible-height': `${view.height}px`, '--ai-visible-top': `${view.top}px`,
    } as CSSProperties,
  };
}
