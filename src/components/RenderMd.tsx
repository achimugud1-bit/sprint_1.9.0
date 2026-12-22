import { useState, type ReactNode } from 'react';
import { copyText } from '../lib/copyText';

function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative group my-2">
      <div className="flex items-center justify-between px-3 pt-1.5 pb-0 text-[10.5px] font-mono text-muted">
        <span>{lang || 'code'}</span>
        <button
          className="text-muted hover:text-green"
          onClick={() => {
            void copyText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1400);
          }}
        >
          {copied ? 'Copied ✓' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto bg-ink border border-line rounded-lg px-3 py-2.5 text-[12.5px] font-mono text-cream/90 leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
}

/** Inline markdown: **bold**, `code`, [text](url). */
function inline(text: string, base: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith('**')) {
      out.push(<strong key={`${base}-${i}`} className="text-cream font-semibold">{tok.slice(2, -2)}</strong>);
    } else if (tok.startsWith('`')) {
      out.push(
        <code key={`${base}-${i}`} className="font-mono text-[12px] bg-ink px-1 py-0.5 rounded border border-line text-amber break-words">
          {tok.slice(1, -1)}
        </code>,
      );
    } else {
      const mm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok);
      if (mm) {
        out.push(
          <a key={`${base}-${i}`} href={mm[2]} target="_blank" rel="noreferrer" className="text-green underline break-all">
            {mm[1]}
          </a>,
        );
      } else {
        out.push(tok);
      }
    }
    last = m.index + tok.length;
    i++;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function isSpecial(line: string): boolean {
  return /^```/.test(line.trim())
    || /^\s*\|.*\|\s*$/.test(line)
    || /^\s*\|[\s:|-]+\|\s*$/.test(line)
    || /^-{3,}\s*$/.test(line)
    || /^#{2,4}\s+/.test(line)
    || /^>\s?/.test(line)
    || /^\s*[-*]\s+(\[( |x|X)\]\s+)?/.test(line)
    || /^\s*\d+\.\s+/.test(line);
}

/** Guide body renderer — headings, bold, code, lists, checkboxes, quotes, rules. */
export default function RenderMd({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    if (/^```/.test(line.trim())) {
      const lang = line.trim().slice(3).trim();
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++; // closing fence
      blocks.push(<CodeBlock key={key++} lang={lang} code={buf.join('\n')} />);
      continue;
    }

    if (/^-{3,}\s*$/.test(line)) {
      blocks.push(<hr key={key++} className="border-0 border-t border-line my-3" />);
      i++;
      continue;
    }

    const h = /^(#{2,4})\s+(.*)$/.exec(line);
    if (h) {
      const lvl = h[1].length;
      const content = inline(h[2], `h${key}`);
      blocks.push(
        lvl <= 3
          ? <h4 key={key++} className="font-display font-bold text-[16px] mt-1 mb-1.5">{content}</h4>
          : <h5 key={key++} className="font-semibold text-[14px] mt-1 mb-1">{content}</h5>,
      );
      i++;
      continue;
    }

    if (/^>\s?/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^>\s?/, ''));
        i++;
        if (i < lines.length && lines[i].trim() === '' && i + 1 < lines.length && /^>\s?/.test(lines[i + 1])) {
          buf.push('');
          i++;
        }
      }
      blocks.push(
        <blockquote key={key++} className="border-l-2 border-green/60 pl-3 py-1 my-2 text-muted whitespace-pre-line text-[13px]">
          {inline(buf.join('\n'), `q${key}`)}
        </blockquote>,
      );
      continue;
    }

    const checkbox = /^\s*[-*]\s+\[( |x|X)\]\s+(.*)$/.exec(line);
    if (checkbox) {
      const items: { done: boolean; text: string }[] = [];
      while (i < lines.length) {
        const m = /^\s*[-*]\s+\[( |x|X)\]\s+(.*)$/.exec(lines[i]);
        if (!m) break;
        items.push({ done: m[1].toLowerCase() === 'x', text: m[2] });
        i++;
      }
      blocks.push(
        <ul key={key++} className="my-1.5 flex flex-col gap-1.5">
          {items.map((it, j) => (
            <li key={j} className="flex gap-2.5 items-start text-[13.5px]">
              <span className={`mt-[3px] w-[15px] h-[15px] shrink-0 rounded border grid place-items-center text-[10px] ${
                it.done ? 'bg-green border-green text-[var(--on-accent)]' : 'border-muted/70'
              }`}>{it.done ? '✓' : ''}</span>
              <span className={it.done ? 'line-through text-muted' : ''}>{inline(it.text, `cb${key}-${j}`)}</span>
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ''));
        i++;
        if (i < lines.length && lines[i].trim() === '' && i + 1 < lines.length && /^\s*[-*]\s+/.test(lines[i + 1])) i++;
      }
      blocks.push(
        <ul key={key++} className="my-1.5 pl-5 flex flex-col gap-1 list-disc marker:text-green text-[13.5px]">
          {items.map((t, j) => <li key={j} className="pl-1">{inline(t, `ul${key}-${j}`)}</li>)}
        </ul>,
      );
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i++;
        if (i < lines.length && lines[i].trim() === '' && i + 1 < lines.length && /^\s*\d+\.\s+/.test(lines[i + 1])) i++;
      }
      blocks.push(
        <ol key={key++} className="my-1.5 pl-5 flex flex-col gap-1 list-decimal marker:text-green marker:font-mono text-[13.5px]">
          {items.map((t, j) => <li key={j} className="pl-1">{inline(t, `ol${key}-${j}`)}</li>)}
        </ol>,
      );
      continue;
    }

    // markdown table: | a | b |  /  |---|---|  / rows…
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      const cells = (row: string): string[] =>
        row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const head = cells(line);
      i += 2; // skip header + separator
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|?\s*$/.test(lines[i]) && lines[i].includes('|')) {
        if (/^\s*\|[\s:|-]+\|\s*$/.test(lines[i])) { i++; break; }
        rows.push(cells(lines[i]));
        i++;
      }
      blocks.push(
        <div key={key++} className="my-2 overflow-x-auto border border-line rounded-lg">
          <table className="ai-table">
            <thead>
              <tr>{head.map((c, j) => <th key={j}>{inline(c, `th${key}-${j}`)}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>{head.map((_, ci) => <td key={ci}>{inline(r[ci] ?? '', `td${key}-${ri}-${ci}`)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // paragraph
    const buf = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !isSpecial(lines[i])) {
      buf.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={key++} className="my-1.5 text-[13.5px] leading-relaxed text-cream/90 whitespace-pre-line">
        {inline(buf.join('\n'), `p${key}`)}
      </p>,
    );
  }

  return <div>{blocks}</div>;
}
