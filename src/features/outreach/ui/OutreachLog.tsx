import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { useStore } from '../../../store/useStore';
import { newId, type TouchRow } from '../../../lib/db';
import { followupsDue, localIso, weekOfDate } from '../../sprint/day/model/compute';
import { isIsoCalendarDate } from '../../../lib/recordDates';
import { toCsv, downloadText } from '../../../lib/csv';
import { CHANNELS } from '../../../data/plan/planConstants';
import { DAYS } from '../../../data/plan/days';
import Drawer from '../../../shared/components/Drawer';
import CollapsibleSection from '../../../shared/components/CollapsibleSection';

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const makeEmptyForm = () => ({
  date: localIso(), channel: 'WhatsApp', target: '', observation: '',
  sent: true, reply: false, hired: false, amount: '', received: false, status: 'sent', notes: '',
});

function touchPill(t: { hired: boolean; reply: boolean; status: string }): { label: string; cls: string } {
  if (t.hired) return { label: 'Hired', cls: 'c-pill g' };
  if (t.reply || t.status === 'replied') return { label: 'Replied', cls: 'c-pill g' };
  if (t.status === 'chat') return { label: 'In chat', cls: 'c-pill s' };
  if (t.status === 'followup') return { label: 'Follow up', cls: 'c-pill a' };
  if (t.status === 'closed') return { label: 'Closed', cls: 'c-pill' };
  if (t.status === 'ghost') return { label: 'Ghost', cls: 'c-pill' };
  return { label: 'Sent', cls: 'c-pill' };
}

