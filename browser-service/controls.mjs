/**
 * Page-side control discovery and interaction primitives for the hosted browser.
 * Pure helpers (matching, key guard, normalizers) are exported for offline tests.
 */
import { createHash } from 'node:crypto';
import { browserUrl, requiresHumanControl } from './policy.mjs';

export const MAX_ELEMENTS = 80;
export const MAX_PAGE_CHARS = 12_000;
/** Hash of a DOM path. The raw path stays on the server and never reaches the model or the client. */
export const pathHashOf = (path) => createHash('sha256').update(String(path ?? '')).digest('hex');

function withPathHash(found) {
  if (!found) return null;
  const { path, ...rest } = found;
  return { ...rest, pathHash: pathHashOf(path) };
}

export const ALLOWED_KEYS = ['Escape', 'Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End'];

/**
 * Runs inside the page (serialized by Playwright, so it must stay self-contained).
 * Tags visible, useful controls with data-sprint-id and returns descriptors ordered by usefulness.
 */
function collectControlsInPage(limit) {
  const SELECTOR = 'a,button,input,textarea,select,h1,h2,h3,h4,h5,h6,iframe,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=textbox],[role=combobox],[role=checkbox],[role=radio],[role=switch],[onclick],[tabindex]:not([tabindex="-1"]),[contenteditable="true"],[contenteditable=""],[aria-haspopup]';
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  // The first visible dialog, the one the model is told about as activeDialog.
  const activeDialogNode = () => {
    for (const node of document.querySelectorAll('[role="dialog"],[role="alertdialog"],dialog[open],[aria-modal="true"]')) {
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      if (style.display === 'none' || style.visibility === 'hidden' || rect.width < 2 || rect.height < 2) continue;
      return node;
    }
    return null;
  };
  const dialogNode = activeDialogNode();
  const hiddenHere = (el) => {
    for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || Number(style.opacity) <= 0.02) return true;
    }
    return false;
  };
  const clean = (value) => String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, 180);
  const visibleText = (el) => clean(el.innerText || el.textContent || '');
  const hasMedia = (el) => Boolean(el.querySelector && el.querySelector('img,svg,video,canvas'));
  const isField = (el) => ['INPUT', 'TEXTAREA', 'SELECT', 'IFRAME'].includes(el.tagName) || el.isContentEditable || el.getAttribute('contenteditable') === 'true';
  const labelOf = (el) => {
    if (el.tagName === 'IFRAME') return clean(el.getAttribute('title') || el.getAttribute('name') || '');
    const direct = el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt')
      || ((el.tagName === 'INPUT' || el.tagName === 'BUTTON') ? el.value : '');
    return clean(direct) || visibleText(el) || clean(el.getAttribute('name') || '');
  };
  const roleOf = (el) => {
    const explicit = el.getAttribute('role');
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button') return 'button';
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'select') return 'combobox';
    if (tag === 'input' || tag === 'textarea' || el.isContentEditable) return 'textbox';
    if (tag === 'iframe') return 'frame';
    return 'control';
  };
  function domPath(el) {
    // Structural path from the document (or shadow root) down to el. Shadow hosts appear as #shadow hops.
    const parts = [];
    let node = el;
    for (let guard = 0; node && node.nodeType === 1 && guard < 400; guard++) {
      let index = 1;
      for (let sib = node.previousElementSibling; sib; sib = sib.previousElementSibling) if (sib.localName === node.localName) index++;
      parts.push(node.localName + '[' + index + ']');
      if (node.parentElement) node = node.parentElement;
      else if (node.getRootNode().host) { parts.push('#shadow'); node = node.getRootNode().host; }
      else node = null;
    }
    return parts.reverse().join('/');
  }
  const coveredAt = (el, rect) => {
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    if (x < 0 || y < 0 || x > vw || y > vh) return false;
    const top = el.getRootNode().elementFromPoint(x, y);
    return Boolean(top && top !== el && !el.contains(top) && !top.contains(el));
  };

  // Open shadow roots are searched too, so controls inside web components are inspected and identified.
  const roots = [document];
  for (let i = 0; i < roots.length && roots.length < 64; i++) {
    for (const host of roots[i].querySelectorAll('*')) {
      if (host.shadowRoot && roots.length < 64) roots.push(host.shadowRoot);
    }
  }

  const found = new Map();
  const consider = (el, source) => {
    if (found.has(el)) return;
    if (hiddenHere(el)) return;
    if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    const inView = rect.bottom > 0 && rect.right > 0 && rect.top < vh && rect.left < vw;
    const label = labelOf(el);
    // Empty anchors (for example Carrd's locked-widget ghost links) are not real controls.
    if (!label && !hasMedia(el) && !isField(el)) return;
    found.set(el, { el, rect, inView, label, source });
  };

  for (const root of roots) for (const el of root.querySelectorAll(SELECTOR)) consider(el, 'selector');
  // Visual builders often make clickable headings and cards out of plain divs with a pointer cursor.
  let scanned = 0;
  for (const root of roots) for (const el of root.querySelectorAll('div,span,p,li,label,section,article,img')) {
    if (++scanned > 1500) break;
    if (getComputedStyle(el).cursor !== 'pointer') continue;
    if (el.children.length > 4) continue;
    consider(el, 'cursor');
  }

  const rows = [];
  for (const { el, rect, inView, label, source } of found.values()) {
    const tag = el.tagName.toLowerCase();
    const covered = inView ? coveredAt(el, rect) : false;
    const role = roleOf(el);
    let score = (inView ? 100 : 0) + (covered ? -60 : 40) + (label ? 30 : 0);
    if (['a', 'button', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'select', 'input', 'textarea'].includes(tag)) score += 10;
    if (source === 'cursor') score += 5;
    rows.push({
      el, score, covered,
      desc: {
        tag,
        type: (el.getAttribute('type') || '').toLowerCase(),
        label,
        role,
        disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
        href: tag === 'a' ? el.href : '',
        formId: Boolean(el.closest && el.closest('form')),
        // Inside the active dialog, and a button that would submit its form (no type attribute counts).
        inDialog: Boolean(dialogNode && dialogNode.contains(el)),
        submits: tag === 'button' && el.type === 'submit',
        path: domPath(el),
        inView,
        covered,
        editable: Boolean(el.isContentEditable || el.getAttribute('contenteditable') === 'true' || tag === 'input' || tag === 'textarea'),
        options: tag === 'select' ? Array.from(el.options).slice(0, 30).map((o) => clean(o.label || o.text)) : undefined,
      },
    });
  }
  rows.sort((a, b) => b.score - a.score);
  for (const root of roots) for (const old of root.querySelectorAll('[data-sprint-id]')) old.removeAttribute('data-sprint-id');
  const elements = rows.slice(0, limit).map((row, index) => {
    row.el.setAttribute('data-sprint-id', String(index));
    return { index, ...row.desc };
  });

  const dialog = dialogNode
    ? clean(dialogNode.getAttribute('aria-label') || dialogNode.querySelector('h1,h2,h3,[role="heading"]')?.innerText || dialogNode.innerText).slice(0, 120) || 'Untitled dialog'
    : null;
  return { elements, dialog, moreControls: Math.max(0, rows.length - limit) };
}

