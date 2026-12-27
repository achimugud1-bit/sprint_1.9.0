import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const read = (path) => readFileSync(join(root, path), 'utf8');
const browserTypes = read('src/shared/types/browser.ts');
const browserClient = read('src/features/browser/client/browserService.ts');
const workspaceUi = read('src/features/browser/workspace/ui/AiWorkspace.tsx');
const sharedContractPath = 'rebuild/contracts/browser-api.md';
const backendSpecPath = 'rebuild-backend-wip/spec/contracts/browser-api.md';
const backendOpenApiPath = 'rebuild-backend-wip/browser-service/contracts/browser-api.openapi.json';
const backendRoutesPath = 'rebuild-backend-wip/browser-service/src/app/routes.mjs';

test('website types and shared API contract agree on unknown download-size metadata', () => {
  const contract = read(sharedContractPath);
  const downloadType = browserTypes.slice(
    browserTypes.indexOf('interface BrowserDownload'),
    browserTypes.indexOf('interface BrowserScreenshot'),
  );

  assert.match(downloadType, /size:\s*number\s*\|\s*null/);
  assert.match(downloadType, /tooLarge:\s*boolean\s*\|\s*null/);
  assert.match(contract, /interface BrowserDownload\s*\{[\s\S]*?size:\s*number\s*\|\s*null;[\s\S]*?tooLarge:\s*boolean\s*\|\s*null;/);
});

test('website displays unknown sizes and only disables downloads when the server says too large', () => {
  assert.match(workspaceUi, /function formatSize\(bytes: number \| null\)/);
  assert.match(workspaceUi, /if \(bytes === null\) return 'Size unknown'/);
  assert.match(workspaceUi, /download\.tooLarge === true/);
});

test('browser session storage keys are isolated by Supabase project and user', () => {
  const key = browserClient.match(/export function browserSessionStorageKey\(projectUrl: string, userId: string\): string \{([\s\S]*?)\n\}/);
  assert.ok(key, 'project-aware session key helper must exist');
  assert.match(key[1], /encodeURIComponent\(projectUrl\)/);
  assert.match(key[1], /encodeURIComponent\(userId\)/);
  assert.match(browserClient, /savedBrowserSessionId\(projectUrl: string, userId: string\)/);
  assert.match(browserClient, /savedBrowserSessionId\(credential\.projectUrl, credential\.userId\)/);
});

test('browser workspace clears the active live session when the Supabase project changes', () => {
  assert.match(workspaceUi, /onSupabaseConfigChange\(\(\) => \{/);
  assert.match(workspaceUi, /onSession\(null\)/);
  assert.match(workspaceUi, /Cloud project changed\. Start a new hosted browser session\./);
  assert.match(workspaceUi, /unsubscribeConfig\(\)/);
  assert.match(workspaceUi, /const projectRevision = useRef\(0\)/);
  assert.match(workspaceUi, /projectRevision\.current \+= 1/);
  assert.match(workspaceUi, /refreshForCurrentOwner\(\)/);
  assert.match(workspaceUi, /if \(revision !== projectRevision\.current\) return/);
});

test('browser workspace invalidates sessions and resubscribes when cloud identity changes', () => {
  assert.match(workspaceUi, /authIdentity\.uid !== uid/);
  assert.match(workspaceUi, /Cloud account changed\. Start a new hosted browser session\./);
  assert.match(workspaceUi, /unsubscribeAuth\(\);\s*subscribeAuth\(\);/);
});

test('workspace uploads and downloads stay bound to the owner scope captured before transfer', () => {
  assert.match(workspaceUi, /const ownerScope = await getWorkspaceScope\(\)/);
  assert.match(workspaceUi, /saveWorkspaceFile\(file, ownerScope\)/);
  assert.match(workspaceUi, /if \(revision !== projectRevision\.current\) return/);
});

test('website prefers raw streaming downloads and falls back only when the route is absent', () => {
  assert.match(browserClient, /downloads\/\$\{encodedDownload\}\/content/);
  assert.match(browserClient, /response\.status === 404 \|\| response\.status === 405/);
  assert.match(browserClient, /Legacy JSON\/base64 fallback/);
});

test('backend contract copy stays byte-identical to the shared website contract', {
  skip: !existsSync(join(root, backendSpecPath)),
}, () => {
  assert.equal(read(backendSpecPath), read(sharedContractPath));
});

test('backend OpenAPI schema accepts null only for unknown measured download metadata', {
  skip: !existsSync(join(root, backendOpenApiPath)),
}, () => {
  const spec = JSON.parse(read(backendOpenApiPath));
  const download = spec.components.schemas.BrowserDownload;
  assert.deepEqual(download.required, ['id', 'filename', 'mimeType', 'size', 'tooLarge']);
  assert.deepEqual(download.properties.size.type, ['integer', 'null']);
  assert.deepEqual(download.properties.tooLarge.type, ['boolean', 'null']);
});

test('backend exposes the raw streaming route used by the website', {
  skip: !existsSync(join(root, backendRoutesPath)),
}, () => {
  const routes = read(backendRoutesPath);
  assert.match(routes, /\/downloads\/:downloadId\/content/);
});
