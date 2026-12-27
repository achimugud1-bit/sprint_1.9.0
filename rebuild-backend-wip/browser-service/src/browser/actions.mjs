// Browser action validation, server-side approval gate and dispatch. Client flags never authorize an action.
// Limits and key rules follow the legacy controls module; each deliberate difference is listed in README.
import { createHash } from 'node:crypto';
import { ApiError } from '../http/errors.mjs';
import { assertNavigableUrl } from '../policy/url-policy.mjs';
import { evaluateGate, gateClickAt } from '../policy/action-gate.mjs';
import { isSensitiveTarget } from '../policy/classify.mjs';
import { defaultResolve } from '../net/safe-fetch.mjs';
import { clampPoint } from './limits.mjs';

export const ALLOWED_KEYS = ['Escape', 'Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End'];
const TARGET_ACTIONS = new Set(['click', 'type', 'select_option']);
const ACTIONS = new Set(['inspect', 'screenshot', 'click_at', 'navigate', 'click', 'click_text', 'type', 'press_key',
  'select_option', 'scroll', 'go_back', 'wait']);
const MAX_TEXT = 4000;
const BLOCKED_TYPES = ['password', 'file', 'submit', 'button', 'hidden', 'checkbox', 'radio', 'image', 'reset'];
const FAILED_MESSAGE = 'Could not complete that browser action. Inspect the page again and try once more.';

// Settle times after an action, matching the legacy service (ms). Injectable so tests run without waits.
export const SETTLE = { click_at: 450, click_text: 450, press_key: 250, scroll: 300, go_back: 300 };
const defaultSettle = (ms) => (ms ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve());

const bad = (message) => new ApiError('INVALID_REQUEST', message);
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const hash = (value) => createHash('sha256').update(String(value)).digest('hex');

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
      if (!Number.isInteger(body.x) || !Number.isInteger(body.y)) throw bad('Give x and y as whole pixels from the latest screenshot.');
      if (body.button !== undefined && !['left', 'right', 'double'].includes(body.button)) throw bad('Choose left, right, or double for the click.');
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
      if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > 200) throw bad('Enter the visible text of the control to click.');
      out.text = body.text.trim().replace(/\s+/g, ' ');
      break;
    case 'type':
      if (!isInt(body.index, 0, 1000)) throw bad('Choose a control from the current page.');
      if (typeof body.text !== 'string' || body.text.length > MAX_TEXT) throw bad('Text is too long to enter.');
      Object.assign(out, { index: body.index, text: body.text });
      break;
    case 'press_key':
      if (typeof body.key !== 'string' || !ALLOWED_KEYS.includes(body.key)) {
        throw bad(`That key is not available. Use one of: ${ALLOWED_KEYS.join(', ')}.`);
      }
      out.key = body.key;
      break;
    case 'select_option':
      if (!isInt(body.index, 0, 1000)) throw bad('Choose a control from the current page.');
      if (typeof body.option !== 'string' || !body.option.trim() || body.option.length > 200) throw bad('Choose the option to select.');
      Object.assign(out, { index: body.index, option: body.option.trim() });
      break;
    case 'scroll': {
      if (!['up', 'down', 'top', 'bottom'].includes(body.direction)) throw bad('Choose scroll direction: up, down, top, or bottom.');
      // Legacy clamp: 100 to 3000 pixels; a missing or non-numeric amount means the default.
      const amount = Number.isFinite(body.amount) ? Math.min(3000, Math.max(100, Math.round(body.amount))) : 600;
      Object.assign(out, { direction: body.direction, amount });
      break;
    }
    case 'wait': {
      // Legacy clamp: 500 to 3000 milliseconds; missing means 1000.
      if (body.ms !== undefined && !Number.isFinite(body.ms)) throw bad('Wait time must be a number of milliseconds.');
      out.ms = body.ms === undefined ? 1000 : Math.min(3000, Math.max(500, Math.round(body.ms)));
      break;
    }
    default: break;
  }
  return out;
}