export function clampScroll(input) {
  const direction = ['up', 'down', 'top', 'bottom'].includes(input?.direction) ? input.direction : null;
  if (!direction) throw new Error('Choose scroll direction: up, down, top, or bottom.');
  const amount = Number.isFinite(input.amount) ? Math.min(3000, Math.max(100, Math.round(input.amount))) : 600;
  return { direction, amount };
}

export function clampWait(ms) {
  if (ms === undefined || ms === null) return 1000;
  if (!Number.isFinite(ms)) throw new Error('Wait time must be a number of milliseconds.');
  return Math.min(3000, Math.max(500, Math.round(ms)));
}

/** Enter in a form or sensitive field can submit data, so it needs a human. Other safe keys pass. */
export function checkKeyPress(key, active) {
  if (!ALLOWED_KEYS.includes(key)) {
    return { allowed: false, human: false, reason: `That key is not available. Use one of: ${ALLOWED_KEYS.join(', ')}.` };
  }
  if (key === 'Enter' && active && (active.inForm || active.tag === 'button' || active.role === 'button' || active.tag === 'a')) {
    return { allowed: false, human: true, reason: 'Pressing Enter here could submit or confirm something. Complete this step yourself in the live browser.' };
  }
  if (active && requiresHumanControl(active) && key === 'Enter') {
    return { allowed: false, human: true, reason: 'This field may contain sensitive information. Complete it yourself in the live browser.' };
  }
  return { allowed: true };
}

