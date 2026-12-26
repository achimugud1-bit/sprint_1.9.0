// Artifact cards (wave 3): documents the model produces as fenced blocks
// (html / csv / md) become tappable cards under the reply, opening full-screen
// inside the app — the lightweight "workspace" (no separate panel yet).

export type Artifact = {
  lang: 'html' | 'csv' | 'md';
  title: string;
  code: string;
};

const FENCE = /```(html|csv|md)[ \t]*\n([\s\S]*?)```/g;

/** Pull html/csv/md code blocks out of a reply (pure). */
export function extractArtifacts(text: string): Artifact[] {
  const out: Artifact[] = [];
  FENCE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = FENCE.exec(text))) {
    const lang = m[1] as Artifact['lang'];
    const code = m[2].replace(/\s+$/, '');
    if (code.trim().length < 24) continue; // tiny snippets stay inline as code
    out.push({ lang, title: artifactTitle(lang, code), code });
    if (out.length >= 4) break;
  }
  return out;
}

function artifactTitle(lang: Artifact['lang'], code: string): string {
  if (lang === 'html') {
    const t = /<title[^>]*>([^<]+)<\/title>/i.exec(code);
    return (t?.[1] ?? 'Web page').trim().slice(0, 60);
  }
  if (lang === 'md') {
    const h = /^#\s+(.+)$/m.exec(code);
    return (h?.[1] ?? 'Document').trim().slice(0, 60);
  }
  const first = code.split('\n')[0] ?? '';
  return `${first.split(',')[0]?.trim().slice(0, 40) || 'data'}.csv`;
}

/** "APPROVED <plan_id>" is the only approval (a typed "yes" is not) (pure). */
export function parseApproval(text: string, hasAttachments = false): { approved: boolean; planId: string | null } {
  const m = hasAttachments ? null : /^APPROVED[ \t]+([A-Za-z0-9_-]+)$/i.exec(text.trim());
  return { approved: !!m, planId: m?.[1] ?? null };
}

export type ChatMode = 'chat' | 'answer' | 'action' | 'unclear';

/** The live classifier must return exactly the expected object before it can enable writes. */
export function parseMode(raw: string, strict = false): ChatMode | null {
  if (strict) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && Object.keys(parsed).length === 1
        && ['chat', 'answer', 'action', 'unclear'].includes(parsed.mode)) return parsed.mode;
    } catch { /* unrecognized */ }
    return null;
  }
  const m = /{"mode"\s*:\s*"(chat|answer|action|unclear)"}/i.exec(raw)
    ?? /"(chat|answer|action|unclear)"/i.exec(raw);
  return m ? (m[1].toLowerCase() as ChatMode) : null;
}
