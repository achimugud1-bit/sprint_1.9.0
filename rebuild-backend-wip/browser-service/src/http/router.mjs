// Minimal method + path router. Patterns use :name segments.

const SEGMENT = /^:([a-zA-Z][a-zA-Z0-9]*)$/;

function compile(pattern) {
  const keys = [];
  const parts = pattern.split('/').filter(Boolean).map((part) => {
    const m = part.match(SEGMENT);
    if (m) {
      keys.push(m[1]);
      return '([A-Za-z0-9_-]{1,128})';
    }
    return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  });
  return { regex: new RegExp(`^/${parts.join('/')}$`), keys };
}

export function createRouter(routes) {
  const compiled = routes.map((route) => ({ ...route, ...compile(route.pattern) }));
  return {
    /** Returns { route, params }, { methodNotAllowed: true }, or null. */
    match(method, pathname) {
      let pathMatched = false;
      for (const route of compiled) {
        const m = pathname.match(route.regex);
        if (!m) continue;
        pathMatched = true;
        if (route.method !== method) continue;
        const params = {};
        route.keys.forEach((key, i) => { params[key] = m[i + 1]; });
        return { route, params };
      }
      return pathMatched ? { methodNotAllowed: true } : null;
    },
  };
}
