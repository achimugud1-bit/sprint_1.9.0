import { useState, type ChangeEvent } from 'react';
import { useApp } from '../lib/AppContext';
import { canonicalName, validateEvidenceFile } from '../lib/logic';
import { getEvidence, putEvidence } from '../lib/storage';

interface Props {
  path: string; // canonical evidence path from the guide, e.g. sprint/02-proof/2026-12-21_d01_portfolio-screenshot.png
  label?: string;
}

/**
 * Saves a file under the exact name from the guide's evidence path.
 * Success is recorded only after the file has been written to device storage.
 */
export default function EvidenceUpload({ path, label = 'Upload' }: Props) {
  const { state, update } = useApp();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const name = canonicalName(path);
  const record = state.evidence[path];
  const extension = path.slice(path.lastIndexOf('.'));
  const relative = path.replace(/^sprint\//, '');
  const displayPath = `${state.folderPath}${relative}`;

  async function onPick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow picking the same file again
    if (!file) return;

    const problem = validateEvidenceFile(file.name, path);
    if (problem) {
      setError(problem);
      return;
    }

    setBusy(true);
    setError(null);
    try {
      await putEvidence(path, new Blob([file], { type: file.type }));
      const savedAt = new Date().toISOString();
      update((s) => ({
        ...s,
        evidence: { ...s.evidence, [path]: { fileName: name, savedAt, size: file.size } },
      }));
    } catch {
      setError('This file could not be saved on the device. Nothing was recorded. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function onDownload() {
    setError(null);
    try {
      const blob = await getEvidence(path);
      if (!blob) {
        setError('The saved file is missing from device storage. Upload it again.');
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name; // exact guide file name
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError('Could not read the saved file.');
    }
  }

  return (
    <div className="mt-2 space-y-1 rounded-xl border border-paper/10 p-2 text-xs">
      <div className="break-all font-mono text-paper/60">{displayPath}</div>
      <div className="flex flex-wrap items-center gap-2">
        <label
          className={`btn btn-amber cursor-pointer ${busy ? 'pointer-events-none opacity-40' : ''}`}
          aria-label={`${label} evidence ${name}`}
        >
          {busy ? 'Saving…' : record ? 'Replace file' : label}
          <input type="file" accept={extension} onChange={onPick} className="hidden" />
        </label>
        {record && (
          <>
            <span className="text-shopify">Saved {new Date(record.savedAt).toLocaleDateString()}</span>
            <button type="button" className="btn text-xs" onClick={onDownload}>
              Download
            </button>
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="text-amber">
          {error}
        </p>
      )}
    </div>
  );
}
