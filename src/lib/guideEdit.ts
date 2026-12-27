/** Pure helpers for editing and reading guides. Unit-tested in plain Node. */
import type { GuideSection } from './guideSplit';

/** Headings of level 1-3 would split a section apart later, so push them down to level 4. */
export function demoteHeadings(body: string): string {
  return body.replace(/\r\n/g, '\n').replace(/^#{1,3}(?=\s)/gm, '####').trim();
}

/** Replace the section for one task, or add it (before the checklist). Other sections stay as they are. */
export function upsertTaskSection(
  sections: GuideSection[], taskId: string, title: string, body: string,
): GuideSection[] {
  const clean = demoteHeadings(body);
  if (sections.some((s) => s.taskId === taskId)) {
    return sections.map((s) => (s.taskId === taskId ? { ...s, body: clean } : s));
  }
  const added: GuideSection = { id: `t-${taskId}`, title, body: clean, taskId };
  const at = sections.findIndex((s) => s.id === 'checklist');
  return at < 0 ? [...sections, added] : [...sections.slice(0, at), added, ...sections.slice(at)];
}

/** Rebuild the markdown of a whole day from its sections. */
export function composeRaw(title: string, sections: GuideSection[]): string {
  const parts = sections.map((s) => {
    if (s.id === 'intro') return s.body;
    return `${s.id === 'checklist' ? '##' : '###'} ${s.title}\n\n${s.body}`;
  });
  return [`## ${title}`, ...parts].join('\n\n');
}

/** Text handed to the AI. Capped so one read cannot use up the Groq allowance. */
export function guideText(sections: GuideSection[], taskId?: string, max = 6000): string {
  const picked = taskId ? sections.filter((s) => s.taskId === taskId) : sections;
  const text = picked.map((s) => `### ${s.title}\n${s.body}`).join('\n\n');
  return text.length > max
    ? `${text.slice(0, max)}\n\n[cut off here. Ask for one task by taskId to read the rest.]`
    : text;
}

const EDGES = /^["'“”‘’([{<*_.,;:!?→]+|["'“”‘’)\]}>*_.,;:!?→]+$/g;

/** The word around a character position, without surrounding punctuation. */
export function wordAt(text: string, offset: number): string {
  if (offset < 0 || offset >= text.length || /\s/.test(text[offset])) return '';
  let a = offset;
  let b = offset;
  while (a > 0 && !/\s/.test(text[a - 1])) a--;
  while (b < text.length && !/\s/.test(text[b])) b++;
  const word = text.slice(a, b);
  return word.replace(EDGES, '') || word;
}
