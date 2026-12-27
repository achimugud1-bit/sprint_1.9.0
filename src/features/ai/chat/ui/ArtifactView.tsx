import { useMemo, useState } from 'react';
import { Copy, FileCode, FileText, Sheet, X } from 'lucide-react';
import { extractArtifacts, type Artifact } from '../model/artifacts';
import RenderMd from '../../../../shared/components/RenderMd';

/** Naive CSV → cells (handles quoted fields with "" escapes). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

function CsvTable({ code }: { code: string }) {
  const rows = useMemo(() => parseCsv(code), [code]);
  const head = rows[0] ?? [];
  const body = rows.slice(1);
  return (
    <div className="overflow-x-auto border border-line rounded-lg my-1">
      <table className="ai-table">
        <thead><tr>{head.map((c, j) => <th key={j}>{c}</th>)}</tr></thead>
        <tbody>
          {body.map((r, i) => (
            <tr key={i}>{head.map((_, j) => <td key={j}>{r[j] ?? ''}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const LANG_META = {
  html: { icon: FileCode, label: 'Web page' },
  csv: { icon: Sheet, label: 'Spreadsheet' },
  md: { icon: FileText, label: 'Document' },
} as const;

/** Full-screen in-app viewer for an artifact (the lightweight workspace). */
export default function ArtifactView({ artifact, onClose }: { artifact: Artifact; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const Meta = LANG_META[artifact.lang];
  const Icon = Meta.icon;

  return (
    <div className="ai-viewer" role="dialog" aria-label={artifact.title}>
      <div className="ai-viewer-head">
        <span className="ai-viewer-badge"><Icon size={14} /> {Meta.label}</span>
        <span className="truncate flex-1 text-[13.5px] font-semibold">{artifact.title}</span>
        <button
          className="ai-icon"
          title="Copy source"
          onClick={() => {
            void navigator.clipboard?.writeText(artifact.code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1400);
          }}
        >
          {copied ? <span className="text-[11px] text-green">✓</span> : <Copy size={15} />}
        </button>
        <button className="ai-icon" title="Close" onClick={onClose}><X size={17} /></button>
      </div>
      <div className="ai-viewer-body">
        {artifact.lang === 'html' ? (
          <iframe
            title={artifact.title}
            srcDoc={artifact.code}
            sandbox="allow-scripts"
            className="ai-viewer-frame"
          />
        ) : artifact.lang === 'csv' ? (
          <CsvTable code={artifact.code} />
        ) : (
          <RenderMd text={artifact.code} />
        )}
      </div>
    </div>
  );
}

/** Tappable artifact cards shown under an assistant reply. */
export function ArtifactCards({ text, onOpen }: { text: string; onOpen: (a: Artifact) => void }) {
  const arts = extractArtifacts(text);
  if (!arts.length) return null;
  return (
    <div className="ai-artifact-row">
      {arts.map((a, i) => {
        const Icon = LANG_META[a.lang].icon;
        return (
          <button key={i} className="ai-artifact-card" onClick={() => onOpen(a)}>
            <Icon size={16} className="text-green shrink-0" />
            <span className="min-w-0 text-left">
              <b className="block truncate text-[12.5px] text-cream">{a.title}</b>
              <small className="block text-[10.5px] text-muted font-mono">{a.lang} · tap to open</small>
            </span>
          </button>
        );
      })}
    </div>
  );
}
