/**
 * App-control tools — the AI can operate Sprint Command (when the Settings
 * kill-switch allows it). Each tool returns a chat chip label.
 */
import { useStore } from '../store/useStore';
import { DAYS, currentDayNumber, dayByN } from '../data/days';
import { checkpointAnswer, countsForWeek, tasksForScenario } from './compute';
import { CHECKPOINTS } from '../data/checkpoints';
import { taskLines } from './situation';
import { CHANNELS, MONEY_STATUSES, TOUCH_STATUSES } from '../data/planConstants';
import { localIso } from './compute';
import { newId } from './db';
import { saveEvidence } from './fileQueue';
import { guideText } from './guideEdit';
import type { ToolDef } from './groq';

export interface ToolResult {
  label: string;
  ok: boolean;
  detail: string;
}

export interface ToolCtx {
  images?: string[]; // data-URL attachments from the latest user message
  approved?: boolean; // the user typed APPROVED for a high-risk plan
  controlEnabled?: boolean;
}

/** Read-only, so it is offered even when app control is off. */
export const READ_TOOLS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'read_app',
      description: 'Read any part of the app. Changes nothing. Entries come with the ids needed to edit them.',
      parameters: {
        type: 'object',
        properties: {
          area: { type: 'string', enum: ['tasks', 'outreach', 'money', 'rituals', 'evidence', 'settings', 'checkpoints'] },
          dayN: { type: 'number', description: 'For tasks: which day (1-84)' },
          search: { type: 'string', description: 'Only entries containing this text' },
          offset: { type: 'number', description: 'Skip this many entries (to page through long lists)' },
        },
        required: ['area'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_guide',
      description: 'Read the saved guide for a day, or for one task on that day. Changes nothing.',
      parameters: {
        type: 'object',
        properties: {
          dayN: { type: 'number', description: 'Day number (defaults to selected day)' },
          taskId: { type: 'string', description: 'Only this task, e.g. "d01-t2"' },
        },
      },
    },
  },
];

const str = { type: 'string' };
const num = { type: 'number' };
const bool = { type: 'boolean' };
const def = (name: string, description: string, properties: Record<string, unknown>, required: string[]): ToolDef => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});