/** Outreach log — preview structure: stat tiles, channel chips, one alert, one row per message. */
export default function OutreachLog() {
  const touches = useStore((s) => s.touches);
  const selectedDay = useStore((s) => s.selectedDay);
  const addTouch = useStore((s) => s.addTouch);
  const updateTouch = useStore((s) => s.updateTouch);
  const deleteTouch = useStore((s) => s.deleteTouch);
  const toast = useStore((s) => s.toast);

  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [filterChannel, setFilterChannel] = useState('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [form, setForm] = useState(makeEmptyForm);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const week = DAYS[selectedDay - 1].week;
  const weekTouches = touches.filter((t) => weekOfDate(t.date) === week);
  const shown = touches.filter((t) => filterChannel === 'all' || t.channel === filterChannel);
  const dueFollowups = followupsDue(touches).length;

  const openEditor = (row?: TouchRow) => {
    setEditingId(row?.id ?? null);
    if (row) {
      const { date, channel, target, observation, sent, reply, hired, amount, received, status, notes } = row;
      setForm({ date: isIsoCalendarDate(date) ? date : '', channel, target, observation,
        sent, reply, hired, amount: amount == null ? '' : String(amount), received, status, notes });
    } else {
      setForm(makeEmptyForm());
    }
    setError('');
    setOpen(true);
  };

  const submit = async () => {
    if (saving) return;
    if (!isIsoCalendarDate(form.date)) { setError('Enter a valid outreach date.'); return; }
    if (!form.target.trim()) { setError('Add a target (name/brand).'); return; }
    const amount = form.amount ? Number(form.amount) : null;
    if (amount !== null && (!Number.isFinite(amount) || amount < 0)) {
      setError('Enter a nonnegative amount or leave it blank.');
      return;
    }
    const fields = { ...form, amount };
    setSaving(true);
    setError('');
    try {
      if (editingId) await updateTouch(editingId, fields);
      else await addTouch({ id: newId(), ...fields });
      setOpen(false);
      toast('Touch saved');
    } catch (e) {
      setError(`Could not save touch: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSaving(false);
    }
  };

  const toggleOutcome = async (row: TouchRow, field: 'reply' | 'hired') => {
    if (!isIsoCalendarDate(row.date)) { openEditor(row); return; }
    try {
      await updateTouch(row.id, { [field]: !row[field] });
    } catch (e) {
      toast(`Could not update touch: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const exportCsv = () => {
    const rows = touches.map((t) => [
      isIsoCalendarDate(t.date) ? t.date : '', weekOfDate(t.date) ?? '', t.channel, t.target, t.observation, t.sent, t.reply, t.hired,
      t.amount ?? '', t.received, t.status, t.notes,
    ]);
    downloadText('sprint-command-outreach.csv', toCsv(
      ['date', 'week', 'channel', 'target', 'observation', 'sent', 'reply', 'hired', 'amount', 'received', 'status', 'notes'],
      rows,
    ));
  };

  return (
    <div className="flex flex-col gap-3">
      {/* header */}
      <div className="c-top">
        <div className="min-w-0">
          <h1 className="font-display font-bold text-[22px] leading-tight">Outreach log</h1>
          <div className="c-sub">Week {week}</div>
        </div>
        <button className="c-pill shrink-0" onClick={exportCsv}>Export CSV</button>
      </div>

      {/* tiles */}
      <div className="c-tiles">
        <div className="c-tile"><b>{weekTouches.filter((t) => t.sent).length}</b><small>Sent</small></div>
        <div className="c-tile"><b>{weekTouches.filter((t) => t.reply).length}</b><small>Replies</small></div>
        <div className="c-tile"><b>{weekTouches.filter((t) => t.hired).length}</b><small>Hired</small></div>
      </div>

      {/* channel chips */}
      <div className="c-chips">
        {['all', ...CHANNELS].map((c) => (
          <button key={c} className={`c-chip ${filterChannel === c ? 'on' : ''}`} onClick={() => setFilterChannel(c)}>
            {c === 'all' ? 'All' : c}
          </button>
        ))}
      </div>

      {/* one amber line */}
      {dueFollowups > 0 && (
        <div className="c-alert">{dueFollowups} follow-up{dueFollowups > 1 ? 's' : ''} due today.</div>
      )}

      {/* rows */}
      <CollapsibleSection storageKey="sc.log.touches" title="Touches" meta={`${shown.length}`}>
      {shown.length === 0 ? (
        <div className="c-card text-center py-8 text-sm text-muted">No touches yet. Log your first outreach.</div>
      ) : (
        <div className="c-card c-tight">
          {shown.map((t) => {
            const pill = touchPill(t);
            const expanded = expandedId === t.id;
            const validDate = isIsoCalendarDate(t.date);
            const dateLabel = validDate
              ? `${Number(t.date.slice(8, 10))} ${MONTHS_SHORT[Number(t.date.slice(5, 7)) - 1]}`
              : 'Date needs correction';
            return (
              <div key={t.id} className="c-item">
                <div
                  className="c-row"
                  role="button"
                  tabIndex={0}
                  onClick={() => setExpandedId(expanded ? null : t.id)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setExpandedId(expanded ? null : t.id); } }}
                >
                  <div className="c-t">
                    <b>{t.target}</b>
                    <small className={`font-mono ${validDate ? '' : '!text-amber'}`}>{t.channel}, {dateLabel}</small>
                  </div>
                  <span className={pill.cls}>{pill.label}</span>
                  <span className={`c-chev ${expanded ? 'open' : ''}`}>›</span>
                </div>

                {expanded && (
                  <div className="c-row-body !pl-0">
                    {t.observation && <p className="text-[13px] text-muted leading-relaxed">{t.observation}</p>}
                    {t.notes && <p className="text-[12px] text-muted mt-1">{t.notes}</p>}
                    {!validDate && <p className="text-xs text-amber mt-1">Use Edit touch to enter the actual date. Until then, this touch is excluded from weekly counts and follow-up reminders.</p>}
                    <div className="flex gap-2 mt-2.5 flex-wrap items-center">
                      <button className="c-pill cursor-pointer" onClick={() => openEditor(t)}>Edit touch</button>
                      {validDate && (
                        <>
                          <button
                            className={`c-pill cursor-pointer ${t.reply ? 'g' : ''}`}
                            onClick={() => void toggleOutcome(t, 'reply')}
                          >{t.reply ? '✓ replied' : 'reply'}</button>
                          <button
                            className={`c-pill cursor-pointer ${t.hired ? 'a' : ''}`}
                            onClick={() => void toggleOutcome(t, 'hired')}
                          >{t.hired ? '✓ hired' : 'hire'}</button>
                        </>
                      )}
                      {t.amount != null && <span className="c-pill m">${t.amount}</span>}
                      <button
                        className="ml-auto text-muted hover:text-danger p-2"
                        aria-label="Delete touch"
                        onClick={() => void deleteTouch(t.id).then(() => toast('Touch deleted'), () => toast('Could not delete touch'))}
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
        + Log touch
      </button>
      </CollapsibleSection>

      <Drawer open={open} title={editingId ? 'Edit touch' : 'Log a touch'} onClose={() => { if (!saving) setOpen(false); }}>
        <form className="space-y-3" noValidate onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="label" htmlFor="outreach-date">Date (required)</label>
              <input id="outreach-date" type="date" className="input" required value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></div>
            <div><label className="label">Channel</label>
              <select className="input" value={form.channel} onChange={(e) => setForm({ ...form, channel: e.target.value })}>
                {Array.from(new Set([...CHANNELS, form.channel])).map((c) => <option key={c}>{c}</option>)}
              </select></div>
          </div>
          <div><label className="label">Target (name/brand)</label>
            <input className="input" value={form.target} onChange={(e) => setForm({ ...form, target: e.target.value })} placeholder="e.g. Lagos Bistro" /></div>
          <div><label className="label">Observation (one line)</label>
            <input className="input" value={form.observation} onChange={(e) => setForm({ ...form, observation: e.target.value })} placeholder="what you noticed" /></div>
          <div className="flex gap-4 text-sm">
            <label className="flex gap-2 items-center"><input type="checkbox" checked={form.sent} onChange={(e) => setForm({ ...form, sent: e.target.checked })} /> sent</label>
            <label className="flex gap-2 items-center"><input type="checkbox" checked={form.reply} onChange={(e) => setForm({ ...form, reply: e.target.checked })} /> reply</label>
            <label className="flex gap-2 items-center"><input type="checkbox" checked={form.hired} onChange={(e) => setForm({ ...form, hired: e.target.checked })} /> hired</label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="label">Amount ($)</label>
              <input className="input" type="number" min="0" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></div>
            <div><label className="label">Status</label>
              <select className="input" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                {Array.from(new Set(['sent', 'chat', 'followup', 'closed', form.status])).map((s) => <option key={s}>{s}</option>)}
              </select></div>
          </div>
          <div><label className="label">Notes</label>
            <textarea className="input" rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></div>
          {error && <p className="text-xs text-danger" role="alert">{error}</p>}
          <div className="flex gap-2 justify-end">
            <button type="button" className="btn" disabled={saving} onClick={() => setOpen(false)}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? 'Saving…' : 'Save touch'}</button>
          </div>
        </form>
      </Drawer>
    </div>
  );
}
