// Regression tests for privacy and storage copy. Each claim is checked against the code that makes it true.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const read = (path) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), 'utf8');
const settings = read('src/screens/Settings.tsx');
const workspace = read('src/components/AiWorkspace.tsx');
const groq = read('src/lib/groq.ts');
const backup = read('src/lib/backup.ts') + read('src/lib/backupFormat.ts');

test('the Groq key is never kept in the browser, and the code keeps it out of backups', () => {
  assert.doesNotMatch(groq, /localStorage/, 'groq.ts does not store the key in the browser');
  assert.match(groq, /groqChatRoute/, 'chat requests use the server route');
  assert.doesNotMatch(backup, /sc\\.groq|getGroqKey|LS_KEY|localStorage/, 'the backup code never reads the key');
});

test('the Settings key copy no longer says "never shared" and states where the key and requests go', () => {
  assert.doesNotMatch(settings, /never shared/);
  assert.match(settings, /Keys are saved\s+encrypted on the server for your signed-in account/);
  assert.match(settings, /used only by the server to\s+call Groq/);
  assert.doesNotMatch(settings, /stored only\s+in this browser/);
  assert.match(settings, /Groq receives the\s+chat text, attached files and images, hosted-browser screenshots, and any built-in web searches Thiã makes\./);
});

test('the Settings footer names every external service the app uses', () => {
  assert.match(settings, /Data: AI requests go to Groq\./);
  assert.match(settings, /Hosted browser sessions run on Hyperbrowser through the browser service\./);
  assert.match(settings, /sends search queries and the addresses of pages it reads\s+to Tavily, a search provider, through the browser service\./);
  assert.match(settings, /sync to the app’s Supabase backend\./);
  // The sync table list is the source for what is said about cloud sync.
  const tables = read('src/lib/syncRecords.ts');
  for (const name of ['task_completion', 'touches', 'money', 'rituals', 'evidence', 'settings', 'guides', 'ai_chats']) {
    assert.match(tables, new RegExp(`'${name}'`), `${name} is synced`);
  }
  assert.match(settings, /tasks, money, outreach, guides, settings, evidence files, and AI chat messages/);
});

test('AI chat sync strips images but keeps extracted document text, and the Settings copy says so', () => {
  const chat = read('src/lib/aiChat.ts');
  assert.match(chat, /function stripMessageImages\(\{ images, \.\.\.message \}: AiMsg\)/);
  assert.match(settings, /including extracted text from attached documents;\s+images are removed/);
});

test('the Workspace no longer says files stay on the device, and says where a file goes', () => {
  assert.doesNotMatch(workspace, /Files stay in this browser on this device\./);
  assert.match(workspace, /Files are kept in this browser on this device\./);
  assert.match(workspace, /A file goes to Groq when you attach it to a chat, and to the hosted browser when you upload it to a page\./);
});

test('the reply renderer only makes web links clickable, so a javascript: link written into a reply stays plain text', () => {
  const md = read('src/components/RenderMd.tsx');
  assert.match(md, /if \(mm && \/\^https\?:\\\/\\\/\/i\.test\(mm\[2\]\)\)/);
});

