export type Device = 'laptop' | 'either' | 'phone';
export type Cat =
  | 'outreach' | 'client' | 'proposal' | 'study' | 'polish'
  | 'admin' | 'build' | 'money' | 'checkpoint' | 'ritual' | 'rest';

export interface EvidenceSlot {
  id: string;            // e.g. "d01-t4-e1"
  label: string;         // "HELP app dashboard screenshot"
  accept: string;        // "image/*" | "video/*" | ".csv,.txt"
  folder: string;        // default relative folder key, e.g. "02-proof"
  slug: string;          // filename slug, e.g. "help-dashboard"
  optional?: boolean;
}

export interface Task {
  id: string;            // "d01-t1"
  title: string;
  detail: string;
  device: Device;
  cat: Cat;
  minutes: number;
  gated?: boolean;       // client work → locked until clearance
  auto?: 'followups' | 'invoices';
  evidence?: EvidenceSlot[];
  fallback?: string;     // shown when gated & locked
  seedDone?: boolean;    // historical milestone: marked done on first run (local only)
  derived?: boolean;     // slot relabelled/re-tagged from the guide overrides (see docs)
}

export interface Day {
  n: number;             // 1..84
  date: string;          // ISO "2026-12-21"
  weekday: string;       // "Mon"
  week: number;          // 1..12
  phase: 0 | 1 | 2 | 3;
  season: 1 | 2;
  type: 'work' | 'deep' | 'review' | 'off' | 'checkpoint';
  hours: string;         // "4h" | "3h" | "1.5h" | "20min" | "off"
  banner: string[];
  keyDate?: string;
  tasks: Task[];
}