/** Pick the best visible control whose label matches the requested text (elements are already ranked). */
export function matchControlText(elements, query) {
  const wanted = String(query ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (!wanted) return null;
  const labeled = elements.filter((el) => el.label);
  return labeled.find((el) => el.label.toLowerCase() === wanted)
    ?? labeled.find((el) => el.label.toLowerCase().startsWith(wanted))
    ?? labeled.find((el) => el.label.toLowerCase().includes(wanted))
    ?? null;
}

/**
 * Inspect the page and return both the public state (for the model and the client, no identity fields)
 * and `targets`, the same elements with pathHash, for the approval gate. Both come from one pass.
 */
export async function inspectPageDetailed(page) {
  const { elements, dialog, moreControls } = await page.evaluate(collectControlsInPage, MAX_ELEMENTS);
  const text = await page.locator('body').innerText({ timeout: 5000 }).catch(() => '');
  const targets = elements.map(({ path, ...rest }) => ({ ...rest, pathHash: pathHashOf(path) }));
  return {
    state: {
      url: page.url(),
      title: await page.title().catch(() => ''),
      text: text.slice(0, MAX_PAGE_CHARS),
      elements: targets.map(({ pathHash, ...rest }) => rest),
      activeDialog: dialog,
      moreControls,
    },
    targets,
  };
}

/** Visible text of the active dialog, for the consequence checks. Empty when no dialog is open. */
export async function activeDialogText(page) {
  const text = await page.evaluate(() => {
    for (const node of document.querySelectorAll('[role="dialog"],[role="alertdialog"],dialog[open],[aria-modal="true"]')) {
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      if (style.display === 'none' || style.visibility === 'hidden' || rect.width < 2 || rect.height < 2) continue;
      return node.innerText || '';
    }
    return '';
  });
  return String(text ?? '').slice(0, MAX_PAGE_CHARS);
}

export async function inspectPage(page) {
  return (await inspectPageDetailed(page)).state;
}

async function describeCover(locator) {
  return locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!top) return 'another element';
    const label = String(top.getAttribute('aria-label') || top.innerText || top.getAttribute('title') || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    return label ? `"${label}"` : `a ${top.tagName.toLowerCase()} element`;
  }).catch(() => 'another element');
}

/**
 * Click a control by its inspect index.
 * Playwright already waits until the element is visible, stable, enabled, and not covered before it clicks.
 * We rely on those checks instead of our own reachability guess, and we report Playwright's real reason.
 */

const PRESS_ATTR = 'data-sc-press';
const PRESS_GUARD_KEY = '__scPressGuard';
export const CONTROL_CHANGED = 'The control changed. Inspect the page again.';
const PRESS_CHANGED = CONTROL_CHANGED;
// Full identity: matched against the inspection snapshot before any action.
const IDENTITY_KEYS = ['tag', 'type', 'label', 'role', 'disabled', 'href', 'formId', 'pathHash'];
// Stable identity: compared inside the page at install and at each guarded event. The label leaves out
// text the user typed, so typing is not a change. The DOM path is compared too.
const STABLE_KEYS = ['tag', 'type', 'label', 'role', 'disabled', 'href', 'formId'];
export const CLICK_EVENTS = ['pointerdown', 'mousedown', 'mouseup', 'click'];
export const TYPE_EVENTS = ['beforeinput', 'keydown'];

/**
 * Page-side identity of one control (self-contained; injected into the page). ignoreValue leaves the
 * text the user typed out of the label, so the stable identity does not change as the user types.
 * The inspection list's own rules are used for the full identity (ignoreValue false).
 */
function controlIdentity(el, ignoreValue) {
  if (!(el instanceof Element)) return null;
  const clean = (value) => String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, 180);
  const visibleText = (node) => clean(node.innerText || node.textContent || '');
  const isEditable = (node) => node.tagName === 'INPUT' || node.tagName === 'TEXTAREA' || node.isContentEditable || node.getAttribute('contenteditable') === 'true';
  const labelOf = (node) => {
    if (node.tagName === 'IFRAME') return clean(node.getAttribute('title') || node.getAttribute('name') || '');
    const typed = ignoreValue && isEditable(node);
    const valueLabel = (node.tagName === 'INPUT' || node.tagName === 'BUTTON') && !typed ? node.value : '';
    const direct = clean(node.getAttribute('aria-label') || node.getAttribute('placeholder') || node.getAttribute('title') || node.getAttribute('alt') || valueLabel);
    if (direct) return direct;
    if (typed) return clean(node.getAttribute('name') || '');
    return visibleText(node) || clean(node.getAttribute('name') || '');
  };
  const roleOf = (node) => {
    const explicit = node.getAttribute('role');
    if (explicit) return explicit;
    const tag = node.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button') return 'button';
    if (/^h[1-6]$/.test(tag)) return 'heading';
    if (tag === 'select') return 'combobox';
    if (tag === 'input' || tag === 'textarea' || node.isContentEditable) return 'textbox';
    if (tag === 'iframe') return 'frame';
    return 'control';
  };
  const domPath = (node) => {
    // Structural path from the document (or shadow root) down to node. Shadow hosts appear as #shadow hops.
    const parts = [];
    let current = node;
    for (let guard = 0; current && current.nodeType === 1 && guard < 400; guard++) {
      let index = 1;
      for (let sib = current.previousElementSibling; sib; sib = sib.previousElementSibling) if (sib.localName === current.localName) index++;
      parts.push(current.localName + '[' + index + ']');
      if (current.parentElement) current = current.parentElement;
      else if (current.getRootNode().host) { parts.push('#shadow'); current = current.getRootNode().host; }
      else current = null;
    }
    return parts.reverse().join('/');
  };
  const tag = el.tagName.toLowerCase();
  return {
    tag,
    type: (el.getAttribute('type') || '').toLowerCase(),
    label: labelOf(el),
    role: roleOf(el),
    disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
    href: tag === 'a' ? el.href : '',
    formId: Boolean(el.closest('form')),
    path: domPath(el),
  };
}

