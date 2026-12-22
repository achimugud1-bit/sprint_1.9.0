import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useStore } from '../store/useStore';
import { newId } from '../lib/db';
import { feePctFor, sumReceivedNet } from '../lib/fees';
import { localIso } from '../lib/compute';
import { toCsv, downloadText } from '../lib/csv';
import { PLATFORMS, TARGET_STRETCH, TARGET_SUCCESS } from '../data/planConstants';
import Drawer from '../components/Drawer';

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
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [form, setForm] = useState(emptyForm);

  const received = sumReceivedNet(money);
  const inTalks = money.filter((m) => m.status === 'conversation').reduce((a, m) => a + m.gross, 0);
  const awaiting = money.filter((m) => m.status === 'delivered').reduce((a, m) => a + m.net, 0);

  const submit = async () => {
    if (!form.job.trim() || !form.gross) { toast('Job and gross are required'); return; }
    await addMoney({
      id: newId(), job: form.job, platform: form.platform, gross: Number(form.gross),
      deliveredDate: form.deliveredDate || null, receivedDate: form.receivedDate || null,
      status: form.status, notes: form.notes,
    });
    setForm(emptyForm);
    setOpen(false);
    toast('Money saved — fees computed automatically');
  };

  const exportCsv = () => {
    downloadText('sprint-command-money.csv', toCsv(
      ['job', 'platform', 'gross', 'fee_pct', 'net', 'delivered_date', 'received_date', 'status', 'notes'],
      money.map((m) => [m.job, m.platform, m.gross, m.feePct, m.net, m.deliveredDate, m.receivedDate, m.status, m.notes]),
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
      <h3 className="font-semibold text-[15px] px-0.5">Jobs</h3>
      {money.length === 0 ? (
        <div className="c-card text-center py-8 text-sm text-muted">No jobs yet.</div>
      ) : (
        <div className="c-card c-tight">
          {money.map((m) => {
            const pill = moneyPill(m.status);
            const expanded = expandedId === m.id;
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
                  </div>
                  <span className={pill.cls}>{pill.label}</span>
                  <span className={`c-chev ${expanded ? 'open' : ''}`}>›</span>
                </div>

                {expanded && (
                  <div className="c-row-body !pl-0">
                    <div className="font-mono text-[12px] text-muted">
                      {m.deliveredDate ? `delivered ${m.deliveredDate}` : 'not delivered yet'}
                      {m.receivedDate ? ` · received ${m.receivedDate}` : ''}
                      {' · '}fee {m.feePct}%
                      {m.notes ? ` · ${m.notes}` : ''}
                    </div>
                    <div className="flex gap-2 mt-2.5 flex-wrap items-center">
                      {m.status !== 'received' && (
                        <button
                          className="c-pill g cursor-pointer"
                          onClick={() => { void updateMoney(m.id, { status: 'received', receivedDate: localIso() }); toast('Marked received'); }}
                        >mark received</button>
                      )}
                      {m.status === 'conversation' && (
                        <button
                          className="c-pill s cursor-pointer"
                          onClick={() => void updateMoney(m.id, { status: 'active' })}
                        >mark active</button>
                      )}
                      {(m.status === 'active' || m.status === 'conversation') && (
                        <button
                          className="c-pill a cursor-pointer"
                          onClick={() => void updateMoney(m.id, { status: 'delivered', deliveredDate: m.deliveredDate ?? localIso() })}
                        >mark delivered</button>
                      )}
                      <button
                        className="ml-auto text-muted hover:text-danger p-2"
                        aria-label="Delete job"
                        onClick={() => { void deleteMoney(m.id); toast('Deleted'); }}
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
      <button className="c-fab" onClick={() => { setForm(emptyForm); setOpen(true); }}>
        + Add job
      </button>

      <Drawer open={open} title="Add money" onClose={() => setOpen(false)}>
        <div className="space-y-3">
          <div><label className="label">Job description</label>
            <input className="input" value={form.job} onChange={(e) => setForm({ ...form, job: e.target.value })} placeholder="e.g. Cafe logo + flyer" /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="label">Platform</label>
              <select className="input" value={form.platform} onChange={(e) => setForm({ ...form, platform: e.target.value })}>
                {PLATFORMS.map((p) => <option key={p}>{p}</option>)}
              </select></div>
            <div><label className="label">Gross ($)</label>
              <input className="input" type="number" min="0" value={form.gross} onChange={(e) => setForm({ ...form, gross: e.target.value })} /></div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="label">Delivered</label>
              <input type="date" className="input" value={form.deliveredDate} onChange={(e) => setForm({ ...form, deliveredDate: e.target.value })} /></div>
            <div><label className="label">Received</label>
              <input type="date" className="input" value={form.receivedDate} onChange={(e) => setForm({ ...form, receivedDate: e.target.value })} /></div>
          </div>
          <div><label className="label">Status</label>
            <select className="input" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              {STATUSES.map((s) => <option key={s}>{s}</option>)}
            </select>
            <p className="text-[11px] text-muted mt-1">Auto fee for {form.platform}: {feePctFor(form.platform)}%</p>
          </div>
          <div><label className="label">Notes</label>
            <textarea className="input" rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></div>
          <div className="flex gap-2 justify-end">
            <button className="btn" onClick={() => setOpen(false)}>Cancel</button>
            <button className="btn btn-primary" onClick={() => void submit()}>Save</button>
          </div>
        </div>
      </Drawer>
    </div>
  );
}
