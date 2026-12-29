// Independent web research for THIA. Search and source retrieval run here, server-side, so the provider key
// never reaches the browser and any model (text or image) can use them. Provider: Tavily
// (POST https://api.tavily.com/search and POST https://api.tavily.com/extract, Bearer auth).
// Every result is returned with the URL it came from; nothing here invents a title, URL, or date.

export const RESEARCH_PROVIDER = 'tavily';
const SEARCH_URL = 'https://api.tavily.com/search';
const EXTRACT_URL = 'https://api.tavily.com/extract';
export const SEARCH_TIMEOUT_MS = 15_000;
export const READ_TIMEOUT_MS = 30_000;
export const MAX_QUERY_CHARS = 300;
export const MAX_RESULTS = 5;
export const MAX_READ_URLS = 5;
export const MAX_CONTENT_CHARS = 12_000;

/** Error with a stable `code` the app can show without guessing. */
export class ResearchError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** Plain-text query check: non-empty, bounded, no control characters. */
export function cleanQuery(value) {
  if (typeof value !== 'string') throw new ResearchError('bad_request', 'The search needs a query.', 400);
  const query = value.replace(/\s+/g, ' ').trim();
  if (!query) throw new ResearchError('bad_request', 'The search query is empty.', 400);
  if (query.length > MAX_QUERY_CHARS) throw new ResearchError('bad_request', `Keep the search query under ${MAX_QUERY_CHARS} characters.`, 400);
  if (/[\u0000-\u001f\u007f]/.test(query)) throw new ResearchError('bad_request', 'The search query has control characters.', 400);
  return query;
}

/** Only public https URLs without credentials, and no bare IP or localhost addresses. */
export function cleanSourceUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  if (!host.includes('.') || host === 'localhost' || host.endsWith('.localhost') || /^[\d.]+$/.test(host) || host.includes(':')) return null;
  url.hash = '';
  return url.href;
}

/** ISO calendar date (YYYY-MM-DD) from a provider date, or null when the provider gave none or it cannot be read. */
export function publishedDate(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return null;
  return new Date(time).toISOString().slice(0, 10);
}

/** Map a Tavily search response to the app's result shape. Results without a valid https URL are dropped. */
export function normalizeSearch(json) {
  const raw = Array.isArray(json?.results) ? json.results : [];
  const results = [];
  for (const item of raw) {
    const url = cleanSourceUrl(item?.url);
    if (!url) continue;
    const title = typeof item.title === 'string' && item.title.trim() ? item.title.trim().slice(0, 300) : url;
    const snippet = typeof item.content === 'string' ? item.content.trim().slice(0, 1200) : '';
    results.push({ title, url, snippet, publishedAt: publishedDate(item.published_date) });
    if (results.length >= MAX_RESULTS) break;
  }
  return results;
}

/** Map a Tavily extract response. Each requested URL is reported once: read, or failed with a reason. */
export function normalizeExtract(json, requested) {
  const byUrl = new Map();
  for (const item of Array.isArray(json?.results) ? json.results : []) {
    const url = cleanSourceUrl(item?.url);
    if (!url) continue;
    const content = typeof item.raw_content === 'string' ? item.raw_content.trim() : '';
    if (content) byUrl.set(url, { url, status: 'read', content: content.slice(0, MAX_CONTENT_CHARS) });
  }
  for (const item of Array.isArray(json?.failed_results) ? json.failed_results : []) {
    const url = cleanSourceUrl(item?.url);
    if (url && !byUrl.has(url)) byUrl.set(url, { url, status: 'failed', error: 'The page could not be read.' });
  }
  return requested.map((url) => byUrl.get(url) ?? { url, status: 'failed', error: 'The page did not come back from the reader.' });
}

function providerError(status) {
  if (status === 401 || status === 403) return new ResearchError('provider_rejected', 'The search provider rejected the service key. The owner must check it.', 502);
  if (status === 429 || status === 432 || status === 433) return new ResearchError('rate_limited', 'The search provider is rate-limited or out of quota. Try again later.', 503);
  return new ResearchError('provider_unavailable', 'The search provider did not answer. Try again in a moment.', 502);
}

/**
 * Build the research provider. `fetchImpl` and `apiKey` are injected so tests run without the network.
 * With no key the provider reports `available: false` and every call fails with `not_configured`.
 */
export function createResearchProvider({ apiKey, fetchImpl = fetch } = {}) {
  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  const available = Boolean(key);

  async function post(url, body, timeoutMs) {
    if (!available) throw new ResearchError('not_configured', 'Web research is not set up on the service yet.', 503);
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw new ResearchError('timeout', 'The search took too long. Try again, or answer without it.', 504);
      }
      throw new ResearchError('provider_unavailable', 'The search provider could not be reached.', 502);
    }
    if (!response.ok) throw providerError(response.status);
    return response.json().catch(() => {
      throw new ResearchError('provider_unavailable', 'The search provider sent an unreadable answer.', 502);
    });
  }

  return {
    available,
    provider: RESEARCH_PROVIDER,
    async search(rawQuery) {
      const query = cleanQuery(rawQuery);
      const json = await post(SEARCH_URL, {
        query,
        max_results: MAX_RESULTS,
        search_depth: 'basic',
        include_answer: false,
        include_raw_content: false,
        include_images: false,
        include_published_date: true,
      }, SEARCH_TIMEOUT_MS);
      // An empty list is a real answer: the app reports "no results" rather than an error.
      return normalizeSearch(json);
    },
    async read(rawUrls) {
      const urls = (Array.isArray(rawUrls) ? rawUrls : []).slice(0, MAX_READ_URLS).map(cleanSourceUrl);
      const valid = urls.filter(Boolean);
      if (!valid.length) throw new ResearchError('bad_request', 'No valid https source address was given.', 400);
      const json = await post(EXTRACT_URL, {
        urls: valid,
        extract_depth: 'basic',
        format: 'markdown',
        include_images: false,
        include_favicon: false,
        include_usage: false,
      }, READ_TIMEOUT_MS);
      return normalizeExtract(json, valid);
    },
  };
}
