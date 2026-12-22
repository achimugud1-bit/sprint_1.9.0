/**
 * Guide splitter — pure functions, unit-testable in plain Node.
 * Turns a pasted walkthrough (markdown-ish) into per-task sections for one day.
 */

export interface GuideSection {
  id: string;          // 'intro' | 's1'… | 'checklist'
  title: string;
  body: string;        // original markdown of that section, kept verbatim
  taskId?: string;     // matched plan task id (e.g. "d01-t2"), attached by attachTaskIds
  taskIndex?: number;  // matched plan task index (temporary, removed by attachTaskIds)
}

export interface SplitResult {
  title: string;       // day title from the first "## …" line (or default)
  sections: GuideSection[];
}

const STOP = new Set([
  'the', 'a', 'an', 'of', 'to', 'and', 'or', 'in', 'on', 'for', 'with', 'your', 'my',
  'is', 'it', 'at', 'by', 'from', 'that', 'this', 'as', 'be', 'do', 'you', 'we', 'i',
  'task', 'min', 'minutes', 'day', 'step', 'steps', 'new', 'start', 'using', 'use',
  'add', 'its', 'not', 'no', 'up', 'out', 'off', 'all', 'one', 'two', 'three',
]);

function norm(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function tokens(s: string): Set<string> {
  return new Set(norm(s).split(' ').filter((w) => w.length > 2 && !STOP.has(w)));
}

/**
 * Split a raw walkthrough into sections.
 * Recognises: "## DAY …" title, "### TASK …" sections, "## … CHECKLIST",
 * a leading intro, and a plain blob when there are no headings.
 * When taskTitles is given, each section is matched to a plan task (greedy, unique).
 */
export function splitGuide(raw: string, taskTitles: string[] = []): SplitResult {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  let title = 'Guide';
  const intro: string[] = [];
  const sections: GuideSection[] = [];
  let current: { id: string; title: string; body: string[] } | null = null;
  let seenTask = false;

  const pushCurrent = () => {
    if (current) {
      sections.push({ id: current.id, title: current.title, body: current.body.join('\n').trim() });
      current = null;
    }
  };

  for (const line of lines) {
    const h3 = /^###\s+(.*)$/.exec(line);
    const h2 = /^##\s+(.*)$/.exec(line);
    if (h3) {
      pushCurrent();
      seenTask = true;
      const t = h3[1].trim();
      const num = /task\s*(\d+)/i.exec(t);
      current = {
        id: /checklist/i.test(t) ? 'checklist' : num ? `s${num[1]}` : `s${sections.length + 1}`,
        title: t,
        body: [],
      };
      continue;
    }
    if (h2) {
      const t = h2[1].trim();
      if (/checklist/i.test(t)) {
        pushCurrent();
        current = { id: 'checklist', title: t, body: [] };
        continue;
      }
      if (!seenTask && sections.length === 0 && !current) {
        title = t; // day header before any task
        continue;
      }
      pushCurrent();
      current = { id: `s${sections.length + 1}`, title: t, body: [] };
      continue;
    }
    if (current) current.body.push(line);
    else if (title !== 'Guide' || intro.length > 0 || line.trim()) intro.push(line);
  }
  pushCurrent();

  if (sections.length === 0) {
    // no headings at all → one section with everything (minus a leading ## title line)
    const body = lines.filter((l, i) => !(i === 0 && /^##\s/.test(l))).join('\n').trim();
    return { title, sections: [{ id: 's1', title, body }] };
  }

  // leading intro (text before the first ###, minus title lines and --- separators)
  const introText = intro.join('\n')
    .replace(/^##\s+.*$/gm, '')
    .replace(/^-{3,}\s*$/gm, '')
    .trim();
  const out: GuideSection[] = [];
  if (introText && introText.length > 10) {
    out.push({ id: 'intro', title: 'Before you start', body: introText });
  }
  out.push(...sections);

  // link sections to plan tasks by title (greedy, unique)
  if (taskTitles.length > 0) {
    const used = new Set<number>();
    for (const sec of out) {
      if (sec.id === 'checklist') continue;
      const a = tokens(sec.title);
      const secNorm = norm(sec.title);
      let best = -1;
      let bestScore = 0;
      for (let i = 0; i < taskTitles.length; i++) {
        if (used.has(i)) continue;
        const tNorm = norm(taskTitles[i]);
        const b = tokens(taskTitles[i]);
        let score = 0;
        for (const w of a) if (b.has(w)) score++;
        if ((tNorm.length > 8 && secNorm.includes(tNorm)) || (secNorm.length > 8 && tNorm.includes(secNorm))) score += 3;
        if (score > bestScore) { bestScore = score; best = i; }
      }
      if (best >= 0 && bestScore >= 2) {
        sec.taskIndex = best;
        used.add(best);
      }
    }
  }

  return { title, sections: out };
}

/** Replace temporary taskIndex markers with real task ids; drop unmatched markers. */
export function attachTaskIds(sections: GuideSection[], taskIds: string[]): GuideSection[] {
  return sections.map((s) => {
    const { taskIndex, ...rest } = s;
    if (taskIndex !== undefined && taskIds[taskIndex]) {
      return { ...rest, taskId: taskIds[taskIndex] };
    }
    const clean: GuideSection = { ...rest };
    delete clean.taskId;
    delete clean.taskIndex;
    return clean;
  });
}
