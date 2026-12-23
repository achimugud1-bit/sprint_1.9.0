import { useEffect, useRef, useState } from 'react';
import { Download, ExternalLink, FilePlus2, FileText, Globe, Image, LoaderCircle, RefreshCw, Square, Trash2, X } from 'lucide-react';
import { extractDocText, isDocFile } from '../lib/docText';
import {
  activeBrowserSessionId, browserServiceUrl, resumeBrowserSession, runBrowserAction, startBrowserSession,
  onBrowserPageChange, stopBrowserSession, type BrowserPageState, type BrowserSession,
} from '../lib/browserService';
import { deleteWorkspaceFile, getWorkspaceFile, listWorkspaceFiles, saveWorkspaceFile, workspaceFileError, type WorkspaceFile } from '../lib/workspaceFiles';
import './AiWorkspace.css';

type FileMeta = Omit<WorkspaceFile, 'data'>;

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function liveViewAllowed(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (url.hostname === 'browserbase.com' || url.hostname.endsWith('.browserbase.com'));
  } catch { return false; }
}

export default function AiWorkspace({
  session, onSession, onAttach, onClose,
}: {
  session: BrowserSession | null;
  onSession: (next: BrowserSession | null) => void;
  onAttach: (file: File) => void;
  onClose: () => void;
}) {
  const [files, setFiles] = useState<FileMeta[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewText, setPreviewText] = useState('');
  const [url, setUrl] = useState('https://example.com');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const sessionRef = useRef(session);
  sessionRef.current = session;

  const refreshFiles = async () => {
    try { setFiles(await listWorkspaceFiles()); }
    catch { setNotice('Local workspace storage is unavailable in this browser.'); }
  };

  useEffect(() => { void refreshFiles(); }, []);

  useEffect(() => onBrowserPageChange((sessionId, page) => {
    const current = sessionRef.current;
    if (current?.sessionId !== sessionId) return;
    onSession({ ...current, page });
    setUrl(page.url);
  }), [onSession]);

  useEffect(() => {
    if (sessionRef.current) return;
    let live = true;
    void activeBrowserSessionId().then(async (id) => {
      if (!id) return;
      const restored = await resumeBrowserSession(id);
      if (live) onSession(restored);
    }).catch(() => {});
    return () => { live = false; };
  }, [onSession]);

  useEffect(() => {
    let live = true;
    let objectUrl: string | null = null;
    setPreviewText('');
    setPreviewUrl(null);
    if (!selectedId) return;
    void getWorkspaceFile(selectedId).then(async (row) => {
      if (!row) return;
      const file = new File([row.data], row.name, { type: row.type, lastModified: row.updatedAt });
      if (file.type.startsWith('image/')) objectUrl = URL.createObjectURL(file);
      else if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) objectUrl = URL.createObjectURL(file);
      else if (isDocFile(file)) setPreviewText(await extractDocText(file));
      if (live) setPreviewUrl(objectUrl);
      else if (objectUrl) URL.revokeObjectURL(objectUrl);
    }).catch((error) => { if (live) setNotice(error instanceof Error ? error.message : 'Could not preview this file.'); });
    return () => { live = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [selectedId]);

  const addFiles = async (input: FileList | File[] | null) => {
    if (!input) return;
    setNotice('');
    for (const file of Array.from(input)) {
      const error = workspaceFileError(file);
      if (error) { setNotice(`${file.name}: ${error}`); continue; }
      try {
        const row = await saveWorkspaceFile(file);
        setSelectedId(row.id);
      } catch (error) {
        setNotice(error instanceof Error ? error.message : 'Could not save this file locally.');
      }
    }
    await refreshFiles();
  };

  const attachFile = async (id: string) => {
    const row = await getWorkspaceFile(id);
    if (!row) { setNotice('That workspace file is no longer available.'); return; }
    onAttach(new File([row.data], row.name, { type: row.type, lastModified: row.updatedAt }));
    setNotice(`Attached ${row.name} to the current chat draft.`);
  };

  const removeFile = async (id: string) => {
    await deleteWorkspaceFile(id);
    if (selectedId === id) setSelectedId(null);
    await refreshFiles();
  };

  const start = async () => {
    setBusy(true); setNotice('Starting hosted browser…');
    try {
      const next = await startBrowserSession();
      onSession(next);
      setUrl(next.page.url || 'https://example.com');
      setNotice('Browser ready. Thiã can inspect and use ordinary page controls; you handle sensitive actions in the live view.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Could not start the browser.'); }
    finally { setBusy(false); }
  };

  const stop = async () => {
    if (!session) return;
    setBusy(true);
    try { await stopBrowserSession(session.sessionId); onSession(null); setNotice('Hosted browser stopped.'); }
    catch (error) { setNotice(error instanceof Error ? error.message : 'Could not stop the browser session.'); }
    finally { setBusy(false); }
  };

  const navigate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!session) return;
    setBusy(true); setNotice('Opening page…');
    try {
      const result = await runBrowserAction(session.sessionId, { action: 'navigate', url });
      if (result.page) onSession({ ...session, page: result.page });
      setNotice('Page opened.');
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Could not open that address.'); }
    finally { setBusy(false); }
  };

  const refresh = async () => {
    if (!session) return;
    setBusy(true);
    try {
      const result = await runBrowserAction(session.sessionId, { action: 'inspect' });
      if (result.page) onSession({ ...session, page: result.page });
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Could not inspect the current page.'); }
    finally { setBusy(false); }
  };

  const selected = files.find((file) => file.id === selectedId);
  const page: BrowserPageState | undefined = session?.page;

  return (
    <section className="ai-workspace" aria-label="AI workspace">
      <header className="ai-workspace-head">
        <div className="min-w-0"><h2>Workspace</h2><p>Files stay in this browser on this device.</p></div>
        <button className="ai-icon" onClick={onClose} aria-label="Close workspace"><X size={18} /></button>
      </header>
      <div className="ai-workspace-body">
        <aside className="ai-workspace-files" aria-label="Workspace files">
          <div className="ai-workspace-section-head">
            <h3>Files <span>{files.length}</span></h3>
            <button className="ai-icon" onClick={() => inputRef.current?.click()} aria-label="Add files" title="Add pictures or documents"><FilePlus2 size={17} /></button>
            <input ref={inputRef} type="file" accept="image/*,.pdf,.csv,.tsv,.txt,.md,.json,.log,.yaml,.yml" multiple hidden
              onChange={(event) => { void addFiles(event.target.files); event.target.value = ''; }} />
          </div>
          {files.length ? <div className="ai-workspace-file-list">
            {files.map((file) => <div key={file.id} className="ai-workspace-file" data-selected={file.id === selectedId || undefined}>
              <button onClick={() => setSelectedId(file.id)} aria-current={file.id === selectedId ? 'true' : undefined}>
                {file.type.startsWith('image/') ? <Image size={16} /> : <FileText size={16} />}
                <span><b>{file.name}</b><small>{formatSize(file.size)}</small></span>
              </button>
              <button className="ai-icon" onClick={() => void removeFile(file.id)} aria-label={`Remove ${file.name}`} title="Remove from workspace"><Trash2 size={15} /></button>
            </div>)}
          </div> : <button className="ai-workspace-empty" onClick={() => inputRef.current?.click()}><FilePlus2 size={20} /><span>Add pictures or PDFs</span></button>}
          {selected && <div className="ai-workspace-preview">
            <div className="ai-workspace-section-head"><h3 className="truncate" title={selected.name}>{selected.name}</h3>
              <button className="ai-icon" onClick={() => void attachFile(selected.id)} aria-label={`Attach ${selected.name} to chat`} title="Attach to chat"><ExternalLink size={16} /></button>
              {previewUrl && <a className="ai-icon" href={previewUrl} download={selected.name} aria-label={`Download ${selected.name}`} title="Download"><Download size={16} /></a>}
            </div>
            {previewUrl && selected.type.startsWith('image/') ? <img src={previewUrl} alt={selected.name} />
              : previewUrl && selected.name.toLowerCase().endsWith('.pdf') ? <iframe title={`Preview ${selected.name}`} src={previewUrl} />
                : previewText ? <pre>{previewText}</pre> : <p className="text-xs text-muted">Loading preview…</p>}
          </div>}
        </aside>

        <section className="ai-workspace-browser" aria-label="Hosted browser">
          <div className="ai-workspace-browser-head">
            <div className="ai-workspace-browser-title"><Globe size={16} /><span>{page?.title || 'Browser'}</span></div>
            {session ? <button className="btn" disabled={busy} onClick={() => void stop()} title="End hosted browser session"><Square size={14} /> Stop</button>
              : <button className="btn btn-primary" disabled={busy || !browserServiceUrl()} onClick={() => void start()} title={browserServiceUrl() ? 'Start a visible remote browser' : 'Browser service is not configured'}>
                {busy ? <LoaderCircle size={15} className="animate-spin" /> : <Globe size={15} />} Start browser
              </button>}
          </div>
          {session ? <>
            <form className="ai-workspace-address" onSubmit={(event) => void navigate(event)}>
              <input aria-label="Website address" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://example.com" />
              <button className="ai-icon" disabled={busy} type="submit" aria-label="Go to address"><ExternalLink size={16} /></button>
              <button className="ai-icon" disabled={busy} type="button" onClick={() => void refresh()} aria-label="Inspect current page"><RefreshCw size={16} /></button>
            </form>
            {liveViewAllowed(session.liveViewUrl) ? <iframe className="ai-workspace-live" title="Live hosted browser" src={session.liveViewUrl}
              sandbox="allow-same-origin allow-scripts" allow="clipboard-read; clipboard-write" />
              : <div className="ai-workspace-notice">The browser live-view address was not valid. Stop this session and start a new one.</div>}
            {page && <div className="ai-workspace-page-info"><strong>{page.url}</strong><span>{page.elements.length} controls detected</span></div>}
          </> : <div className="ai-workspace-browser-empty"><Globe size={26} /><h3>Live browser</h3>
            <p>Start a hosted session to browse beside Thiã. You can watch, click, and type in the live view.</p>
            {!browserServiceUrl() && <p className="ai-workspace-config-hint">The browser service URL is not set for this web deployment.</p>}
          </div>}
        </section>
      </div>
      {notice && <div className="ai-workspace-notice" role="status">{notice}</div>}
    </section>
  );
}