/** Node-side identity: the page's description with its path replaced by a hash, as the approval fingerprint uses. */
function identityOf(raw) {
  if (!raw) return null;
  const { path, ...rest } = raw;
  return { ...rest, pathHash: pathHashOf(path) };
}

function sameIdentity(a, b) {
  return Boolean(a && b) && IDENTITY_KEYS.every((key) => String(a[key] ?? '') === String(b[key] ?? ''));
}

/** A page function call as an expression, with helper functions passed in as values. No eval. */
function pageCall(fn, args, extras = []) {
  return `(${fn.toString()})(${JSON.stringify(args)}${extras.map((extra) => `, (${extra.toString()})`).join('')})`;
}

/** Finds the element carrying a press tag, including inside open shadow roots. Self-contained. */
function findTagged(attr, id) {
  const roots = [document];
  for (let i = 0; i < roots.length && roots.length < 64; i++) {
    for (const host of roots[i].querySelectorAll('*')) if (host.shadowRoot && roots.length < 64) roots.push(host.shadowRoot);
  }
  for (const root of roots) {
    const hit = root.querySelector('[' + attr + '="' + id + '"]');
    if (hit) return hit;
  }
  return null;
}

/**
 * Installed just before an action, in the same synchronous step as the first identity check. Refuses
 * (and returns false) if the tagged control is not the classified one. Afterwards, every listed event
 * is checked when it is delivered: an event that does not land on the classified control, or that
 * arrives after its identity changed, is cancelled and the action is refused. Runs inside the page.
 */
