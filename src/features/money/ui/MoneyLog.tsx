import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { useStore } from '../../../store/useStore';
import { newId, type MoneyRow } from '../../../lib/db';
import { feePctFor, sumReceivedNet } from '../../../lib/fees';
import { isIsoCalendarDate, moneyDateError } from '../../../lib/recordDates';
import { toCsv, downloadText } from '../../../lib/csv';
import { PLATFORMS, TARGET_STRETCH, TARGET_SUCCESS } from '../../../data/plan/planConstants';
import Drawer from '../../../shared/components/Drawer';
import CollapsibleSection from '../../../shared/components/CollapsibleSection';

const emptyForm = { job: '', platform: 'Fiverr', gross: '', deliveredDate: '', receivedDate: '', status: 'conversation', notes: '' };
const STATUSES = ['conversation', 'active', 'delivered', 'received'];

function moneyPill(status: string): { label: string; cls: string } {
  if (status === 'received') return { label: 'Received', cls: 'c-pill g' };
  if (status === 'delivered') return { label: 'Delivered', cls: 'c-pill a' };
  if (status === 'active') return { label: 'Active', cls: 'c-pill s' };
  return { label: 'In talks', cls: 'c-pill' };
}

/** Money — preview structure: one big progress card, three tiles, a short job list. */
export default function MoneyLog() {
  const money = useStore((s) => s.money);
  const addMoney = useStore((s) => s.addMoney);
  const updateMoney = useStore((s) => s.updateMoney);
  const deleteMoney = useStore((s) => s.deleteMoney);
  const toast = useStore((s) => s.toast);

  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const editing = money.find((m) => m.id === editingId);

  const received = sumReceivedNet(money);
  const inTalks = money.filter((m) => m.status === 'conversation').reduce((a, m) => a + m.gross, 0);
  const awaiting = money.filter((m) => m.status === 'delivered').reduce((a, m) => a + m.net, 0);

  const openEditor = (row?: MoneyRow, status?: string) => {
    setEditingId(row?.id ?? null);
    setForm(row ? {
      job: row.job, platform: row.platform, gross: String(row.gross), notes: row.notes,
      deliveredDate: isIsoCalendarDate(row.deliveredDate) ? row.deliveredDate : '',
      receivedDate: isIsoCalendarDate(row.receivedDate) ? row.receivedDate : '',
      status: status ?? row.status,
    } : emptyForm);
    setError('');
    setOpen(true);
  };

  const submit = async () => {
    if (saving) return;
    const gross = Number(form.gross);
    if (!form.job.trim() || !form.gross.trim() || !Number.isFinite(gross) || gross < 0) {
      setError('Enter a job description and a nonnegative gross amount.');
      return;
    }
    const dateError = moneyDateError(form);
    if (dateError) { setError(dateError); return; }
    const { platform, ...fields } = {
      ...form, gross, deliveredDate: form.deliveredDate || null, receivedDate: form.receivedDate || null,
    };
    setSaving(true);
    setError('');
    try {
      if (editingId) {
        if (!editing) { setError('This job is no longer in the log. Close and reopen the editor.'); return; }
        await updateMoney(editingId, platform === editing.platform ? fields : { ...fields, platform });
      } else {
        await addMoney({ id: newId(), platform, ...fields });
      }
      setOpen(false);
      toast('Money saved');
    } catch (e) {
      setError(`Could not save job: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const exportCsv = () => {
    downloadText('sprint-command-money.csv', toCsv(
      ['job', 'platform', 'gross', 'fee_pct', 'net', 'delivered_date', 'received_date', 'status', 'notes'],
      money.map((m) => [m.job, m.platform, m.gross, m.feePct, m.net,
        isIsoCalendarDate(m.deliveredDate) ? m.deliveredDate : '',
        isIsoCalendarDate(m.receivedDate) ? m.receivedDate : '', m.status, m.notes]),
    ));
  };

  const pct = Math.min(100, Math.round((received / TARGET_SUCCESS) * 100));

  return (
    <div className="flex flex-col gap-3">
      {/* header */}
      <div className="c-top">
        <div className="min-w-0">
          <h1 className="font-display font-bold text-[22px] leading-tight">Money</h1>
          <div className="c-sub">Received means paid to you</div>
        </div>
        <button className="c-pill shrink-0" onClick={exportCsv}>Export CSV</button>
      </div>

      {/* big received card */}
      <div className="c-card">
        <div className="text-[12.5px] text-muted">Received after fees</div>
        <div className="c-between" style={{ marginTop: 6 }}>
          <span className="c-big">${received}</span>
          <span className="font-mono text-[13px] text-muted">of ${TARGET_SUCCESS}</span>
        </div>
        <div className="c-bar"><i style={{ width: `${pct}%` }} /></div>
        <div className="text-[12.5px] text-muted">Stretch goal ${TARGET_STRETCH}</div>
      </div>

      {/* tiles */}
      <div className="c-tiles">
        <div className="c-tile"><b>${inTalks}</b><small>In talks</small></div>
        <div className="c-tile"><b>${awaiting}</b><small>Awaiting</small></div>
        <div className="c-tile"><b>${received}</b><small>Received</small></div>
      </div>

      {/* jobs */}
      <CollapsibleSection storageKey="sc.money.jobs" title="Jobs" meta={`${money.length}`}>
      {money.length === 0 ? (
        <div className="c-card text-center py-8 text-sm text-muted">No jobs yet.</div>
      ) : (
        <div className="c-card c-tight">
          {money.map((m) => {
            const pill = moneyPill(m.status);
            const expanded = expandedId === m.id;
            const dateError = moneyDateError(m);
            return (
              <div key={m.id} className="c-item">
                <div
                  className="c-row"
                  role="button"
                  tabIndex={0}
                  onClick={() => setExpandedId(expanded ? null : m.id)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setExpandedId(expanded ? null : m.id); } }}
                >
                  <div className="c-t">
                    <b>{m.job}</b>
                    <small className="font-mono">{m.platform}, ${m.gross} gross, ${m.net} net</small>
                    {dateError && <small className="!text-amber">Date needs correction</small>}
                  </div>
                  <span className={pill.cls}>{pill.label}</span>
                  <span className={`c-chev ${expanded ? 'open' : ''}`}>›</span>
                </div>

                {expanded && (
                  <div className="c-row-body !pl-0">
                    <div className="font-mono text-[12px] text-muted">
                      {isIsoCalendarDate(m.deliveredDate) ? `delivered ${m.deliveredDate}` : 'no delivery date recorded'}
                      {isIsoCalendarDate(m.receivedDate) ? ` · received ${m.receivedDate}` : ''}
                      {' · '}fee {m.feePct}%
                      {m.notes ? ` · ${m.notes}` : ''}
                    </div>
                    {dateError && <p className="text-xs text-amber mt-1">{dateError} Choose Edit job to correct the record.</p>}
                    <div className="flex gap-2 mt-2.5 flex-wrap items-center">
                      <button className="c-pill cursor-pointer" onClick={() => openEditor(m)}>Edit job</button>
                      {m.status !== 'received' && (
                        <button
                          className="c-pill g cursor-pointer"
                          onClick={() => openEditor(m, 'received')}
                        >mark received</button>
                      )}
                      {m.status === 'conversation' && (
                        <button
                          className="c-pill s cursor-pointer"
                          onClick={() => openEditor(m, 'active')}
                        >mark active</button>
                      )}
                      {(m.status === 'active' || m.status === 'conversation') && (
                        <button
                          className="c-pill a cursor-pointer"
                          onClick={() => openEditor(m, 'delivered')}
                        >mark delivered</button>
                      )}
                      <button
                        className="ml-auto text-muted hover:text-danger p-2"
                        aria-label="Delete job"
                        onClick={() => void deleteMoney(m.id).then(() => toast('Deleted'), () => toast('Could not delete job'))}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* FAB */}
      <button className="c-fab" onClick={() => openEditor()}>
        + Add job
      </button>
      </CollapsibleSection>

      <Drawer open={open} title={editingId ? 'Edit job' : 'Add money'} onClose={() => { if (!saving) setOpen(false); }}>
        <form className="space-y-3" noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <div><label className="label">Job description</label>
            <input className="input" value={form.job} onChange={(e) => setForm({ ...form, job: e.target.value })} placeholder="e.g. Cafe logo + flyer" /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="label">Platform</label>
              <select className="input" value={form.platform} onChange={(e) => setForm({ ...form, platform: e.target.value })}>
                {Array.from(new Set([...PLATFORMS, form.platform])).map((p) => <option key={p}>{p}</option>)}
              </select></div>
            <div><label className="label">Gross ($)</label>
              <input className="input" type="number" min="0" value={form.gross} onChange={(e) => setForm({ ...form, gross: e.target.value })} /></div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="label" htmlFor="money-delivered-date">Delivery date{form.status === 'delivered' ? ' (required)' : ''}</label>
              <input id="money-delivered-date" type="date" className="input" required={form.status === 'delivered'} value={form.deliveredDate} onChange={(e) => setForm({ ...form, deliveredDate: e.target.value })} /></div>
            <div><label className="label" htmlFor="money-received-date">Payment date{form.status === 'received' ? ' (required)' : ''}</label>
              <input id="money-received-date" type="date" className="input" required={form.status === 'received'} value={form.receivedDate} onChange={(e) => setForm({ ...form, receivedDate: e.target.value })} /></div>
          </div>
          <div><label className="label">Status</label>
            <select className="input" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              {Array.from(new Set([...STATUSES, form.status])).map((s) => <option key={s}>{s}</option>)}
            </select>
            <p className="text-[11px] text-muted mt-1">Fee for {form.platform}: {editing?.platform === form.platform ? editing.feePct : feePctFor(form.platform)}%</p>
          </div>
          <div><label className="label">Notes</label>
            <textarea className="input" rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></div>
          {error && <p className="text-xs text-danger" role="alert">{error}</p>}
          <div className="flex gap-2 justify-end">
            <button type="button" className="btn" disabled={saving} onClick={() => setOpen(false)}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
          </div>
        </form>
      </Drawer>
    </div>
  );
}
