import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Download, ExternalLink, FilePlus2, FileText, Globe, Image, LoaderCircle, Maximize2, Minimize2, PanelLeftClose, PanelLeftOpen, RefreshCw, ShieldCheck, ShieldOff, Square, Trash2, X } from 'lucide-react';
import { extractDocText, isDocFile } from '../../../../lib/docText';
import {
  activeBrowserSessionId, browserServiceUrl, getBrowserDownload, listBrowserDownloads, resumeBrowserSession, runBrowserAction, startBrowserSession, uploadWorkspaceFileToBrowser,
  onBrowserPageChange, stopBrowserSession, type BrowserPageState, type BrowserSession,
} from '../../client/browserService';
import { deleteWorkspaceFile, getWorkspaceFile, getWorkspaceScope, listWorkspaceFiles, saveWorkspaceFile, workspaceFileError, type WorkspaceFile } from '../api/workspaceFiles';
import { browserActivity, browserOrigin, onBrowserActivity, recordBrowserActivity, setBrowserSiteTrusted, trustedBrowserOrigins } from '../../client/browserPreferences';
import { stripAnsiCodes, summarizeBrowserError } from '../../client/browserErrors';
import { onAuthChange, onSupabaseConfigChange } from '../../../../lib/supabase';
import { useAiRuns, browserOwnerChatId } from '../../../ai/runner/model/aiRunner';
import type { BrowserDownload } from '../../client/browserService';
import './AiWorkspace.css';

type FileMeta = Omit<WorkspaceFile, 'data' | 'ownerScope'>;

function formatSize(bytes: number | null) {
  if (bytes === null) return 'Size unknown';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function liveViewAllowed(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && (url.hostname === 'app.hyperbrowser.ai' || url.hostname.endsWith('.hyperbrowser.ai') || /^dp-[a-z0-9-]+\.hxproxy\.io$/.test(url.hostname));
  } catch { return false; }
}

