// Route table. Paths and methods match rebuild/contracts/browser-api.md exactly.
export const BROWSER_ROUTES = [
  { name: 'createSession', method: 'POST', pattern: '/api/browser/sessions', auth: true, bodyLimit: 'body' },
  { name: 'getSession', method: 'GET', pattern: '/api/browser/sessions/:sessionId', auth: true },
  { name: 'stopSession', method: 'DELETE', pattern: '/api/browser/sessions/:sessionId', auth: true },
  { name: 'runAction', method: 'POST', pattern: '/api/browser/sessions/:sessionId/action', auth: true, bodyLimit: 'body' },
  { name: 'uploadFile', method: 'POST', pattern: '/api/browser/sessions/:sessionId/upload', auth: true, bodyLimit: 'upload' },
  { name: 'listDownloads', method: 'GET', pattern: '/api/browser/sessions/:sessionId/downloads', auth: true },
  { name: 'getDownload', method: 'GET', pattern: '/api/browser/sessions/:sessionId/downloads/:downloadId', auth: true },
  { name: 'getDownloadContent', method: 'GET', pattern: '/api/browser/sessions/:sessionId/downloads/:downloadId/content', auth: true },
];