export const APP_TOOLS: ToolDef[] = [
  def('update_touch', 'Edit one outreach entry. Get the id with read_app.', {
    id: str, reply: bool, hired: bool, received: bool, status: { type: 'string', enum: TOUCH_STATUSES },
    target: str, observation: str, notes: str, amount: num,
  }, ['id']),
  def('update_money', 'Edit one job. Changing gross or platform is high risk and needs an approved plan.', {
    id: str, job: str, status: { type: 'string', enum: MONEY_STATUSES }, deliveredDate: str, receivedDate: str,
    notes: str, gross: num, platform: str,
  }, ['id']),
  def('delete_entry', 'Delete an outreach entry or a job. High risk: needs an approved plan.', {
    kind: { type: 'string', enum: ['outreach', 'money'] }, id: str,
  }, ['kind', 'id']),
  def('save_ritual', 'Save the Sunday ritual answers for a week. Counts are filled from the logs.', {
    week: num, workedMost: str, wastedMost: str, nextChannelMix: str,
  }, ['week']),
  def('change_settings', 'Change the Season-2 scenario or the tick sound.', {
    scenario: { type: 'string', enum: ['A', 'B', 'C'] }, muted: bool,
  }, []),
  def('open_day', 'Show another plan day on the Today screen.', { dayN: num }, ['dayN']),
  {
    type: 'function',
    function: {
      name: 'mark_task_done',
      description: 'Mark a plan task as done or not done on the Today screen.',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: 'Task id, e.g. "d01-t2" (ids are listed in your context)' },
          done: { type: 'boolean', description: 'true = mark done (default), false = reopen' },
        },
        required: ['taskId'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'log_touch',
      description: 'Add an outreach entry to the Log (WhatsApp/Email/Forum/Upwork/Instagram).',
      parameters: {
        type: 'object',
        properties: {
          channel: { type: 'string', enum: CHANNELS },
          target: { type: 'string', description: 'Name/brand you contacted' },
          observation: { type: 'string' },
          sent: { type: 'boolean', default: true },
          reply: { type: 'boolean', default: false },
          hired: { type: 'boolean', default: false },
          amount: { type: 'number', description: 'USD amount if mentioned' },
          received: { type: 'boolean', default: false },
          status: { type: 'string', enum: TOUCH_STATUSES },
          date: { type: 'string', description: 'YYYY-MM-DD (defaults to today)' },
          notes: { type: 'string' },
        },
        required: ['channel', 'target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'log_money',
      description: 'Add a job to the Money screen (fees/net computed automatically).',
      parameters: {
        type: 'object',
        properties: {
          job: { type: 'string', description: 'Job title/description' },
          platform: { type: 'string', description: 'e.g. Upwork, Fiverr, direct' },
          gross: { type: 'number', description: 'USD before fees' },
          status: { type: 'string', enum: MONEY_STATUSES },
          deliveredDate: { type: 'string', description: 'YYYY-MM-DD or null' },
          receivedDate: { type: 'string', description: 'YYYY-MM-DD or null' },
          notes: { type: 'string' },
        },
        required: ['job', 'gross'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'file_evidence',
      description:
        'File an attached image into the correct Evidence slot (sprint folder with the {date}_dNN_slug.ext name). ' +
        'Use attachmentIndex (0-based) to pick which attached image, and slotId from the listed slots — or omit slotId to take the first open slot of the day.',
      parameters: {
        type: 'object',
        properties: {
          attachmentIndex: { type: 'number', description: '0-based index into the attached images' },
          slotId: { type: 'string', description: 'Evidence slot id, e.g. "d01-t4-e1"' },
          dayN: { type: 'number', description: 'Day number when no slotId (defaults to selected day)' },
        },
        required: ['attachmentIndex'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_guide',
      description: 'Save a guide. With taskId, only that task changes. Without taskId, the WHOLE day guide is replaced.',
      parameters: {
        type: 'object',
        properties: {
          dayN: { type: 'number', description: 'Day number (defaults to selected day)' },
          raw: { type: 'string', description: 'Markdown of the guide' },
          taskId: { type: 'string', description: 'Save for this one task only, e.g. "d01-t2"' },
        },
        required: ['raw'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_clearance',
      description: 'Turn the Client Work Clearance toggle ON or OFF (Settings → unlocks gated tasks).',
      parameters: {
        type: 'object',
        properties: { on: { type: 'boolean' } },
        required: ['on'],
      },
    },
  },
];

function fail(detail: string): ToolResult {
  return { label: detail, ok: false, detail };
}

function dataUrlToBlob(url: string): Blob | null {
  const m = /^data:(image\/[a-z+.-]+);base64,(.*)$/s.exec(url);
  if (!m) return null;
  try {
    const bin = atob(m[2]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: m[1] });
  } catch {
    return null;
  }
}

const SLOT_INDEX = DAYS.flatMap((d) =>
  d.tasks.flatMap((t) => (t.evidence ?? []).map((s) => ({ slot: s, task: t, day: d }))),
);

export function situationInput() {
  const st = useStore.getState();
  return {
    today: new Date(),
    todayN: currentDayNumber(),
    selectedDay: st.selectedDay,
    scenario: st.settings.scenario,
    clearance: st.settings.clearance,
    completion: st.completion,
    touches: st.touches,
    money: st.money,
    rituals: st.rituals,
    evidenceSlotIds: st.evidence.map((e) => e.id),
  };
}

/** One page of rows, capped so a read cannot use up the Groq allowance. */
function page(rows: string[], offset: number, max = 5000): string {
  const out: string[] = [];
  let size = 0;
  let i = offset;
  for (; i < rows.length && (size + rows[i].length <= max || !out.length); i++) {
    out.push(rows[i].slice(0, max));
    size += rows[i].length;
  }
  if (!out.length) return 'Nothing saved here.';
  return `${rows.length} total.\n${out.join('\n')}${i < rows.length ? `\nMore: call again with offset ${i}.` : ''}`;
}

/** Execute one AI tool call against the live app. */
export async function executeTool(name: string, args: Record<string, unknown>, ctx: ToolCtx): Promise<ToolResult> {
  const st = useStore.getState();
  const readOnly = name === 'read_app' || name === 'read_guide';
  if (!readOnly && ctx.controlEnabled === false) return fail('App control is off. Turn it on in Settings.');
  const needsApproval = (): ToolResult => ({
    label: 'Needs your approval first. Nothing was changed.',
    ok: false,
    detail: 'High risk: call propose_action and wait for APPROVED. Nothing was changed.',
  });
  try {
    switch (name) {
      case 'read_app': {
        const area = String(args.area ?? '');
        const search = String(args.search ?? '').toLowerCase();
        const offset = Math.max(0, Number(args.offset) || 0);
        let rows: string[];
        if (area === 'tasks') rows = taskLines(Number(args.dayN) || st.selectedDay, situationInput());
        else if (area === 'outreach') rows = st.touches.map((r) => JSON.stringify(r));
        else if (area === 'money') rows = st.money.map((r) => JSON.stringify(r));
        else if (area === 'rituals') rows = st.rituals.map((r) => JSON.stringify(r));
        else if (area === 'evidence') rows = st.evidence.map((e) => `day ${e.dayN} ${e.slotId} ${e.filename} ${e.filed ? 'filed' : 'waiting'}`);
        else if (area === 'settings') {
          const { clearance, clearanceDate, scenario, muted, folderMap, rootName } = st.settings;
          rows = [JSON.stringify({ clearance, clearanceDate, scenario, muted, folderMap, rootName })];
        } else if (area === 'checkpoints') {
          rows = CHECKPOINTS.map((c) => {
            const a = checkpointAnswer(c.day, st.touches, st.money, st.rituals);
            return `day ${c.day} ${c.label}: ${a.state}. ${a.detail}`;
          });
        } else return fail(`Unknown area "${area}"`);
        if (search) rows = rows.filter((r) => r.toLowerCase().includes(search));
        return { label: `Checked ${area}`, ok: true, detail: page(rows, offset) };
      }

      case 'update_touch':
      case 'update_money': {
        const id = String(args.id ?? '');
        const isMoney = name === 'update_money';
        const old = isMoney ? st.money.find((r) => r.id === id) : st.touches.find((r) => r.id === id);
        if (!old) return fail(`No entry with id "${id}"`);
        const allowed = isMoney
          ? ['job', 'status', 'deliveredDate', 'receivedDate', 'notes', 'gross', 'platform']
          : ['reply', 'hired', 'received', 'status', 'target', 'observation', 'notes', 'amount'];
        const patch: Record<string, unknown> = {};
        for (const key of allowed) if (args[key] !== undefined) patch[key] = args[key];
        if (!Object.keys(patch).length) return fail('Nothing to change');
        for (const key of ['gross', 'amount']) {
          if (patch[key] !== undefined && !Number.isFinite(patch[key])) return fail(`${key} must be a number`);
        }
        const list = isMoney ? MONEY_STATUSES : TOUCH_STATUSES;
        if (patch.status !== undefined && !list.includes(String(patch.status))) return fail('Unknown status');
        const before = old as unknown as Record<string, unknown>;
        const moneyChange = ['gross', 'platform', 'amount'].some((k) => patch[k] !== undefined && patch[k] !== before[k] && before[k] !== null);
        if (moneyChange && !ctx.approved) return needsApproval();
        if (isMoney) await st.updateMoney(id, patch);
        else await st.updateTouch(id, patch);
        const changes = Object.entries(patch).map(([k, v]) => `${k}: ${String(before[k])} → ${String(v)}`).join(', ');
        return { label: `Updated · ${changes}`, ok: true, detail: changes };
      }

      case 'delete_entry': {
        if (!ctx.approved) return needsApproval();
        const id = String(args.id ?? '');
        if (args.kind === 'money') {
          const row = st.money.find((r) => r.id === id);
          if (!row) return fail('No such job');
          await st.deleteMoney(id);
          return { label: `Deleted job · ${row.job}`, ok: true, detail: row.job };
        }
        const row = st.touches.find((r) => r.id === id);
        if (args.kind !== 'outreach' || !row) return fail('No such entry');
        await st.deleteTouch(id);
        return { label: `Deleted outreach · ${row.target}`, ok: true, detail: row.target };
      }

      case 'save_ritual': {
        const week = Number(args.week);
        if (!Number.isInteger(week) || week < 1 || week > 12) return fail('Week must be 1 to 12');
        const old = st.rituals.find((r) => r.week === week);
        const counts = countsForWeek(st.touches, st.money, week);
        const text = (key: 'workedMost' | 'wastedMost' | 'nextChannelMix') =>
          typeof args[key] === 'string' ? String(args[key]) : old?.[key] ?? '';
        await st.saveRitual({
          week,
          touchesCount: old?.touchesCount ?? counts.touches,
          repliesCount: old?.repliesCount ?? counts.replies,
          hiresCount: old?.hiresCount ?? counts.hires,
          receivedTotal: old?.receivedTotal ?? counts.received,
          workedMost: text('workedMost'), wastedMost: text('wastedMost'), nextChannelMix: text('nextChannelMix'),
          updatedAt: 0,
        });
        return { label: `Ritual saved · week ${week}`, ok: true, detail: `week ${week}` };
      }

      case 'change_settings': {
        const patch: { scenario?: 'A' | 'B' | 'C'; muted?: boolean } = {};
        if (args.scenario === 'A' || args.scenario === 'B' || args.scenario === 'C') patch.scenario = args.scenario;
        if (typeof args.muted === 'boolean') patch.muted = args.muted;
        if (!Object.keys(patch).length) return fail('Nothing to change');
        await st.patchSettings(patch);
        return { label: `Settings changed · ${JSON.stringify(patch)}`, ok: true, detail: JSON.stringify(patch) };
      }

      case 'open_day': {
        const dayN = Number(args.dayN);
        if (!Number.isInteger(dayN) || dayN < 1 || dayN > 84) return fail('Day must be 1 to 84');
        st.selectDay(dayN);
        return { label: `Opened day ${dayN}`, ok: true, detail: `day ${dayN}` };
      }

      case 'mark_task_done': {
        const taskId = String(args.taskId ?? '');
        const task = DAYS.flatMap((d) => d.tasks).find((t) => t.id === taskId);
        if (!task) return fail(`Unknown task "${taskId}"`);
        const done = args.done !== false;
        await st.toggleTask(taskId, done);
        return { label: `${done ? '✓ Marked done' : '↺ Reopened'} · ${task.title}`, ok: true, detail: task.title };
      }

      case 'log_touch': {
        const target = String(args.target ?? '').trim();
        if (!target) return fail('log_touch needs a target');
        const channel = CHANNELS.includes(String(args.channel)) ? String(args.channel) : 'Other';
        const hired = args.hired === true;
        const reply = args.reply === true || hired;
        const statusRaw = String(args.status ?? '');
        const status = TOUCH_STATUSES.includes(statusRaw)
          ? statusRaw
          : hired
            ? 'hired'
            : reply
              ? 'replied'
              : 'sent';
        await st.addTouch({
          id: newId(),
          date: typeof args.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(args.date) ? args.date : localIso(new Date()),
          channel,
          target,
          observation: String(args.observation ?? ''),
          sent: args.sent !== false,
          reply,
          hired,
          amount: typeof args.amount === 'number' ? args.amount : null,
          received: args.received === true,
          status,
          notes: String(args.notes ?? ''),
        });
        return { label: `Logged touch · ${channel} → ${target}`, ok: true, detail: `${target} (${status})` };
      }

      case 'log_money': {
        const job = String(args.job ?? '').trim();
        const gross = Number(args.gross);
        if (!job || !Number.isFinite(gross)) return fail('log_money needs job + gross');
        const statusRaw = String(args.status ?? '');
        await st.addMoney({
          id: newId(),
          job,
          platform: String(args.platform ?? 'Direct'),
          gross,
          deliveredDate: typeof args.deliveredDate === 'string' && args.deliveredDate ? args.deliveredDate : null,
          receivedDate: typeof args.receivedDate === 'string' && args.receivedDate ? args.receivedDate : null,
          status: MONEY_STATUSES.includes(statusRaw) ? statusRaw : 'conversation',
          notes: String(args.notes ?? ''),
        });
        return { label: `Logged job · ${job} ($${gross})`, ok: true, detail: job };
      }

      case 'file_evidence': {
        const idx = Number(args.attachmentIndex ?? 0);
        const url = ctx.images?.[idx];
        if (!url) return fail(`No attached image at index ${idx}`);
        const blob = dataUrlToBlob(url);
        if (!blob) return fail('Could not read that image');

        let hit = typeof args.slotId === 'string' ? SLOT_INDEX.find((x) => x.slot.id === args.slotId) : undefined;
        if (!hit) {
          const dayN = Number(args.dayN) || st.selectedDay;
          const day = dayByN(dayN);
          const tasks = tasksForScenario(day, st.settings.scenario);
          const have = new Set(st.evidence.map((e) => e.id));
          outer: for (const t of tasks) {
            for (const slot of t.evidence ?? []) {
              if (!have.has(slot.id)) {
                hit = SLOT_INDEX.find((x) => x.slot.id === slot.id);
                break outer;
              }
            }
          }
        }
        if (!hit) return fail('No matching evidence slot (day may be complete)');

        const saved = await saveEvidence(
          {
            dayN: hit.day.n,
            date: hit.day.date,
            taskId: hit.task.id,
            slotId: hit.slot.id,
            folder: hit.slot.folder,
            slug: hit.slot.slug,
            accept: hit.slot.accept,
            folderMap: st.settings.folderMap,
            rootName: st.settings.rootName,
          },
          blob,
        );
        await st.hydrate();
        return { label: `Filed photo → ${hit.slot.label}`, ok: true, detail: saved.targetPath };
      }

      case 'read_guide': {
        const dayN = Number(args.dayN) || st.selectedDay;
        const taskId = typeof args.taskId === 'string' && args.taskId ? args.taskId : undefined;
        const text = guideText(st.guides[dayN]?.sections ?? [], taskId);
        return {
          label: `Read guide · Day ${dayN}`,
          ok: true,
          detail: text || `No guide saved for day ${dayN}${taskId ? ` task ${taskId}` : ''}.`,
        };
      }

      case 'save_guide': {
        const dayN = Number(args.dayN) || st.selectedDay;
        const raw = String(args.raw ?? '');
        if (!raw.trim()) return fail('save_guide needs the guide text');
        if (typeof args.taskId === 'string' && args.taskId) {
          await st.saveTaskGuide(dayN, args.taskId, raw);
          return { label: `Guide saved · ${args.taskId}`, ok: true, detail: `Day ${dayN}` };
        }
        const sections = await st.saveGuide(dayN, raw);
        return { label: `Guide saved · Day ${dayN} (${sections} sections)`, ok: true, detail: `Day ${dayN}` };
      }

      case 'set_clearance': {
        const on = args.on === true;
        await st.patchSettings({ clearance: on, clearanceDate: on ? localIso() : st.settings.clearanceDate });
        return { label: `Clearance ${on ? 'ON' : 'OFF'}`, ok: true, detail: on ? 'gated tasks unlocked' : 'gated tasks locked' };
      }

      default:
        return fail(`Unknown tool "${name}"`);
    }
  } catch (e) {
    return fail(`${name} failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}