function installPressGuard(args, identity, find) {
  const previous = window[args.key];
  if (previous && previous.remove) previous.remove();
  const guard = { refused: false, remove: null };
  const matches = (node) => {
    if (!node || !node.isConnected || node.getAttribute(args.attr) !== args.id) return false;
    if (args.requireFocus && !node.matches(':focus')) return false;
    const now = identity(node, args.ignoreValue);
    if (now.path !== args.expected.path) return false;
    return args.keys.every((key) => String(now[key] ?? '') === String(args.expected[key] ?? ''));
  };
  if (!matches(find(args.attr, args.id))) return false;
  const onEvent = (event) => {
    // composedPath crosses open shadow roots, so a classified control inside one is still found.
    const classified = event.composedPath().find((node) => node instanceof Element && node.getAttribute(args.attr) === args.id) || null;
    if (!matches(classified)) {
      guard.refused = true;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  for (const type of args.events) window.addEventListener(type, onEvent, true);
  guard.remove = () => { for (const type of args.events) window.removeEventListener(type, onEvent, true); };
  window[args.key] = guard;
  return true;
}

/** Reads the identities of a tagged element: the full one (for the inspection snapshot) and the stable one. */
async function pressedFrom(locator, pressId) {
  const raw = await locator.evaluate(controlIdentity, false);
  const stable = await locator.evaluate(controlIdentity, true);
  return { ...identityOf(raw), pressId, stable };
}

/** Tags one element for a press. Removes older tags first. */
async function tagForPress(page, locator) {
  const pressId = await locator.evaluate((el, attr) => {
    document.querySelectorAll(`[${attr}]`).forEach((node) => node.removeAttribute(attr));
    const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
    el.setAttribute(attr, id);
    return id;
  }, PRESS_ATTR);
  // Re-found by its tag, so the identity reads use the same element the press will use.
  return pressedFrom(page.locator(`[${PRESS_ATTR}="${pressId}"]`).first(), pressId);
}

/** Removes a press tag and any guard. Safe to call with no press, and when the element is already gone. */
export async function releasePress(page, pressed) {
  const id = typeof pressed?.pressId === 'string' ? pressed.pressId : '';
  if (!id) return;
  await page.evaluate(([attr, value, key]) => {
    const roots = [document];
    for (let i = 0; i < roots.length; i++) for (const host of roots[i].querySelectorAll('*')) if (host.shadowRoot) roots.push(host.shadowRoot);
    for (const root of roots) for (const node of root.querySelectorAll(`[${attr}]`)) if (node.getAttribute(attr) === value) node.removeAttribute(attr);
    const guard = window[key];
    if (guard) { guard.remove(); delete window[key]; }
  }, [PRESS_ATTR, id, PRESS_GUARD_KEY]).catch(() => {});
}

async function guardRefused(page) {
  return page.evaluate((key) => Boolean(window[key]?.refused), PRESS_GUARD_KEY).catch(() => false);
}

/**
 * Describe the first visible element whose text matches, for controls our inspect list did not rank
 * (for example a heading or card name on a visual builder). Returns null when nothing visible matches.
 */
export async function describeTextMatch(page, query) {
  const locator = page.getByText(query, { exact: false }).filter({ visible: true }).first();
  if ((await locator.count()) === 0) return null;
  return tagForPress(page, locator);
}

/**
 * Tags the element the inspection list numbered `index`, and confirms it is still the control that was
 * inspected. Use the result as the press target; never press by index. A refused tag is removed again.
 */
export async function tagInspectedControl(page, index, inspected) {
  const locator = page.locator(`[data-sprint-id="${index}"]`).first();
  if ((await locator.count()) === 0) throw new Error(PRESS_CHANGED);
  const tagged = await tagForPress(page, locator);
  if (!sameIdentity(tagged, inspected)) {
    await releasePress(page, tagged);
    throw new Error(PRESS_CHANGED);
  }
  return tagged;
}

/** Tags the element that has focus now (descending into open shadow roots). Null when nothing has focus. */
export async function tagFocusedControl(page) {
  const pressId = await page.evaluate((attr) => {
    let el = document.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    if (!el || el === document.body || el === document.documentElement) return null;
    document.querySelectorAll(`[${attr}]`).forEach((node) => node.removeAttribute(attr));
    const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
    el.setAttribute(attr, id);
    return id;
  }, PRESS_ATTR);
  if (!pressId) return null;
  return pressedFrom(page.locator(`[${PRESS_ATTR}="${pressId}"]`).first(), pressId);
}

/**
 * Runs one interaction on a tagged control. Checks identity at install (inside the same step), then lets
 * the browser action run while the guard refuses any event that reaches another element or follows an
 * identity change. Never searches again by text or index. Refusal throws CONTROL_CHANGED.
 */
export async function guardedPress(page, pressed, { events, requireFocus = false, kind = 'action' }, act) {
  const id = typeof pressed?.pressId === 'string' ? pressed.pressId : '';
  if (!id || !pressed.stable) throw new Error(PRESS_CHANGED);
  const locator = page.locator(`[${PRESS_ATTR}="${id}"]`);
  try {
    if ((await locator.count()) !== 1) throw new Error(PRESS_CHANGED);
    await locator.scrollIntoViewIfNeeded({ timeout: 4000 }).catch(() => {});
    const installed = await page.evaluate(pageCall(installPressGuard, {
      key: PRESS_GUARD_KEY, attr: PRESS_ATTR, id, events, requireFocus, ignoreValue: true, keys: STABLE_KEYS, expected: pressed.stable,
    }, [controlIdentity, findTagged])).catch(() => false);
    if (installed !== true) throw new Error(PRESS_CHANGED);
    await act(locator);
    if (await guardRefused(page)) throw new Error(PRESS_CHANGED);
  } catch (error) {
    const message = String(error?.message ?? error);
    if (message === PRESS_CHANGED) throw error;
    if (await guardRefused(page)) throw new Error(PRESS_CHANGED);
    if (kind === 'click' && /intercepts pointer events/i.test(message)) {
      const cover = await describeCover(locator);
      throw new Error(`Click blocked — covered by ${cover}. Close that popup or dialog first, then inspect the page again.`);
    }
    throw error;
  } finally {
    await releasePress(page, { pressId: id });
  }
}

/** Press the element that was classified, by click. Refused if its identity changed; never searches again. */
export async function pressClassified(page, target) {
  return guardedPress(page, target, { events: CLICK_EVENTS, kind: 'click' }, (locator) => locator.click({ timeout: 8000 }));
}

/** Option lookup inside the page, as the native select would match it: label first, then value. Self-contained. */
function resolveOption(args, find) {
  const el = find(args.attr, args.id);
  if (!(el instanceof HTMLSelectElement) || !el.isConnected) return null;
  const want = String(args.option ?? '').trim();
  const options = Array.from(el.options);
  let index = options.findIndex((o) => o.label === want);
  if (index < 0) index = options.findIndex((o) => o.value === want);
  if (index < 0) return null;
  const hit = options[index];
  if (hit.disabled || el.disabled) return null;
  // The signature covers every option's value, label and disabled state, so any change to the list shows up.
  const signature = JSON.stringify(options.map((o) => [o.value, o.label, o.disabled]));
  return { index, value: hit.value, signature };
}

/** Resolves the requested option on the tagged select. Null when the option is missing or disabled. */
export async function resolveTaggedOption(page, pressed, option) {
  if (!pressed?.pressId) return null;
  return page.evaluate(pageCall(resolveOption, { attr: PRESS_ATTR, id: pressed.pressId, option }, [findTagged])).catch(() => null);
}

/**
 * Selects the approved option on the tagged select, in one synchronous page step: the identity, the
 * option list and the approved option (index and value) are all checked immediately before the change.
 * Nothing can run between the check and the change. Dispatches input and change like a user selection.
 */
function commitSelect(args, identity, find, resolve) {
  const el = find(args.attr, args.id);
  if (!(el instanceof HTMLSelectElement) || !el.isConnected) return { ok: false, why: 'gone' };
  if (el.disabled || el.getClientRects().length === 0) return { ok: false, why: 'unavailable' };
  const now = identity(el, true);
  if (now.path !== args.expected.path || !args.keys.every((key) => String(now[key] ?? '') === String(args.expected[key] ?? ''))) {
    return { ok: false, why: 'identity' };
  }
  const resolved = resolve({ attr: args.attr, id: args.id, option: args.option }, find);
  if (!resolved || resolved.index !== args.index || resolved.value !== args.value || resolved.signature !== args.signature) {
    return { ok: false, why: 'option' };
  }
  for (let i = 0; i < el.options.length; i++) el.options[i].selected = i === args.index;
  el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true };
}

/** Commits the approved option on the tagged select. Refuses (throws CONTROL_CHANGED) on any mismatch. */
export async function selectTagged(page, pressed, approved) {
  const id = typeof pressed?.pressId === 'string' ? pressed.pressId : '';
  if (!id || !pressed.stable) throw new Error(PRESS_CHANGED);
  const locator = page.locator(`[${PRESS_ATTR}="${id}"]`);
  try {
    if ((await locator.count()) !== 1) throw new Error(PRESS_CHANGED);
    await locator.scrollIntoViewIfNeeded({ timeout: 4000 }).catch(() => {});
    const result = await page.evaluate(pageCall(commitSelect, {
      attr: PRESS_ATTR, id, option: approved.option, index: approved.index, value: approved.value,
      signature: approved.signature, keys: STABLE_KEYS, expected: pressed.stable,
    }, [controlIdentity, findTagged, resolveOption])).catch(() => null);
    if (result?.ok !== true) throw new Error(PRESS_CHANGED);
  } finally {
    await releasePress(page, { pressId: id });
  }
}

export async function activeControl(page) {
  const found = await page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return null;
    const tag = el.tagName.toLowerCase();
    function domPath(el) {
    // Structural path from the document (or shadow root) down to el. Shadow hosts appear as #shadow hops.
    const parts = [];
    let node = el;
    for (let guard = 0; node && node.nodeType === 1 && guard < 400; guard++) {
      let index = 1;
      for (let sib = node.previousElementSibling; sib; sib = sib.previousElementSibling) if (sib.localName === node.localName) index++;
      parts.push(node.localName + '[' + index + ']');
      if (node.parentElement) node = node.parentElement;
      else if (node.getRootNode().host) { parts.push('#shadow'); node = node.getRootNode().host; }
      else node = null;
    }
    return parts.reverse().join('/');
  }
    return {
      path: domPath(el),
      tag,
      type: (el.getAttribute('type') || '').toLowerCase(),
      label: String(el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name') || '').slice(0, 180),
      role: el.getAttribute('role') || '',
      inForm: Boolean(el.closest && el.closest('form')),
      editable: Boolean(el.isContentEditable || tag === 'input' || tag === 'textarea'),
    };
  });
  return withPathHash(found);
}

