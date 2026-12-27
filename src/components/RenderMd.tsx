import { useState, type ReactNode } from 'react';
import { copyText } from '../lib/copyText';
import { safeMarkdownHref } from '../shared/lib/security/safeMarkdownHref.mjs';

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

/** Decode common HTML entities into plain text safely (React escapes output). */
function decodeSafeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(/&(?:nbsp|amp|lt|gt|quot|apos|#39|#x27|#(\d{1,7})|#x([\da-f]{1,6}));/gi, (full, dec: string | undefined, hex: string | undefined) => {
    const lower = full.toLowerCase();
    if (lower === '&nbsp;') return ' ';
    if (lower === '&amp;') return '&';
    if (lower === '&lt;') return '<';
    if (lower === '&gt;') return '>';
    if (lower === '&quot;') return '"';
    if (lower === '&apos;' || lower === '&#39;' || lower === '&#x27;') return "'";
    const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : NaN;
    if (Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)) {
      return String.fromCodePoint(code);
    }
    return full;
  });
}

/** Inline markdown: **bold**, `code`, [text](url), <br>, and safe HTML entities. */
export function renderInlineMarkdown(text: string, base: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\)|<br\s*\/?>)/gi;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(decodeSafeEntities(text.slice(last, m.index)));
    const tok = m[0];
    if (/^<br\s*\/?>$/i.test(tok)) {
      out.push(<br key={`${base}-${i}`} />);
    } else if (tok.startsWith('**')) {
      out.push(<strong key={`${base}-${i}`} className="text-cream font-semibold">{decodeSafeEntities(tok.slice(2, -2))}</strong>);
    } else if (tok.startsWith('`')) {
      out.push(
        <code key={`${base}-${i}`} className="font-mono text-[12px] bg-ink px-1 py-0.5 rounded border border-line text-amber break-words">
          {tok.slice(1, -1)}
        </code>,
      );
    } else {
      const mm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok);
      if (mm) {
        const safeHref = safeMarkdownHref(mm[2]);
        if (safeHref) {
          out.push(
            <a key={`${base}-${i}`} href={safeHref} target="_blank" rel="noopener noreferrer" className="text-green underline break-all">
              {decodeSafeEntities(mm[1])}
            </a>,
          );
        } else {
          // Keep the label visible, but never make a dangerous URL clickable.
          out.push(decodeSafeEntities(mm[1]));
        }
      } else {
        out.push(tok);
      }
    }
    last = m.index + tok.length;
    i++;
  }
  if (last < text.length) out.push(decodeSafeEntities(text.slice(last)));
  return out;
}

