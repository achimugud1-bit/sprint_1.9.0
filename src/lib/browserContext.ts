import type { BrowserContextSnapshot } from './browserService';

/**
 * Builds the browser facts a reply starts with, from one read-only snapshot. Each fact is labelled so the model
 * can tell what it already knows from what it must check with a tool, and what it cannot know at all.
 * Pure: the caller supplies the snapshot, the site-trust answer, and the saved checkpoint.
 */

export interface BrowserCheckpoint { url: string; title: string; label: string }

const MAX_TAB_LINES = 10;

function clip(value: string, max: number): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, max);
}

export function browserContextBlock(input: {
  snapshot: BrowserContextSnapshot | null;
  origin: string | null;
  trusted: boolean;
  checkpoint: BrowserCheckpoint | null;
}): string {
  const { snapshot, origin, trusted, checkpoint } = input;
  const head = 'Browser context, read at the start of this reply:';
  if (!snapshot) {
    return `${head}\nSession: none is open. Do not claim to control or inspect a website.`;
  }
  if (snapshot.status === 'unavailable') {
    const why = snapshot.reason === 'session_ended'
      ? 'The hosted browser session has ended.'
      : `The hosted browser could not be read (${clip(snapshot.message, 160)}).`;
    return [
      head,
      `Session: not readable. ${why}`,
      'Unavailable now: the current address, title, tabs, and page contents. Do not state or guess them, and do not reuse an address from earlier replies as current.',
      'If the task needs the page, say the browser could not be read and ask the user to reopen it in the workspace.',
    ].join('\n');
  }

  const lines = [head, 'Immediately available:', '- Session: open and readable.'];
  lines.push(`- Current page: ${clip(snapshot.title, 160) || 'untitled'} at ${clip(snapshot.url, 300)}`);
  if (!origin) {
    lines.push('- Ordinary controls: not available on this address (only http and https pages can be used).');
  } else if (trusted) {
    lines.push(`- Ordinary controls: allowed on ${origin}.`);
  } else {
    lines.push(`- Ordinary controls: not yet allowed on ${origin}. The user must allow it with the workspace shield before clicks or typing.`);
  }
  lines.push(snapshot.activeDialog
    ? `- Visible dialog: "${clip(snapshot.activeDialog, 120)}".`
    : '- Visible dialog: none detected by the standard dialog check (dialogs only in standard dialog markup).');

  const tabs = snapshot.tabs;
  if (!snapshot.tabsKnown) {
    lines.push('- Tabs: not retrieved for this reply. Do not say whether other tabs are open or not.');
  } else if (snapshot.tabCount > 1) {
    lines.push(`- Tabs: ${snapshot.tabCount} open. Thiã acts on the active tab, the last one.`);
    for (const tab of tabs.slice(0, MAX_TAB_LINES)) {
      if (!tab.accessible) {
        lines.push(`  - Tab ${tab.index + 1}${tab.active ? ' (active)' : ''}: could not be read.`);
      } else {
        lines.push(`  - Tab ${tab.index + 1}${tab.active ? ' (active)' : ''}: ${clip(tab.title, 100) || 'untitled'} at ${clip(tab.url, 200)}`);
      }
    }
    if (snapshot.tabCount > tabs.length) lines.push(`  - ${snapshot.tabCount - tabs.length} more tab(s) not listed.`);
  } else {
    lines.push('- Tabs: 1 open (confirmed by the session snapshot).');
  }

  lines.push(checkpoint
    ? `- Last verified checkpoint: ${clip(checkpoint.label, 120) || 'a verified step'} on ${clip(checkpoint.title, 120) || 'untitled'} at ${clip(checkpoint.url, 300)}${checkpoint.url === snapshot.url ? ' (current page).' : ' (not the current page; check before continuing from it).'}`
    : '- Last verified checkpoint: none recorded for this task.');

  lines.push(
    'Requires inspection (not known yet; check with browser_inspect or browser_find_controls): control names and indexes, page text, and whether a click or typing will succeed.',
    'Unavailable: control indexes and page text from earlier replies are no longer valid. Do not use them.',
    'Not confirmed: whether the page has hidden, off-screen, or unlisted content. Say so only when a tool result shows it; otherwise say it has not been checked.',
  );
  return lines.join('\n');
}