export async function scrollPage(page, direction, amount = 600) {
  if (direction === 'top' || direction === 'bottom') {
    await page.evaluate((to) => window.scrollTo({ top: to === 'top' ? 0 : document.documentElement.scrollHeight, behavior: 'instant' }), direction);
    return;
  }
  await page.mouse.move(640, 450);
  await page.mouse.wheel(0, direction === 'up' ? -amount : amount);
}

export async function goBackSafely(page) {
  const response = await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => null);
  if (!response && page.url() === 'about:blank') throw new Error('There is no earlier page to go back to.');
  try {
    browserUrl(page.url());
  } catch {
    await page.goto('about:blank').catch(() => {});
    throw new Error('Going back led to an address that is not allowed in the hosted browser. The page was cleared.');
  }
}

export const VIEWPORT_FALLBACK = { width: 1280, height: 800 };
export const CLICK_BUTTONS = ['left', 'right', 'double'];

/** Coordinates are whole pixels from the latest screenshot and must sit inside the page. */
export function clampPoint(x, y, viewport = VIEWPORT_FALLBACK) {
  const width = viewport?.width || VIEWPORT_FALLBACK.width;
  const height = viewport?.height || VIEWPORT_FALLBACK.height;
  if (!Number.isInteger(x) || !Number.isInteger(y)) throw new Error('Give x and y as whole pixels from the latest screenshot.');
  if (x < 0 || y < 0 || x >= width || y >= height) {
    throw new Error(`Those coordinates are outside the page. Use x from 0 to ${width - 1} and y from 0 to ${height - 1}.`);
  }
  return { x, y };
}

