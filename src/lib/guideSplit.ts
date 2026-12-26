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
  const lines = raw.replace(/\r\n?/g, '\n').split('\n');
  let title = 'Guide';
  let seenTitle = false;
  const intro: string[] = [];
  const sections: GuideSection[] = [];
  const explicit = new Map<GuideSection, number>();
  const checklists = new Set<GuideSection>();
  const ids = new Set<string>();
  let current: { section: GuideSection; lines: string[] } | undefined;
  let fence: string | undefined;

  const bodyText = (body: string[]) => body.join('\n').replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, '');
  const pushCurrent = () => {
    if (current) {
      current.section.body = bodyText(current.lines);
      sections.push(current.section);
      current = undefined;
    }
  };

  for (const line of lines) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      (current?.lines ?? intro).push(line);
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (marker && (marker[1][0] === '~' || !marker[2].includes('`'))) {
      fence = marker[1];
      (current?.lines ?? intro).push(line);
      continue;
    }

    const heading = /^ {0,3}(#{2,3})[ \t]+(.+?)\s*$/.exec(line);
    const bareTask = /^ {0,3}(task[ \t]+\d+)\s*$/i.exec(line);
    if (heading || bareTask) {
      const text = (heading?.[2] ?? bareTask![1]).replace(/[ \t]+#+$/, '').trim();
      const num = /^task[ \t]*(\d+)\b/i.exec(text);
      const taskNumber = num ? Number(num[1]) : undefined;
      const checklist = !num && /\bchecklist\b/i.test(text);
      if (!num && !checklist && heading?.[1] === '##' && !seenTitle && !current && !sections.length) {
        title = text;
        seenTitle = true;
        continue;
      }
      pushCurrent();
      const baseId = checklist ? 'checklist' : `s${taskNumber ?? sections.length + 1}`;
      let id = baseId;
      for (let n = 2; ids.has(id); n++) id = `${baseId}-${n}`;
      ids.add(id);
      const section = { id, title: text, body: '' };
      if (taskNumber !== undefined) explicit.set(section, taskNumber - 1);
      if (checklist) checklists.add(section);
      current = { section, lines: [] };
      continue;
    }
    (current?.lines ?? intro).push(line);
  }
  pushCurrent();

  const introText = bodyText(intro);
  if (!sections.length) return { title, sections: [{ id: 's1', title, body: introText }] };

  // Reserve numbered tasks before title matching so an earlier guess can't claim one.
  const used = new Set<number>();
  for (const [section, index] of explicit) {
    if (index >= 0 && index < taskTitles.length && !used.has(index)) {
      section.taskIndex = index;
      used.add(index);
    }
  }
  const taskMatches = taskTitles.map((text) => ({ text: norm(text), words: tokens(text) }));
  for (const section of sections) {
    if (checklists.has(section) || explicit.has(section)) continue;
    const text = norm(section.title);
    const words = tokens(section.title);
    let best = -1;
    let bestScore = 1;
    for (let i = 0; i < taskMatches.length; i++) {
      if (used.has(i)) continue;
      const match = taskMatches[i];
      if (text && text === match.text) { best = i; break; }
      let score = 0;
      for (const word of words) if (match.words.has(word)) score++;
      if ((match.text.length > 8 && text.includes(match.text)) || (text.length > 8 && match.text.includes(text))) score += 3;
      if (score > bestScore) { bestScore = score; best = i; }
    }
    if (best >= 0) {
      section.taskIndex = best;
      used.add(best);
    }
  }

  if (introText.trim()) sections.unshift({ id: 'intro', title: 'Before you start', body: introText });
  return { title, sections };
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
