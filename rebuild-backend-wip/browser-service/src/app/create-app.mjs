// Service composition: request pipeline, CORS, identity, routing and error mapping.
import { createServer } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { createAuthenticator } from '../auth/supabase-auth.mjs';
import { decideCors } from '../http/cors.mjs';
import { ApiError, errorBody, toApiError } from '../http/errors.mjs';
import { readJsonBody, sendJson } from '../http/respond.mjs';
import { createRouter } from '../http/router.mjs';
import { createLogger } from '../observability/redact.mjs';
import { createSupabaseRegistry } from '../registry/supabase-registry.mjs';
import { createHyperbrowserClient } from '../provider/hyperbrowser/client.mjs';
import { createSessionService, sessionStartRules } from '../sessions/service.mjs';
import { createPlaywrightPort } from '../browser/playwright-port.mjs';
import { runAction } from '../browser/actions.mjs';
import { createApprovalStore } from '../policy/approval-tokens.mjs';
import { createTransferService } from '../transfers/service.mjs';
import { createRateLimiter } from '../limits/rate-limiter.mjs';
import { createSafeFetcher } from '../net/safe-fetch.mjs';
import { resolveRequestId } from '../observability/request-id.mjs';
import { BROWSER_ROUTES } from './routes.mjs';

const NOT_CONFIGURED_HANDLER = async () => {
  throw new ApiError('SERVICE_UNAVAILABLE', 'This browser operation is not available yet.');
};

/** Route handlers backed by the session service. Other routes keep the stable 503 until implemented. */
export function createSessionHandlers(sessionService, { port, store, transfers, rateLimiter }) {
  return {
    uploadFile: ({ identity, params, body }) => transfers.upload(identity, params.sessionId, body),
    listDownloads: ({ identity, params }) => transfers.listDownloads(identity, params.sessionId),
    getDownload: ({ identity, params }) => transfers.getDownload(identity, params.sessionId, params.downloadId),
    getDownloadContent: ({ identity, params }) => transfers.getDownloadContent(identity, params.sessionId, params.downloadId),
    createSession: ({ identity }) => sessionService.start(identity),
    getSession: ({ identity, params }) => sessionService.get(identity, params.sessionId),
    stopSession: ({ identity, params }) => sessionService.stop(identity, params.sessionId),
    runAction: async ({ identity, params, body }) => {
      // Checked before any registry or provider call, so a refused request costs nothing upstream.
      const quota = rateLimiter.consume('actionsPerMinute', identity.userId);
      if (!quota.allowed) {
        throw new ApiError('RATE_LIMITED', 'Too many browser actions. Wait a moment and try again.', { retryAfterSeconds: quota.retryAfterSeconds });
      }
      const state = await sessionService.ownedLocal(identity, params.sessionId);
      const result = await runAction({ port, store, identity, sessionId: params.sessionId, handle: state.handle, body });
      return { body: result };
    },
  };
}

/**
 * Builds the HTTP server. `handlers` maps route names to async (ctx) => { status?, body, headers? }.
 * Routes without a handler return a stable 503 until implemented.
 */
