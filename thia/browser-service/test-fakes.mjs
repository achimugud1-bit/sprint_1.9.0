// Shared fakes for AI route tests: Supabase auth, PostgREST tables with row-level security emulated per caller,
// and a scriptable upstream provider. Used only by *.test.mjs files.

export const PROJECT = 'https://project.example.test';
export const ANON = 'anon-key-test';
const TOKENS = { 'token-a': 'user-a', 'token-b': 'user-b' };
const KEY_COLUMNS = { ai_provider_slots: ['user_id', 'slot'], ai_usage_limits: ['user_id'] };

export function createSupabaseFake() {
  const state = {
    tables: { ai_provider_slots: new Map(), ai_usage_events: [], ai_usage_limits: new Map() },
    failStorage: false,
    // Failure modes shaped like real PostgREST responses (code + message, HTTP status).
    dropped: new Set(),        // table not in the schema: 404 PGRST205
    denyAll: false,            // RLS or grants refuse every table call: 403 42501
    expiredJwt: false,         // PostgREST rejects the user's JWT: 401 PGRST301
    silentWrites: false,       // writes succeed but return no row: 200/201 with []
    requests: [],
  };

  function userFor(headers) {
    const token = (headers.get('authorization') ?? '').replace(/^Bearer /, '');
    return TOKENS[token] ?? null;
  }

  function filtersFrom(url) {
    const filters = [];
    for (const [name, value] of url.searchParams) {
      if (name === 'select' || name === 'order' || name === 'limit' || name === 'on_conflict') continue;
      const match = /^(eq|gte)\.(.*)$/.exec(value);
      if (match) filters.push({ column: name, op: match[1], value: match[2] });
    }
    return filters;
  }

  function matches(row, filters) {
    return filters.every((f) => {
      if (f.op === 'eq') return String(row[f.column]) === f.value;
      if (f.op === 'gte') return Date.parse(row[f.column]) >= Date.parse(f.value);
      return false;
    });
  }

  function listFor(name) {
    const store = state.tables[name];
    return store instanceof Map ? [...store.values()] : store;
  }

  function keyOf(name, row) {
    return (KEY_COLUMNS[name] ?? []).map((c) => row[c]).join(':');
  }

  function json(value, status = 200) {
    return new Response(value === null ? '' : JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
  }

  async function rest(url, init, caller) {
    const name = url.pathname.replace('/rest/v1/', '');
    if (!(name in state.tables) || state.dropped.has(name)) {
      return json({ code: 'PGRST205', details: null, hint: null, message: `Could not find the table 'public.${name}' in the schema cache` }, 404);
    }
    if (state.expiredJwt) return json({ code: 'PGRST301', details: null, hint: null, message: 'JWT expired' }, 401);
    if (state.denyAll) return json({ code: '42501', details: null, hint: null, message: 'permission denied for table ' + name }, 403);
    if (state.failStorage) return json({ message: 'boom' }, 500);
    const method = init.method ?? 'GET';
    const filters = filtersFrom(url).concat([{ column: 'user_id', op: 'eq', value: caller }]);
    const owned = (row) => row.user_id === caller;
    const store = state.tables[name];

    if (method === 'GET') {
      let rows = listFor(name).filter((row) => owned(row) && matches(row, filters));
      if (name === 'ai_usage_events') rows = rows.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
      return json(rows.map((row) => ({ ...row })));
    }
    if (method === 'POST') {
      const body = JSON.parse(init.body);
      const incoming = Array.isArray(body) ? body : [body];
      const saved = [];
      if (state.silentWrites) return json(String(init.headers?.prefer ?? '').includes('representation') ? [] : null, 201);
      for (const row of incoming) {
        if (row.user_id !== caller) {
          return json({ code: '42501', details: null, hint: null, message: `new row violates row-level security policy for table "${name}"` }, 403);
        }
        if (store instanceof Map) store.set(keyOf(name, row), { ...row });
        else store.push({ ...row });
        saved.push(row);
      }
      return json(String(init.headers?.prefer ?? init.headers?.Prefer ?? '').includes('representation') ? saved : null, 201);
    }
    if (method === 'PATCH') {
      const patch = JSON.parse(init.body);
      const rows = listFor(name).filter((row) => owned(row) && matches(row, filters));
      if (state.silentWrites) return json([], 200);
      rows.forEach((row) => Object.assign(row, patch));
      return json(rows.map((row) => ({ ...row })));
    }
    if (method === 'DELETE') {
      for (const row of listFor(name).filter((r) => owned(r) && matches(r, filters))) {
        if (store instanceof Map) store.delete(keyOf(name, row));
        else store.splice(store.indexOf(row), 1);
      }
      return new Response(null, { status: 204 });
    }
    return json({ message: 'method' }, 405);
  }

  // Returns a promise only for URLs this fake owns; otherwise null, so the caller can use the real fetch.
  function handle(input, init = {}) {
    const url = new URL(typeof input === 'string' ? input : input.url);
    const headers = new Headers(init.headers ?? {});
    if (url.origin === PROJECT && url.pathname === '/auth/v1/user') {
      const user = userFor(headers);
      return Promise.resolve(!user || headers.get('apikey') !== ANON ? json({}, 401) : json({ id: user }));
    }
    if (url.origin === PROJECT && url.pathname.startsWith('/rest/v1/')) {
      const caller = userFor(headers);
      if (!caller) return Promise.resolve(json({}, 401));
      state.requests.push({ table: url.pathname, method: init.method ?? 'GET' });
      return rest(url, init, caller);
    }
    return null;
  }

  return { state, handle, userFor };
}

/** A scriptable chat-completions upstream. `responder(call)` returns a Response for each call. */
export function createUpstream(host) {
  const calls = [];
  let responder = () => okStream();
  return {
    calls,
    setResponder(fn) { responder = fn; },
    handle(url, init) {
      if (new URL(url).hostname !== host) return null;
      const body = JSON.parse(init.body);
      const call = { url, auth: init.headers.authorization, body };
      calls.push(call);
      return Promise.resolve(responder(call));
    },
  };
}

/** Streams a short reply; the final chunk carries Groq's x_groq usage object, as the provider reports it. */
export function okStream({ usage = { prompt_tokens: 120, completion_tokens: 30 }, model = 'openai/gpt-oss-120b' } = {}) {
  const chunks = [
    { choices: [{ delta: { content: 'hi' } }] },
    { choices: [{ delta: {}, finish_reason: 'stop' }], x_groq: { id: 'req_1', usage } },
  ];
  const text = chunks.map((c) => `data: ${JSON.stringify({ model, ...c })}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

export function jsonReply(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}