export function clickButtonFor(button) {
  if (button === undefined || button === null || button === '') return 'left';
  if (!CLICK_BUTTONS.includes(button)) throw new Error('Choose left, right, or double for the click.');
  return button;
}

/** Decide whether a click on this control can run. Submit, sensitive, and consequential controls go to the person. */
export function pointClickDecision(target) {
  if (!target) return { allowed: true };
  if (target.disabled) return { allowed: false, human: false, reason: 'That control is disabled right now. Inspect the page again.' };
  if (requiresHumanControl(target)) {
    return { allowed: false, human: true, reason: 'That spot is a control that may submit information or make a consequential change. Complete it yourself in the live browser, then ask Thiã to continue.' };
  }
  return { allowed: true };
}

/** What is under a point: the control it belongs to (or the element itself). Runs in the page. */
export async function elementAtPoint(page, x, y) {
  const found = await page.evaluate(({ x, y }) => {
    const clean = (value) => String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, 180);
    const hit = document.elementFromPoint(x, y);
    if (!hit) return null;
    const control = hit.closest('a,button,input,select,textarea,label,[role=button],[role=link],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[contenteditable="true"],[contenteditable=""]') || hit;
    // A point is a secret field when the hit element, the control, or a label that owns it is or wraps a password or file input.
    const SECRET_INPUT = 'input[type="password" i],input[type="file" i]';
    const isSecret = (node) => Boolean(node && node.matches && node.matches(SECRET_INPUT));
    const owningLabel = (node) => (node && node.closest ? node.closest('label') : null);
    const secretField = isSecret(hit) || isSecret(control) || Boolean(control.querySelector && control.querySelector(SECRET_INPUT))
      || isSecret(owningLabel(hit)?.control) || isSecret(owningLabel(control)?.control)
      || Boolean(owningLabel(hit)?.querySelector(SECRET_INPUT));
    const anchor = hit.closest('a');
    function domPath(el) {
    // Structural path from the document (or shadow root) down to el. Shadow hosts appear as #shadow hops.
    const parts = [];
    let node = el;
    for (let guard = 0; node && node.nodeType === 1 && guard < 400; guard++) {
      let index = 1;
      for (let sib = node.previousElementSibling; sib; sib = sib.previousElementSibling) if (sib.localName === node.localName) index++;
      parts.push(node.localName + '[' + index + ']');
      if (node.parentElement) node = node.parentElement;
      else if (node.getRootNode().host) { parts.push('#shadow'); node = node.getRootNode().host; }
      else node = null;
    }
    return parts.reverse().join('/');
  }
    return {
      path: domPath(control),
      secretField,
      tag: control.tagName.toLowerCase(),
      type: (control.getAttribute('type') || '').toLowerCase(),
      role: control.getAttribute('role') || '',
      label: clean(control.getAttribute('aria-label') || control.getAttribute('title') || control.innerText || control.textContent || control.value || ''),
      formId: Boolean(control.closest('form')),
      disabled: Boolean(control.disabled || control.getAttribute('aria-disabled') === 'true'),
      href: anchor?.href || '',
    };
  }, { x, y });
  return withPathHash(found);
}

/** A visible cursor drawn inside the page, so you can see where Thiã clicks. It ignores all pointer input. */
export async function drawCursor(page, x, y, button) {
  await page.evaluate(({ x, y, button }) => {
    let cursor = document.getElementById('__thia_cursor');
    if (!cursor) {
      cursor = document.createElement('div');
      cursor.id = '__thia_cursor';
      cursor.setAttribute('aria-hidden', 'true');
      cursor.style.cssText = 'position:fixed;left:0;top:0;width:22px;height:22px;pointer-events:none;z-index:2147483647;transition:left .25s ease,top .25s ease;';
      cursor.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" style="display:block"><path d="M3 2l15 8-6.5 1.8L8.4 19z" fill="#faf9f5" stroke="#141413" stroke-width="1.4" stroke-linejoin="round"/></svg>'
        + '<span style="position:absolute;left:18px;top:18px;white-space:nowrap;font:600 11px system-ui,sans-serif;padding:2px 6px;border-radius:6px;background:#c96442;color:#faf9f5"></span>';
      document.documentElement.appendChild(cursor);
    }
    cursor.style.left = `${x}px`;
    cursor.style.top = `${y}px`;
    cursor.querySelector('span').textContent = button === 'right' ? 'Right click' : button === 'double' ? 'Double click' : 'Click';
  }, { x, y, button });
}

export async function removeCursor(page) {
  await page.evaluate(() => document.getElementById('__thia_cursor')?.remove()).catch(() => {});
}

export { collectControlsInPage };

/**
 * Remember what a click focused, and which control it was. Visual editors open a text box on click,
 * and that box is the one Thiã may type into next.
 */
