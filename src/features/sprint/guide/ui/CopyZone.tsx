import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react';
import { useStore } from '../../../../store/useStore';
import { copyText } from '../../../../lib/copyText';
import { wordAt } from '../model/guideEdit';

/** Text inside: highlight to copy it, or tap one word to copy that word. */
export default function CopyZone({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const hadSelection = useRef(false);

  const copy = async (text: string) => {
    const ok = await copyText(text);
    const short = text.length > 32 ? `${text.slice(0, 32)}…` : text;
    useStore.getState().toast(ok ? `Copied: ${short}` : 'Could not copy');
  };

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = '';
    const onChange = () => {
      clearTimeout(timer);
      // wait until the selection handles stop moving
      timer = setTimeout(() => {
        const sel = window.getSelection();
        const text = sel?.toString().trim() ?? '';
        if (!text) { last = ''; return; }
        const box = ref.current;
        if (!box || !sel?.anchorNode || !sel.focusNode) return;
        if (!box.contains(sel.anchorNode) || !box.contains(sel.focusNode) || text === last) return;
        last = text;
        void copy(text);
      }, 600);
    };
    document.addEventListener('selectionchange', onChange);
    return () => { clearTimeout(timer); document.removeEventListener('selectionchange', onChange); };
  }, []);

  const onClick = (e: MouseEvent) => {
    // a tap that only clears a highlight should not copy anything
    if (hadSelection.current || window.getSelection()?.toString()) return;
    if ((e.target as HTMLElement).closest('a, button, input, textarea')) return;
    const doc = document as Document & {
      caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    };
    const range = doc.caretRangeFromPoint?.(e.clientX, e.clientY);
    const pos = range ? null : doc.caretPositionFromPoint?.(e.clientX, e.clientY);
    const node = range?.startContainer ?? pos?.offsetNode;
    let offset = range?.startOffset ?? pos?.offset ?? 0;
    if (!node || node.nodeType !== Node.TEXT_NODE || !ref.current?.contains(node)) return;
    const text = node.textContent ?? '';
    // make sure the finger is on the character, not on blank space beside it
    const hit = (i: number) => {
      if (i < 0 || i >= text.length) return false;
      const r = document.createRange();
      r.setStart(node, i);
      r.setEnd(node, i + 1);
      return Array.from(r.getClientRects()).some((b) =>
        e.clientX >= b.left - 2 && e.clientX <= b.right + 2 && e.clientY >= b.top - 2 && e.clientY <= b.bottom + 2);
    };
    if (!hit(offset)) offset -= 1;
    if (!hit(offset)) return;
    const word = wordAt(text, offset);
    if (word) void copy(word);
  };

  return (
    <div
      ref={ref}
      className="c-copy"
      onPointerDown={() => { hadSelection.current = Boolean(window.getSelection()?.toString()); }}
      onClick={onClick}
    >
      {children}
    </div>
  );
}