export default function AiWorkspace({
  session, onSession, onAttach, onClose, fullView, onToggleFullView,
}: {
  session: BrowserSession | null;
  onSession: (next: BrowserSession | null) => void;
  onAttach: (file: File) => void;
  onClose: () => void;
  fullView: boolean;
  onToggleFullView: () => void;
}) {
  const [files, setFiles] = useState<FileMeta[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewText, setPreviewText] = useState('');
  const [url, setUrl] = useState('https://example.com');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [fileColumnPercent, setFileColumnPercent] = useState(() => {
    const saved = Number(localStorage.getItem('sc.aiWorkspace.filesPercent'));
    return Number.isFinite(saved) && saved >= 12 && saved <= 45 ? saved : 25;
  });
  const [filesCollapsed, setFilesCollapsed] = useState(() => localStorage.getItem('sc.aiWorkspace.filesCollapsed') === 'true');
  const [trustedOrigins, setTrustedOrigins] = useState(() => trustedBrowserOrigins());
  const [activities, setActivities] = useState(() => browserActivity());
  const [confirmUpload, setConfirmUpload] = useState(false);
  const [uploadInputIndex, setUploadInputIndex] = useState(0);
  const [remoteDownloads, setRemoteDownloads] = useState<BrowserDownload[]>([]);
  const [downloadsOpen, setDownloadsOpen] = useState(false);
  const [transferBusy, setTransferBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const filesRevision = useRef(0);
  const projectRevision = useRef(0);
  const sessionRef = useRef(session);
  const filesDrag = useRef<{ x: number; percent: number; width: number } | null>(null);
  sessionRef.current = session;

  const setFileColumn = (percent: number) => {
    const value = Math.max(12, Math.min(45, percent));
    setFileColumnPercent(value);
    try { localStorage.setItem('sc.aiWorkspace.filesPercent', String(value)); } catch { /* keep the in-memory layout */ }
  };

  const toggleFiles = () => setFilesCollapsed((collapsed) => {
    const next = !collapsed;
    try { localStorage.setItem('sc.aiWorkspace.filesCollapsed', String(next)); } catch { /* keep the in-memory layout */ }
    return next;
  });

  const refreshFiles = async (revision = filesRevision.current) => {
    try {
      const next = await listWorkspaceFiles();
      if (revision === filesRevision.current) setFiles(next);
    } catch (error) {
      if (revision === filesRevision.current) {
        setNotice(error instanceof Error ? error.message : 'Local workspace storage is unavailable in this browser.');
      }
    }
  };

  useEffect(() => {
    let live = true;
    let unsubscribeAuth = () => {};
    const authIdentity = { uid: undefined as string | null | undefined };
    const refreshForCurrentOwner = () => {
      const revision = ++filesRevision.current;
      setFiles([]);
      setSelectedId(null);
      setPreviewText('');
      setPreviewUrl(null);
      setNotice('');
      void refreshFiles(revision);
    };
    const resetBrowserForOwnerChange = (message: string) => {
      projectRevision.current += 1;
      onSession(null);
      setRemoteDownloads([]);
      setDownloadsOpen(false);
      setConfirmUpload(false);
      setUrl('https://example.com');
      setNotice(message);
    };
    const subscribeAuth = () => {
      unsubscribeAuth = onAuthChange((_email, uid) => {
        if (!live) return;
        if (authIdentity.uid !== undefined && authIdentity.uid !== uid) {
          resetBrowserForOwnerChange('Cloud account changed. Start a new hosted browser session.');
        }
        authIdentity.uid = uid;
        refreshForCurrentOwner();
      });
    };
    refreshForCurrentOwner();
    subscribeAuth();
    const unsubscribeConfig = onSupabaseConfigChange(() => {
      if (!live) return;
      resetBrowserForOwnerChange('Cloud project changed. Start a new hosted browser session.');
      authIdentity.uid = undefined;
      refreshForCurrentOwner();
      // Config changes disconnect the old Supabase client; subscribe to the new one.
      unsubscribeAuth();
      subscribeAuth();
    });
    return () => {
      live = false;
      filesRevision.current += 1;
      unsubscribeAuth();
      unsubscribeConfig();
    };
  }, []);

  useEffect(() => onBrowserActivity(() => setActivities(browserActivity())), []);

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
    const revision = projectRevision.current;
    setNotice('');
    try {
      const ownerScope = await getWorkspaceScope();
      if (revision !== projectRevision.current) return;
      for (const file of Array.from(input)) {
        if (revision !== projectRevision.current) return;
        const error = workspaceFileError(file);
        if (error) { setNotice(`${file.name}: ${error}`); continue; }
        try {
          const row = await saveWorkspaceFile(file, ownerScope);
          if (revision !== projectRevision.current) return;
          setSelectedId(row.id);
        } catch (error) {
          if (revision !== projectRevision.current) return;
          setNotice(error instanceof Error ? error.message : 'Could not save this file locally.');
        }
      }
      if (revision === projectRevision.current) await refreshFiles();
    } catch (error) {
      if (revision === projectRevision.current) setNotice(error instanceof Error ? error.message : 'Could not save this file locally.');
    }
  };

  const attachFile = async (id: string) => {
    const revision = projectRevision.current;
    try {
      const row = await getWorkspaceFile(id);
      if (revision !== projectRevision.current) return;
      if (!row) { setNotice('That workspace file is no longer available.'); return; }
      onAttach(new File([row.data], row.name, { type: row.type, lastModified: row.updatedAt }));
      setNotice(`Attached ${row.name} to the current chat draft.`);
    } catch (error) {
      if (revision === projectRevision.current) setNotice(error instanceof Error ? error.message : 'Could not attach this file.');
    }
  };

  const removeFile = async (id: string) => {
    const revision = projectRevision.current;
    try {
      await deleteWorkspaceFile(id);
      if (revision !== projectRevision.current) return;
      if (selectedId === id) setSelectedId(null);
      await refreshFiles();
    } catch (error) {
      if (revision === projectRevision.current) setNotice(error instanceof Error ? error.message : 'Could not remove this file.');
    }
  };

  const start = async () => {
    const revision = projectRevision.current;
    setBusy(true); setNotice('Starting hosted browser…');
    try {
      const next = await startBrowserSession();
      if (revision !== projectRevision.current) return;
      onSession(next);
      setUrl(next.page.url || 'https://example.com');
      setNotice('Browser ready. Thiã can inspect and use ordinary page controls; you handle sensitive actions in the live view.');
    } catch (error) {
      if (revision === projectRevision.current) setNotice(summarizeBrowserError(error instanceof Error ? error.message : String(error), 'navigate'));
    }
    finally { setBusy(false); }
  };

  const stop = async () => {
    if (!session) return;
    const revision = projectRevision.current;
    setBusy(true);
    try {
      await stopBrowserSession(session.sessionId);
      if (revision !== projectRevision.current) return;
      onSession(null); setNotice('Hosted browser stopped.');
    } catch (error) {
      if (revision !== projectRevision.current) return;
      setNotice(summarizeBrowserError(error instanceof Error ? error.message : String(error)));
    }
    finally { setBusy(false); }
  };

  const navigate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!session) return;
    const revision = projectRevision.current;
    setBusy(true); setNotice('Opening page…');
    try {
      const result = await runBrowserAction(session.sessionId, { action: 'navigate', url });
      if (revision !== projectRevision.current) return;
      if (result.page) onSession({ ...session, page: result.page });
      recordBrowserActivity({ sessionId: session.sessionId, action: 'navigate', site: browserOrigin(result.page?.url ?? url) ?? '', result: 'done' });
      setNotice('Page opened.');
    } catch (error) {
      if (revision !== projectRevision.current) return;
      recordBrowserActivity({ sessionId: session.sessionId, action: 'navigate', site: browserOrigin(url) ?? '', result: 'failed' });
      setNotice(summarizeBrowserError(error instanceof Error ? error.message : String(error), 'navigate'));
    }
    finally { setBusy(false); }
  };

  const refresh = async () => {
    if (!session) return;
    const revision = projectRevision.current;
    setBusy(true);
    try {
      const result = await runBrowserAction(session.sessionId, { action: 'inspect' });
      if (revision !== projectRevision.current) return;
      if (result.page) onSession({ ...session, page: result.page });
      recordBrowserActivity({ sessionId: session.sessionId, action: 'inspect', site: browserOrigin(result.page?.url ?? '') ?? '', result: 'done' });
    } catch (error) {
      if (revision !== projectRevision.current) return;
      recordBrowserActivity({ sessionId: session.sessionId, action: 'inspect', site: browserOrigin(page?.url ?? '') ?? '', result: 'failed' });
      setNotice(summarizeBrowserError(error instanceof Error ? error.message : String(error), 'inspect'));
    }
    finally { setBusy(false); }
  };

  const loadDownloads = async () => {
    if (!session) return;
    const revision = projectRevision.current;
    setTransferBusy(true);
    try {
      const downloads = await listBrowserDownloads(session.sessionId);
      if (revision !== projectRevision.current) return;
      setRemoteDownloads(downloads);
      setDownloadsOpen(true);
      setNotice('Choose which site download to add to your local workspace.');
    } catch (error) {
      if (revision === projectRevision.current) setNotice(stripAnsiCodes(error instanceof Error ? error.message : String(error)).trim() || 'Could not list site downloads.');
    }
    finally { setTransferBusy(false); }
  };

  const sendSelectedFile = async () => {
    if (!session || !selected || !siteOrigin) return;
    const revision = projectRevision.current;
    setTransferBusy(true);
    try {
      const local = await getWorkspaceFile(selected.id);
      if (revision !== projectRevision.current) return;
      if (!local) throw new Error('That workspace file is no longer available.');
      const file = new File([local.data], local.name, { type: local.type, lastModified: local.updatedAt });
      const nextPage = await uploadWorkspaceFileToBrowser(session.sessionId, file, uploadInputIndex);
      if (revision !== projectRevision.current) return;
      onSession({ ...session, page: nextPage });
      setUrl(nextPage.url);
      recordBrowserActivity({ sessionId: session.sessionId, action: 'upload', site: siteOrigin, result: 'done' });
      setNotice(`Sent ${file.name} to ${siteOrigin}. The website may now process it.`);
      setConfirmUpload(false);
    } catch (error) {
      if (revision !== projectRevision.current) return;
      recordBrowserActivity({ sessionId: session.sessionId, action: 'upload', site: siteOrigin, result: 'failed' });
      setNotice(stripAnsiCodes(error instanceof Error ? error.message : String(error)).trim() || 'Could not send this file to the site.');
    } finally { setTransferBusy(false); }
  };

  const saveDownload = async (download: BrowserDownload) => {
    if (!session) return;
    const revision = projectRevision.current;
    setTransferBusy(true);
    try {
      const ownerScope = await getWorkspaceScope();
      if (revision !== projectRevision.current) return;
      const file = await getBrowserDownload(session.sessionId, download.id);
      if (revision !== projectRevision.current) return;
      const saved = await saveWorkspaceFile(file, ownerScope);
      if (revision !== projectRevision.current) return;
      const nextFiles = await listWorkspaceFiles();
      if (revision !== projectRevision.current) return;
      setFiles(nextFiles);
      setSelectedId(saved.id);
      recordBrowserActivity({ sessionId: session.sessionId, action: 'download', site: siteOrigin ?? '', result: 'done' });
      setNotice(`Saved ${file.name} to this device’s workspace. It was not attached to chat.`);
    } catch (error) {
      if (revision !== projectRevision.current) return;
      recordBrowserActivity({ sessionId: session.sessionId, action: 'download', site: siteOrigin ?? '', result: 'failed' });
      setNotice(stripAnsiCodes(error instanceof Error ? error.message : String(error)).trim() || 'Could not save this browser download.');
    } finally { setTransferBusy(false); }
  };

  const selected = files.find((file) => file.id === selectedId);
  const page: BrowserPageState | undefined = session?.page;
  const siteOrigin = page ? browserOrigin(page.url) : null;
  const siteTrusted = Boolean(siteOrigin && trustedOrigins.includes(siteOrigin));
  const fileInputs = page?.elements.filter((element) => element.tag === 'input' && element.type === 'file') ?? [];
  const sessionActivities = activities.filter((entry) => entry.sessionId === session?.sessionId);
  const liveRuns = useAiRuns();
  const browserRun = liveRuns.find((run) => run.browser);
  const otherChatHoldsBrowser = Boolean(browserOwnerChatId()) && !browserRun;

  const toggleSitePermission = () => {
    if (!siteOrigin) return;
    try {
      const next = setBrowserSiteTrusted(siteOrigin, !siteTrusted);
      setTrustedOrigins(next);
      setNotice(siteTrusted ? `Removed Thiã's ordinary-control permission for ${siteOrigin}.` : `Thiã can now use ordinary controls on ${siteOrigin}. Sensitive actions still require you.`);
    } catch (error) { setNotice(error instanceof Error ? error.message : 'Could not save this site permission.'); }
  };

  return (
    <section className="ai-workspace" aria-label="AI workspace">
      <header className="ai-workspace-head">
        <div className="min-w-0"><h2>Workspace</h2><p>Files stay in this browser on this device.</p></div>
        <button className="ai-icon" onClick={onClose} aria-label="Close workspace"><X size={18} /></button>
      </header>
      <div className="ai-workspace-body" data-files-collapsed={filesCollapsed ? '' : undefined}
        style={{ '--ai-files-width': `${fileColumnPercent}%` } as CSSProperties}>
        <aside className="ai-workspace-files" aria-label="Workspace files">
          <div className="ai-workspace-section-head">
            <h3>Files <span>{files.length}</span></h3>
            <button className="c-pill cursor-pointer ai-files-toggle" onClick={toggleFiles} aria-expanded={!filesCollapsed}
              aria-label={filesCollapsed ? 'Show files panel' : 'Hide files panel'} title={filesCollapsed ? 'Show files panel' : 'Hide files panel'}>
              {filesCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
              {filesCollapsed ? 'Show' : 'Hide'}
            </button>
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

        <div
          className="ai-resize-divider ai-files-resize"
          role="separator" aria-label="Resize files and browser panels" aria-orientation="vertical"
          aria-valuemin={12} aria-valuemax={45} aria-valuenow={Math.round(fileColumnPercent)}
          aria-valuetext={`${Math.round(fileColumnPercent)} percent for files`} tabIndex={0}
          onPointerDown={(event) => {
            const width = event.currentTarget.parentElement?.getBoundingClientRect().width ?? 0;
            filesDrag.current = { x: event.clientX, percent: fileColumnPercent, width };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            const drag = filesDrag.current;
            if (drag && drag.width) setFileColumn(drag.percent + (event.clientX - drag.x) / drag.width * 100);
          }}
          onPointerUp={() => { filesDrag.current = null; }}
          onPointerCancel={() => { filesDrag.current = null; }}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            setFileColumn(fileColumnPercent + (event.key === 'ArrowLeft' ? -5 : 5));
          }}
        />

        <section className="ai-workspace-browser" aria-label="Hosted browser">
          <div className="ai-workspace-browser-head">
            <div className="ai-workspace-browser-title"><Globe size={16} /><span>{page?.title || 'Browser'}</span></div>
            <div className="ai-workspace-browser-actions">
            {filesCollapsed && <button className="c-pill cursor-pointer ai-files-toggle" onClick={toggleFiles} aria-expanded={false} aria-label="Show files panel" title="Show files panel"><PanelLeftOpen size={14} />Show files</button>}
            {siteOrigin && <button className={`ai-icon ${siteTrusted ? 'text-green' : ''}`} onClick={toggleSitePermission}
              aria-pressed={siteTrusted} aria-label={siteTrusted ? `Revoke Thiã permission for ${siteOrigin}` : `Allow Thiã ordinary controls on ${siteOrigin}`}
              title={siteTrusted ? 'Thiã is allowed ordinary clicks and typing here; click to revoke' : 'Allow Thiã ordinary clicks and typing on this site'}>
              {siteTrusted ? <ShieldCheck size={16} /> : <ShieldOff size={16} />}
            </button>}
            {session && <button className="ai-icon" onClick={() => void loadDownloads()} disabled={transferBusy}
              aria-label="List files downloaded from this site" title="Site downloads"><Download size={16} /></button>}
            <button className="ai-icon" onClick={onToggleFullView} aria-pressed={fullView}
              aria-label={fullView ? 'Return to split view' : 'Focus browser'} title={fullView ? 'Return to split view' : 'Focus browser'}>
              {fullView ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </button>
            {session ? <button className="btn" disabled={busy} onClick={() => void stop()} title="End hosted browser session"><Square size={14} /> Stop</button>
              : <button className="btn btn-primary" disabled={busy || !browserServiceUrl()} onClick={() => void start()} title={browserServiceUrl() ? 'Start a visible remote browser' : 'Browser service is not configured'}>
                {busy ? <LoaderCircle size={15} className="animate-spin" /> : <Globe size={15} />} Start browser
              </button>}
            </div>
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
            {browserRun && <p className="ai-workspace-live-step pill green" role="status">Thiã: {browserRun.step}</p>}
            {otherChatHoldsBrowser && <p className="text-xs text-muted" role="status">Another Thiã chat is using this browser right now.</p>}
            {page && <div className="ai-workspace-page-info"><strong>{page.url}</strong><span>{page.elements.length} controls detected{page.moreControls ? ` · ${page.moreControls} more not listed` : ''}</span>
              {page.activeDialog && <span className="pill amber" title="A dialog is open on this page">Dialog open: {page.activeDialog}</span>}</div>}
            {siteOrigin && <p className="ai-workspace-site-permission" role="status">{siteTrusted ? `Thiã allowed on ${siteOrigin}` : `Thiã needs permission for ordinary controls on ${siteOrigin}`}. Credentials, uploads, submissions, and consequential actions stay with you.</p>}
            {selected && fileInputs.length > 0 && <div className="ai-workspace-upload">
              <label htmlFor="workspace-upload-target">Send a workspace file to this site</label>
              <div className="ai-workspace-upload-row">
                <select id="workspace-upload-target" value={uploadInputIndex} onChange={(event) => setUploadInputIndex(Number(event.target.value))}>
                  {fileInputs.map((input, index) => <option key={input.index} value={index}>{input.label || `File field ${index + 1}`}</option>)}
                </select>
                {!confirmUpload ? <button className="btn" disabled={transferBusy} onClick={() => setConfirmUpload(true)}>Choose {selected.name}</button>
                  : <><span>Send <strong>{selected.name}</strong> to {siteOrigin}?</span>
                    <button className="btn btn-primary" disabled={transferBusy} onClick={() => void sendSelectedFile()}>{transferBusy ? 'Sending…' : 'Confirm upload'}</button>
                    <button className="btn" disabled={transferBusy} onClick={() => setConfirmUpload(false)}>Cancel</button></>}
              </div>
              <small>The file will be sent to this website. Thiã will not submit the form.</small>
            </div>}
            {downloadsOpen && <section className="ai-workspace-downloads" aria-label="Browser downloads">
              <div className="ai-workspace-section-head"><h3>Downloads from this session</h3><button className="ai-icon" onClick={() => setDownloadsOpen(false)} aria-label="Close downloads"><X size={15} /></button></div>
              {remoteDownloads.length ? <ul>{remoteDownloads.map((download) => <li key={download.id}>
                <span><strong>{download.filename}</strong><small>{formatSize(download.size)}</small></span>
                <button className="btn" disabled={transferBusy || download.tooLarge === true} onClick={() => void saveDownload(download)}>
                  {download.tooLarge ? 'Over 25 MB' : transferBusy ? 'Saving…' : 'Save to workspace'}
                </button>
              </li>)}</ul> : <p>No downloads in this session.</p>}
            </section>}
            <details className="ai-workspace-activity">
              <summary>Thiã activity ({sessionActivities.length})</summary>
              <p>Shows Thiã’s actions only; your manual live-view interactions aren’t recorded here. Typed text and file contents are never stored.</p>
              {sessionActivities.length ? <ol>{sessionActivities.slice(0, 20).map((entry) => <li key={entry.id} data-result={entry.result}>
                <span>{entry.action.replace('-', ' ')}</span><strong>{entry.site || 'Browser'}</strong>
                <time dateTime={new Date(entry.at).toISOString()}>{new Date(entry.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
                <small>{entry.result === 'needs-you' ? 'Needs your permission' : entry.result === 'failed' ? 'Did not complete' : 'Completed'}</small>
              </li>)}</ol> : <p>No Thiã browser actions in this session yet.</p>}
            </details>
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