export async function rememberClickFocus(page, index = null, label = '') {
  await page.evaluate(({ index, label }) => {
    window.__sprintClickFocus = document.activeElement;
    window.__sprintClickIndex = index;
    window.__sprintClickLabel = label;
  }, { index: Number.isInteger(index) ? index : null, label: String(label ?? '').slice(0, 200) }).catch(() => {});
}

/** The last click's control, or null if nothing was clicked on this page. */
export async function lastClickInfo(page) {
  return page.evaluate(() => (window.__sprintClickFocus
    ? { index: window.__sprintClickIndex ?? null, label: window.__sprintClickLabel ?? '' }
    : null)).catch(() => null);
}

/**
 * Typing by index is allowed into the focused box only when that index is the control that was clicked:
 * the same index, the same label, or an index that is no longer on the page (overlay editors).
 */
export function indexIsLastClick(clicked, index, target) {
  if (!clicked) return false;
  if (!target) return true;
  if (clicked.index !== null && clicked.index === index) return true;
  return Boolean(clicked.label) && target.label === clicked.label;
}

/** True when the element that has focus now is the one the last click focused, or sits inside it. */
export async function focusMatchesLastClick(page) {
  return page.evaluate(() => {
    const focus = document.activeElement;
    const clicked = window.__sprintClickFocus;
    if (!focus || focus === document.body || !clicked || clicked === document.body) return false;
    return focus === clicked || clicked.contains(focus);
  }).catch(() => false);
}

/** Typed text for a focused box must stay on one line, so typing can never press Enter. */
export function hasLineBreak(text) {
  return /[\r\n]/.test(String(text ?? ''));
}


// ---- Observation: what an action changed, and whether the page has settled. ----

/** A cheap, comparable picture of the page: enough to tell whether an action changed anything. */
export async function quickSnapshot(page) {
  const snap = await page.evaluate(() => {
    const isShown = (node) => {
      const style = getComputedStyle(node);
      const rect = node.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width >= 2 && rect.height >= 2;
    };
    const dialogNode = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"],dialog[open],[aria-modal="true"]')].find(isShown);
    const body = document.body ? document.body.innerText || '' : '';
    return {
      title: document.title || '',
      dialog: dialogNode ? (dialogNode.getAttribute('aria-label') || (dialogNode.innerText || '').replace(/\s+/g, ' ').slice(0, 80) || 'Untitled dialog') : null,
      length: body.length,
      head: body.slice(0, 400),
      busy: document.querySelectorAll('[aria-busy="true"]').length,
      ready: document.readyState === 'complete',
    };
  });
  return { url: page.url(), ...snap };
}

/**
 * Wait until the page stops changing: document loaded, no aria-busy regions, and the same picture for
 * quietMs. Bounded by maxMs. Returns false when the page is still changing, so the caller says so.
 */
export async function settlePage(page, { maxMs = 3000, quietMs = 300 } = {}) {
  const started = Date.now();
  let last = null;
  let quietSince = Date.now();
  while (Date.now() - started < maxMs) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    const snap = await quickSnapshot(page).catch(() => null);
    if (!snap) return false;
    const key = JSON.stringify(snap);
    if (key !== last) {
      last = key;
      quietSince = Date.now();
    } else if (snap.ready && snap.busy === 0 && pendingRequests(page) === 0 && Date.now() - quietSince >= quietMs) {
      return true;
    }
  }
  return false;
}

/** What changed between two snapshots. Pure, so the rules can be tested without a browser. */
export function describeChange(before, after, settled = true) {
  const urlChanged = before.url !== after.url;
  const dialogOpened = after.dialog && after.dialog !== before.dialog ? after.dialog : null;
  const dialogClosed = Boolean(before.dialog && !after.dialog);
  const textChanged = before.length !== after.length || before.head !== after.head;
  const titleChanged = before.title !== after.title;
  return {
    changed: urlChanged || Boolean(dialogOpened) || dialogClosed || textChanged || titleChanged,
    urlChanged,
    from: urlChanged ? before.url : undefined,
    to: urlChanged ? after.url : undefined,
    dialogOpened,
    dialogClosed,
    textChanged,
    titleChanged,
    settled,
  };
}

// In-flight data requests (fetch, XHR, document loads). A page is not settled while one is running.
const inflightByPage = new WeakMap();
const DATA_REQUESTS = new Set(['fetch', 'xhr', 'document']);
export function trackRequests(page) {
  if (inflightByPage.has(page)) return;
  const counter = { n: 0 };
  inflightByPage.set(page, counter);
  page.on('request', (request) => { if (DATA_REQUESTS.has(request.resourceType())) counter.n += 1; });
  const done = (request) => { if (DATA_REQUESTS.has(request.resourceType())) counter.n = Math.max(0, counter.n - 1); };
  page.on('requestfinished', done);
  page.on('requestfailed', done);
}
export function pendingRequests(page) {
  return inflightByPage.get(page)?.n ?? 0;
}