/** Runs a port operation. Browser or page failures become one stable, non-retried 409 with no page detail. */
async function guard(fn, message = FAILED_MESSAGE) {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError('SESSION_STATE_CONFLICT', message, { cause: error });
  }
}

/**
 * Runs one validated action against a session's local handle.
 * `port` is the browser adapter; `store` is the approval store. Optional `resolve` and `settle` are injectable.
 */
export async function runAction({ port, store, identity, sessionId, handle, body, resolve = defaultResolve, settle = defaultSettle }) {
  const a = parseAction(body);
  const inspected = async () => ({ page: await guard(() => port.inspect(handle), 'The page could not be read. Try again shortly.') });
  const perform = (op, args) => guard(() => port.perform(handle, op, args));
  const requireElement = (index) => {
    const el = handle.elements?.[index];
    if (!el) throw new ApiError('SESSION_STATE_CONFLICT', 'The page changed. Inspect it again and choose a control.');
    return el;
  };
  const gate = (action, target) => evaluateGate({ store, identity, sessionId, action, target, approvalToken: a.approvalToken });

  if (a.action === 'inspect') return inspected();

  if (a.action === 'screenshot') {
    const screenshot = await perform('screenshot', {});
    return { screenshot, ...(await inspected()) };
  }

  if (a.action === 'wait') {
    await perform('wait', { ms: a.ms });
    return inspected();
  }

  if (a.action === 'scroll') {
    await perform('scroll', { direction: a.direction, amount: a.amount });
    await settle(SETTLE.scroll);
    return inspected();
  }

  if (a.action === 'go_back') {
    const { moved } = (await perform('go_back', {})) ?? {};
    if (moved === false) throw bad('There is no earlier page to go back to.');
    try {
      await assertNavigableUrl(port.url(handle), { resolve });
    } catch {
      // Going back led somewhere disallowed: clear the page, as the legacy service did.
      await guard(() => port.perform(handle, 'navigate_blank', {})).catch(() => {});
      throw new ApiError('ACTION_BLOCKED', 'Going back led to an address that is not allowed in the hosted browser. The page was cleared.');
    }
    await settle(SETTLE.go_back);
    return inspected();
  }

  if (a.action === 'navigate') {
    const href = await assertNavigableUrl(a.url, { resolve }); // ACTION_BLOCKED or INVALID_REQUEST
    await perform('navigate', { url: href });
    return inspected();
  }

  if (a.action === 'click_at') {
    const viewport = port.viewport?.(handle) ?? { width: 1280, height: 800 };
    try {
      clampPoint(a.x, a.y, viewport);
    } catch (error) {
      throw bad(error.message); // outside the page: refused before any browser operation
    }
    const target = await guard(() => port.elementAt(handle, a.x, a.y));
    const unknown = gateClickAt({ target });
    if (unknown) return unknown.result;
    const decision = gate('click_at', { ...target, x: a.x, y: a.y, button: a.button });
    if (!decision.proceed) return decision.result;
    if (target.href) await assertNavigableUrl(target.href, { resolve });
    await perform('click_at', { x: a.x, y: a.y, button: a.button });
    await settle(SETTLE.click_at);
    return inspected();
  }

  if (a.action === 'click_text') {
    const target = await guard(() => port.findTextTarget(handle, a.text));
    // Legacy: no visible control with this text means the page changed. Refuse; never guess a click.
    if (!target) throw new ApiError('SESSION_STATE_CONFLICT', `No visible control says "${a.text}". Inspect the page again.`);
    const decision = gate('click_text', { ...target, text: a.text });
    if (!decision.proceed) return decision.result;
    if (target.href) await assertNavigableUrl(target.href, { resolve });
    if (target.index !== undefined) await perform('click', { index: target.index, label: target.label });
    else await perform('click_text', { text: a.text });
    await settle(SETTLE.click_text);
    return inspected();
  }

  if (a.action === 'click') {
    const el = requireElement(a.index);
    const decision = gate('click', { ...el, index: a.index });
    if (!decision.proceed) return decision.result;
    if (el.href) await assertNavigableUrl(el.href, { resolve });
    await perform('click', { index: a.index, label: el.label });
    return inspected();
  }

  if (a.action === 'type') {
    // A missing index is not an error here: overlay editors can disappear after a click (legacy rule).
    // The focused box is then checked against the last click, exactly as for a known control.
    const el = handle.elements?.[a.index] ?? null;
    if (el?.type === 'password' || el?.type === 'file') {
      return { needsHuman: true, reason: 'This field may contain sensitive information. Enter it yourself in the live browser.' };
    }
    const fieldOk = Boolean(el) && !el.disabled && (
      (el.tag === 'input' && !BLOCKED_TYPES.includes(el.type))
      || el.tag === 'textarea'
      || (el.editable && el.tag !== 'input' && el.tag !== 'textarea'));
    if (!fieldOk) {
      // Visual editors open a text box on click. Type into that focused box only when it is the one the last click focused.
      const focused = await guard(() => port.activeControl(handle));
      if (focused?.editable && !['password', 'file'].includes(focused.type)) {
        const clicked = await guard(() => port.lastClick(handle));
        // Legacy indexIsLastClick: same index, or the same label as the element that was clicked.
        const sameAsClick = Boolean(clicked) && (!el || (clicked.index !== null && clicked.index === a.index) || (Boolean(clicked.label) && el.label === clicked.label));
        if (!sameAsClick || !(await guard(() => port.focusMatchesLastClick(handle)))) {
          return { needsHuman: true, reason: 'Thiã could not tell which text box you clicked. Click the text box first, then ask Thiã to inspect the page again.' };
        }
        const decision = gate('type', { tag: focused.tag, type: focused.type, label: focused.label, valueHash: hash(a.text) });
        if (!decision.proceed) return decision.result;
        // Typing a newline would press Enter, which can submit a form. Keep focused-box text on one line.
        if (/[\r\n]/.test(a.text)) throw bad('Text for this box must be on one line.');
        await perform('type_focused', { text: a.text });
        return inspected();
      }
      return { needsHuman: true, reason: 'Thiã could not find an editable text box to type into. Click the text box first, then ask Thiã to inspect the page again.' };
    }
    const decision = gate('type', { ...el, index: a.index, valueHash: hash(a.text) });
    if (!decision.proceed) return decision.result;
    await perform('type', { index: a.index, text: a.text });
    return inspected();
  }

  if (a.action === 'select_option') {
    const el = requireElement(a.index);
    if (el.tag !== 'select') throw bad('Choose a dropdown from the latest browser inspection.');
    // The option text is classified like a label, so a sensitive option needs approval (legacy gateFor).
    const decision = gate('select_option', { ...el, index: a.index, option: a.option, text: a.option });
    if (!decision.proceed) return decision.result;
    await perform('select_option', { index: a.index, option: a.option });
    return inspected();
  }

  if (a.action === 'press_key') {
    const focused = await guard(() => port.focusedTarget(handle));
    // Legacy rules: Enter in a form, on a button or link, or on a sensitive field is for the person.
    if (a.key === 'Enter') {
      if (!focused || focused.formId || focused.tag === 'button' || focused.role === 'button' || focused.tag === 'a') {
        return { needsHuman: true, reason: 'Pressing Enter here could submit or confirm something. Complete this step yourself in the live browser.' };
      }
      if (isSensitiveTarget(focused)) {
        return { needsHuman: true, reason: 'This field may contain sensitive information. Complete it yourself in the live browser.' };
      }
    }
    await perform('press_key', { key: a.key });
    await settle(SETTLE.press_key);
    return inspected();
  }

  throw bad('Unsupported browser action.');
}

export { TARGET_ACTIONS };
