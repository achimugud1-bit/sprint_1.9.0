import { useState, type FormEvent } from 'react';
import { useApp } from '../lib/AppContext';
import { todayIso } from '../lib/dates';
import {
  completedCount,
  GOAL_STRETCH,
  GOAL_SUCCESS,
  netReceived,
  newId,
  pct,
  type Channel,
  type MoneyStatus,
} from '../lib/logic';
import { DAYS } from '../lib/schedule';

const CHANNELS: Channel[] = ['email', 'linkedin', 'instagram', 'other'];

function Bar({ label, value, goal }: { label: string; value: number; goal: number }) {
  const p = pct(value, goal);
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-sm">
        <span>{label}</span>
        <span className="text-paper/70">
          ${value} of ${goal} ({p}%)
        </span>
      </div>
      <div className="h-3 overflow-hidden rounded-full bg-paper/10" role="progressbar" aria-valuenow={p} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
        <div className="h-full rounded-full bg-shopify transition-all" style={{ width: `${p}%` }} />
      </div>
    </div>
  );
}

export default function Progress() {
  const { state, update } = useApp();
  const today = todayIso();
  const [name, setName] = useState('');
  const [channel, setChannel] = useState<Channel>('email');
  const [client, setClient] = useState('');
  const [amount, setAmount] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const totalTasks = DAYS.reduce((n, d) => n + d.tasks.length, 0);
  const received = netReceived(state.money);

  function logTouch(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setFormError('Enter a store or contact name.');
      return;
    }
    setFormError(null);
    update((s) => ({
      ...s,
      touches: [...s.touches, { id: newId('t'), name: name.trim(), channel, sentIso: today, sent: true, replied: false }],
    }));
    setName('');
  }

  function addMoney(e: FormEvent) {
    e.preventDefault();
    const value = Number(amount);
    if (!client.trim() || !Number.isFinite(value) || value <= 0) {
      setFormError('Enter a client and a positive amount in $.');
      return;
    }
    setFormError(null);
    update((s) => ({
      ...s,
      money: [...s.money, { id: newId('m'), client: client.trim(), amount: value, status: 'open' }],
    }));
    setClient('');
    setAmount('');
  }

  function setMoneyStatus(id: string, status: MoneyStatus) {
    update((s) => ({
      ...s,
      money: s.money.map((m) =>
        m.id !== id
          ? m
          : {
              ...m,
              status,
              deliveredIso: status === 'delivered' || status === 'received' ? m.deliveredIso ?? today : m.deliveredIso,
              receivedIso: status === 'received' ? today : undefined,
            },
      ),
    }));
  }

  function toggleReplied(id: string) {
    update((s) => ({ ...s, touches: s.touches.map((t) => (t.id === id ? { ...t, replied: !t.replied } : t)) }));
  }

  return (
    <div className="space-y-4">
      <section className="card grid grid-cols-3 gap-3 text-center">
        <Stat label="Tasks completed" value={`${completedCount(state)} / ${totalTasks}`} />
        <Stat label="Outreach touches" value={String(state.touches.length)} />
        <Stat label="Net received" value={`$${received}`} />
      </section>

      <section className="card space-y-4" aria-label="Goals">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-paper/60">Goals</h2>
        <Bar label="$300 success line" value={received} goal={GOAL_SUCCESS} />
        <Bar label="$500 stretch goal" value={received} goal={GOAL_STRETCH} />
        <p className="text-xs text-paper/50">
          Figures count only money marked as received. Free work and unpaid quotes are not counted.
        </p>
      </section>

      <section className="card space-y-3" aria-label="Log a touch">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-paper/60">Log an outreach touch</h2>
        <form onSubmit={logTouch} className="flex flex-wrap gap-2">
          <input
            aria-label="Store or contact name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Store or contact"
            className="min-w-0 flex-1 rounded-xl border border-paper/20 bg-ink px-3 py-2 text-sm"
          />
          <select
            aria-label="Channel"
            value={channel}
            onChange={(e) => setChannel(e.target.value as Channel)}
            className="rounded-xl border border-paper/20 bg-ink px-2 py-2 text-sm"
          >
            {CHANNELS.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <button type="submit" className="btn btn-primary">
            Log touch
          </button>
        </form>

        {state.touches.length > 0 && (
          <ul className="max-h-64 space-y-2 overflow-y-auto text-sm">
            {state.touches
              .slice()
              .reverse()
              .map((t) => (
                <li key={t.id} className="flex items-center justify-between gap-2 rounded-xl border border-paper/10 p-2">
                  <span className="min-w-0 truncate">
                    {t.name} · {t.channel} · {t.sentIso}
                  </span>
                  <label className="flex shrink-0 items-center gap-1 text-xs">
                    <input type="checkbox" checked={t.replied} onChange={() => toggleReplied(t.id)} />
                    replied
                  </label>
                </li>
              ))}
          </ul>
        )}
      </section>

      <section className="card space-y-3" aria-label="Money log">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-paper/60">Money log</h2>
        <form onSubmit={addMoney} className="flex flex-wrap gap-2">
          <input
            aria-label="Client"
            value={client}
            onChange={(e) => setClient(e.target.value)}
            placeholder="Client"
            className="min-w-0 flex-1 rounded-xl border border-paper/20 bg-ink px-3 py-2 text-sm"
          />
          <input
            aria-label="Amount in dollars"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="$"
            className="w-24 rounded-xl border border-paper/20 bg-ink px-3 py-2 text-sm"
          />
          <button type="submit" className="btn btn-primary">
            Add
          </button>
        </form>

        {formError && (
          <p role="alert" className="text-sm text-amber">
            {formError}
          </p>
        )}

        {state.money.length > 0 && (
          <ul className="space-y-2 text-sm">
            {state.money.map((m) => (
              <li key={m.id} className="space-y-2 rounded-xl border border-paper/10 p-2">
                <div className="flex justify-between">
                  <span>
                    {m.client} · ${m.amount}
                  </span>
                  <span className="text-paper/60">{m.status}</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {m.status === 'open' && (
                    <button type="button" className="btn" onClick={() => setMoneyStatus(m.id, 'delivered')}>
                      Mark delivered
                    </button>
                  )}
                  {m.status !== 'received' && (
                    <button type="button" className="btn btn-primary" onClick={() => setMoneyStatus(m.id, 'received')}>
                      Mark received today
                    </button>
                  )}
                  {m.status === 'received' && (
                    <button type="button" className="btn" onClick={() => setMoneyStatus(m.id, 'delivered')}>
                      Undo received
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xl font-bold text-shopify">{value}</div>
      <div className="text-xs text-paper/60">{label}</div>
    </div>
  );
}