export function createBrowserService({
  config,
  handlers: extraHandlers = {},
  fetchImpl = fetch,
  logger = createLogger(),
  registry = createSupabaseRegistry({ fetchImpl }),
  provider = createHyperbrowserClient({ apiKey: config?.hyperbrowserApiKey, fetchImpl, timeoutMs: config?.timeouts.providerMs }),
  browser = createPlaywrightPort(),
  approvalStore = createApprovalStore(),
  limiter,
  downloadFetcher = createSafeFetcher(),
  downloadOptions = {},
} = {}) {
  if (!config) throw new Error('createBrowserService requires a config');
  const authenticate = createAuthenticator({ config, fetchImpl });
  const router = createRouter(BROWSER_ROUTES);
  const rateLimiter = limiter ?? createRateLimiter({
    rules: {
      ...sessionStartRules({ cooldownMs: config.rates.startCooldownMs, startsPerHour: config.rates.startsPerHour }),
      actionsPerMinute: { limit: config.rates.actionsPerMinute, windowMs: 60_000 },
    },
  });
  const sessionService = createSessionService({ registry, provider, browser, logger, limiter: rateLimiter });
  const transfers = createTransferService({ provider, browser, sessions: sessionService, limits: config.limits, fetcher: downloadFetcher, ...downloadOptions });
  const handlers = { ...createSessionHandlers(sessionService, { port: browser, store: approvalStore, transfers, rateLimiter }), ...extraHandlers };

  return createServer(async (req, res) => {
    const started = Date.now();
    const requestId = resolveRequestId(req.headers['x-request-id']);
    res.setHeader('x-request-id', requestId);
    let routeName = 'unmatched';
    let cors = { allowed: false, headers: {} };
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      cors = decideCors(req.headers.origin, config.allowedOrigins);

      if (req.method === 'OPTIONS') {
        if (!cors.allowed) throw new ApiError('ORIGIN_NOT_ALLOWED', 'Origin not allowed.');
        return sendJson(res, 204, {}, cors.headers);
      }
      if (req.method === 'GET' && url.pathname === '/health') {
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'GET' && url.pathname === '/health/ready') {
        const ready = config.problems.length === 0;
        return sendJson(res, ready ? 200 : 503, { ok: ready, ...(ready ? {} : { code: 'SERVICE_MISCONFIGURED' }) });
      }

      const matched = router.match(req.method, url.pathname);
      if (!matched) throw new ApiError('NOT_FOUND', 'Not found.');
      if (matched.methodNotAllowed) throw new ApiError('METHOD_NOT_ALLOWED', 'Method not allowed.');
      routeName = matched.route.name;

      if (!cors.allowed) throw new ApiError('ORIGIN_NOT_ALLOWED', 'Origin not allowed.');
      if (config.problems.length > 0) {
        throw new ApiError('SERVICE_MISCONFIGURED', 'Browser service is not configured.');
      }

      const identity = matched.route.auth ? await authenticate(req.headers) : null;
      const bodyLimit = matched.route.bodyLimit === 'upload'
        ? config.limits.maxUploadBodyBytes
        : matched.route.bodyLimit === 'body' ? config.limits.maxActionBodyBytes : 0;
      const body = bodyLimit && req.method !== 'GET' ? await readJsonBody(req, bodyLimit) : undefined;

      const handler = handlers[matched.route.name] ?? NOT_CONFIGURED_HANDLER;
      const result = await handler({
        requestId,
        params: matched.params,
        identity,
        body,
        query: url.searchParams,
        config,
        route: routeName,
      });
      if (result?.stream) {
        // Headers go out first, then the body is piped with backpressure. From here on an error can only
        // end the connection; a JSON error body would be invalid after binary headers.
        const { status = 200, headers = {}, body } = result.stream;
        res.writeHead(status, { ...cors.headers, ...headers, 'x-request-id': requestId });
        const abortUpstream = () => { if (!res.writableFinished) body.destroy(); };
        res.on('close', abortUpstream);
        try {
          await pipeline(body, res);
          logger.info('request.completed', { requestId, route: routeName, method: req.method, status, streamed: true, durationMs: Date.now() - started });
        } catch (streamError) {
          logger.warn('request.stream_aborted', { requestId, route: routeName, code: streamError?.code ?? streamError?.name, durationMs: Date.now() - started });
          res.destroy();
        } finally {
          res.off('close', abortUpstream);
        }
        return;
      }
      const status = result?.status ?? 200;
      const payload = result?.body ?? {};
      logger.info('request.completed', { requestId, route: routeName, method: req.method, status, durationMs: Date.now() - started });
      return sendJson(res, status, payload, { ...cors.headers, ...(result?.headers ?? {}) });
    } catch (error) {
      const apiError = toApiError(error);
      if (apiError.code === 'INTERNAL_ERROR') {
        logger.error('request.failed', { requestId, route: routeName, method: req.method, code: apiError.code, durationMs: Date.now() - started, errorName: error?.name });
      } else {
        logger.warn('request.rejected', { requestId, route: routeName, method: req.method, code: apiError.code, status: apiError.status, durationMs: Date.now() - started });
      }
      const retryHeaders = apiError.retryAfterSeconds !== undefined ? { 'retry-after': String(apiError.retryAfterSeconds) } : {};
      if (!res.headersSent) sendJson(res, apiError.status, errorBody(apiError, requestId), { ...cors.headers, ...retryHeaders });
      else res.end();
    }
  });
}