function splitTableRow(row: string): string[] {
  let trimmed = row.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '\\' && trimmed[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (ch === '`') {
      inCode = !inCode;
      cur += ch;
    } else if (ch === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

type ColAlign = 'left' | 'center' | 'right' | undefined;
function parseAlignments(sep: string): ColAlign[] {
  return splitTableRow(sep).map((part) => {
    const s = part.trim();
    const left = s.startsWith(':');
    const right = s.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return undefined;
  });
}

const BR_SPLIT_RE = /<br\s*\/?>/gi;
const CELL_BULLET_RE = /^[•●▪]\s+/;
const CELL_NUM_RE = /^(\d+)\.\s+/;

function hasBreakOutsideCode(text: string): boolean {
  const stripped = text.replace(/`[^`]+`/g, '');
  return /<br\s*\/?>/i.test(stripped);
}

function renderTableCell(text: string, base: string): ReactNode {
  if (!hasBreakOutsideCode(text)) {
    return <>{renderInlineMarkdown(text, base)}</>;
  }
  const segments = text.split(BR_SPLIT_RE).map((s) => s.trim()).filter(Boolean);
  if (segments.length >= 2 && segments.every((s) => CELL_BULLET_RE.test(s))) {
    return (
      <ul className="ai-cell-list">
        {segments.map((item, j) => (
          <li key={j}>
            <span className="ai-cell-bullet" aria-hidden="true">•</span>
            <span>{renderInlineMarkdown(item.replace(CELL_BULLET_RE, ''), `${base}-${j}`)}</span>
          </li>
        ))}
      </ul>
    );
  }
  if (segments.length >= 2 && segments.every((s) => CELL_NUM_RE.test(s))) {
    return (
      <ol className="ai-cell-list ai-cell-list-num">
        {segments.map((item, j) => {
          const match = CELL_NUM_RE.exec(item)!;
          return (
            <li key={j}>
              <span className="ai-cell-bullet" aria-hidden="true">{match[1]}.</span>
              <span>{renderInlineMarkdown(item.slice(match[0].length), `${base}-${j}`)}</span>
            </li>
          );
        })}
      </ol>
    );
  }
  return <>{renderInlineMarkdown(text, base)}</>;
}

const TABLE_SEP_RE = /^\s*\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)*\|?\s*$/;
const isTableHeaderRow = (line: string) => /^\s*\|.*\|\s*$/.test(line);
const isTableBodyRow = (line: string) => /^\s*\|.+/.test(line) && line.indexOf('|', line.indexOf('|') + 1) >= 0;

function isSpecial(line: string): boolean {
  return /^```/.test(line.trim())
    || isTableHeaderRow(line)
    || (line.includes('|') && TABLE_SEP_RE.test(line) && line.includes('-'))
    || /^(-{3,}|(\*{3,}|_{3,}))\s*$/.test(line)
    || /^#{1,4}\s+/.test(line)
    || /^>\s?/.test(line)
    || /^\s*[-*•]\s+(\[( |x|X)\]\s+)?/.test(line)
    || /^\s*\d+\.\s+/.test(line);
}

/** Guide & chat markdown renderer — headings, bold, code, lists, checkboxes, quotes, rules, tables. */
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

    if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      blocks.push(<hr key={key++} className="border-0 border-t border-line my-3" />);
      i++;
      continue;
    }

    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      const lvl = h[1].length;
      const content = renderInlineMarkdown(h[2], `h${key}`);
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
          {renderInlineMarkdown(buf.join('\n'), `q${key}`)}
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
              <span className={it.done ? 'line-through text-muted' : ''}>{renderInlineMarkdown(it.text, `cb${key}-${j}`)}</span>
            </li>
          ))}
        </ul>,
      );
      continue;
    }

    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i]) && !/^\s*[-*]\s+\[( |x|X)\]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*•]\s+/, ''));
        i++;
        if (i < lines.length && lines[i].trim() === '' && i + 1 < lines.length && /^\s*[-*•]\s+/.test(lines[i + 1])) i++;
      }
      blocks.push(
        <ul key={key++} className="my-1.5 pl-5 flex flex-col gap-1 list-disc marker:text-green text-[13.5px]">
          {items.map((t, j) => <li key={j} className="pl-1">{renderInlineMarkdown(t, `ul${key}-${j}`)}</li>)}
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
          {items.map((t, j) => <li key={j} className="pl-1">{renderInlineMarkdown(t, `ol${key}-${j}`)}</li>)}
        </ol>,
      );
      continue;
    }

    // markdown table: | a | b |  /  |---|---|  / rows…
    if (isTableHeaderRow(line) && i + 1 < lines.length && lines[i + 1].includes('-') && TABLE_SEP_RE.test(lines[i + 1])) {
      const head = splitTableRow(line);
      const aligns = parseAlignments(lines[i + 1]);
      i += 2; // skip header + separator
      const rows: string[][] = [];
      while (i < lines.length && isTableBodyRow(lines[i])) {
        if (lines[i].includes('-') && TABLE_SEP_RE.test(lines[i])) { i++; continue; }
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      const colCount = Math.max(head.length, ...rows.map((r) => r.length));
      const tableKey = key++;
      blocks.push(
        <div key={tableKey} className="ai-table-wrap">
          <table className="ai-table">
            <thead>
              <tr>
                {Array.from({ length: colCount }, (_, ci) => (
                  <th key={ci} data-align={aligns[ci]}>{renderInlineMarkdown(head[ci] ?? '', `th${tableKey}-${ci}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {Array.from({ length: colCount }, (_, ci) => (
                    <td key={ci} data-align={aligns[ci]}>{renderTableCell(r[ci] ?? '', `td${tableKey}-${ri}-${ci}`)}</td>
                  ))}
                </tr>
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
        {renderInlineMarkdown(buf.join('\n'), `p${key}`)}
      </p>,
    );
  }

  return <div>{blocks}</div>;
}
