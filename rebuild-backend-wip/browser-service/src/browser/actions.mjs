// Browser action validation, server-side approval gate and dispatch. Client flags never authorize an action.
import { ApiError } from '../http/errors.mjs';
import { assertPublicUrl } from '../policy/url-policy.mjs';
import { evaluateGate, gateClickAt } from '../policy/action-gate.mjs';

const TARGET_ACTIONS = new Set(['click', 'type', 'select_option']);
const ACTIONS = new Set(['inspect', 'screenshot', 'click_at', 'navigate', 'click', 'click_text', 'type', 'press_key',
  'select_option', 'scroll', 'go_back', 'wait']);
const MAX_TEXT = 4000;
const MAX_KEY = 40;

const bad = (message) => new ApiError('INVALID_REQUEST', message);
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

/** Validates one action from the contract. Returns a normalized object. */
export function parseAction(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('Request JSON is invalid.');
  const { action } = body;
  if (typeof action !== 'string' || !ACTIONS.has(action)) throw bad('Unsupported browser action.');
  if (body.approvalToken !== undefined && (typeof body.approvalToken !== 'string' || body.approvalToken.length > 128)) {
    throw bad('Approval token is invalid.');
  }
  const out = { action, approvalToken: body.approvalToken };
  switch (action) {
    case 'inspect': case 'screenshot': case 'go_back': break;
    case 'click_at':
      if (!isInt(body.x, 0, 10000) || !isInt(body.y, 0, 10000)) throw bad('Click position is invalid.');
      if (body.button !== undefined && !['left', 'right', 'double'].includes(body.button)) throw bad('Click button is invalid.');
      Object.assign(out, { x: body.x, y: body.y, button: body.button ?? 'left' });
      break;
    case 'navigate':
      if (typeof body.url !== 'string' || !body.url) throw bad('Enter a complete web address.');
      out.url = body.url;
      break;
    case 'click':
      if (!isInt(body.index, 0, 1000)) throw bad('Choose a control from the current page.');
      out.index = body.index;
      break;
    case 'click_text':
      if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > 200) throw bad('Enter the text to click.');
      out.text = body.text.trim();
      break;
    case 'type':
      if (!isInt(body.index, 0, 1000)) throw bad('Choose a control from the current page.');
      if (typeof body.text !== 'string' || body.text.length > MAX_TEXT) throw bad('Text is invalid or too long.');
      Object.assign(out, { index: body.index, text: body.text });
      break;
    case 'press_key':
      if (typeof body.key !== 'string' || !body.key || body.key.length > MAX_KEY || !/^[A-Za-z0-9+ ]+$/.test(body.key)) {
        throw bad('Key is invalid.');
      }
      out.key = body.key;
      break;
    case 'select_option':
      if (!isInt(body.index, 0, 1000)) throw bad('Choose a control from the current page.');
      if (typeof body.option !== 'string' || !body.option || body.option.length > 200) throw bad('Option is invalid.');
      Object.assign(out, { index: body.index, option: body.option });
      break;
    case 'scroll': {
      if (!['up', 'down', 'top', 'bottom'].includes(body.direction)) throw bad('Scroll direction is invalid.');
      const amount = body.amount ?? 600;
      if (!isInt(amount, 1, 10000)) throw bad('Scroll amount is invalid.');
      Object.assign(out, { direction: body.direction, amount });
      break;
    }
    case 'wait': {
      const ms = body.ms ?? 1000;
      if (!isInt(ms, 0, 10000)) throw bad('Wait time is invalid.');
      out.ms = ms;
      break;
    }
    default: break;
  }
  return out;
}

/**
 * Runs one validated action against a session's local handle.
 * `port` is the browser adapter; `store` is the approval store; `inspect` refreshes the page.
 */
export async function runAction({ port, store, identity, sessionId, handle, body }) {
  const a = parseAction(body);
  const inspected = () => port.inspect(handle).then((page) => ({ page }));
  const requireElement = (index) => {
    const el = handle.elements?.[index];
    if (!el) throw new ApiError('SESSION_STATE_CONFLICT', 'The page changed. Inspect it again and choose a control.');
    return el;
  };

  if (a.action === 'inspect') return inspected();
  if (a.action === 'screenshot') return { screenshot: await port.perform(handle, 'screenshot', {}) };
  if (a.action === 'go_back' || a.action === 'wait' || a.action === 'scroll') {
    const op = a.action === 'scroll' ? 'scroll' : a.action;
    const args = a.action === 'scroll'
      ? { delta: (a.direction === 'up' || a.direction === 'top' ? -1 : 1) * (a.direction === 'top' || a.direction === 'bottom' ? 100000 : a.amount) }
      : a.action === 'wait' ? { ms: a.ms } : {};
    await port.perform(handle, op, args);
    return inspected();
  }

  const gate = (action, target) => evaluateGate({ store, identity, sessionId, action, target, approvalToken: a.approvalToken });
  let decision;

  if (a.action === 'navigate') {
    const href = assertPublicUrl(a.url); // ACTION_BLOCKED or INVALID_REQUEST
    await port.perform(handle, 'navigate', { url: href });
    return inspected();
  }

  if (a.action === 'click_at') {
    const target = await port.elementAt(handle, a.x, a.y);
    const unknown = gateClickAt({ target });
    if (unknown) return unknown.result;
    decision = gate('click_at', { ...target, x: a.x, y: a.y, button: a.button });
    if (!decision.proceed) return decision.result;
    if (target.href) assertPublicUrl(target.href);
    await port.perform(handle, 'click_at', { x: a.x, y: a.y, button: a.button });
    return inspected();
  }

  if (a.action === 'click_text') {
    const target = await port.findTextTarget(handle, a.text);
    if (!target) return { needsHuman: true, reason: 'That text is not a recognized control on the page. Complete it yourself in the live browser.' };
    decision = gate('click_text', { ...target, text: a.text });
    if (!decision.proceed) return decision.result;
    await port.perform(handle, 'click_text', { text: a.text });
    return inspected();
  }

  if (TARGET_ACTIONS.has(a.action)) {
    const el = requireElement(a.index);
    decision = gate(a.action, { ...el, index: a.index, option: a.option });
    if (!decision.proceed) return decision.result;
    if (a.action === 'click') {
      if (el.href) assertPublicUrl(el.href);
      await port.perform(handle, 'click', { index: a.index });
    } else if (a.action === 'type') {
      await port.perform(handle, 'type', { index: a.index, text: a.text });
    } else {
      await port.perform(handle, 'select_option', { index: a.index, option: a.option });
    }
    return inspected();
  }

  if (a.action === 'press_key') {
    const focused = await port.focusedTarget(handle);
    // Enter on a form or button can submit; treat an unknown focused element as human-only.
    const risky = /^(enter|return)$/i.test(a.key);
    if (risky) {
      decision = gate('press_key', focused ?? null);
      if (!decision.proceed) return decision.result;
    }
    await port.perform(handle, 'press_key', { key: a.key });
    return inspected();
  }

  throw bad('Unsupported browser action.');
}
