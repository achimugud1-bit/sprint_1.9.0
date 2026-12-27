// Playwright (CDP) adapter for the hosted browser. The provider websocket is server-side only.
// Local close uses browser.close(), as the current service does; the provider stop is separate.
// Behaviour follows the legacy controls module: same element limits, text limits, screenshot format,
// viewport fallback, cursor overlay, and click-focus memory for visual editors.
import { ApiError } from '../http/errors.mjs';

export const MAX_ELEMENTS = 80;
export const MAX_PAGE_CHARS = 12_000;
export const VIEWPORT_FALLBACK = { width: 1280, height: 800 };
const CONNECT_TIMEOUT_MS = 20_000;

/** Collects visible controls and tags them with data-sc-index so later actions find the same element. */
const COLLECT = `(() => {
  const clean = (v) => String(v ?? '').trim().replace(/\\s+/g, ' ').slice(0, 180);
  const SELECTOR = 'a,button,input,textarea,select,h1,h2,h3,h4,h5,h6,iframe,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=textbox],[role=combobox],[role=checkbox],[role=radio],[role=switch],[onclick],[tabindex]:not([tabindex="-1"]),[contenteditable="true"],[contenteditable=""],[aria-haspopup]';
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const nodes = [...document.querySelectorAll(SELECTOR)];
  const out = [];
  for (const el of nodes) {
    if (out.length >= ${MAX_ELEMENTS}) break;
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) continue;
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') continue;
    const label = clean(el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || ((el.tagName === 'INPUT' || el.tagName === 'BUTTON') ? el.value : '') || el.innerText || el.textContent || el.getAttribute('name') || '');
    const hasMedia = Boolean(el.querySelector && el.querySelector('img,svg,video,canvas'));
    const isField = ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable;
    if (!label && !hasMedia && !isField) continue;
    const index = out.length;
    el.setAttribute('data-sc-index', String(index));
    const tag = el.tagName.toLowerCase();
    out.push({
      index,
      tag,
      type: (el.getAttribute('type') || '').toLowerCase(),
      label,
      role: el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'button' ? 'button' : tag === 'select' ? 'combobox' : (tag === 'input' || tag === 'textarea') ? 'textbox' : 'control'),
      disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
      href: tag === 'a' ? (el.href || '') : '',
      formId: Boolean(el.closest('form')),
      inView: rect.bottom > 0 && rect.right > 0 && rect.top < vh && rect.left < vw,
      editable: Boolean(el.isContentEditable || el.getAttribute('contenteditable') === 'true' || tag === 'input' || tag === 'textarea'),
      ...(tag === 'select' ? { options: Array.from(el.options).slice(0, 30).map((o) => clean(o.label || o.text)) } : {}),
    });
  }
  let dialog = null;
  for (const node of document.querySelectorAll('[role="dialog"],[role="alertdialog"],dialog[open],[aria-modal="true"]')) {
    const style = getComputedStyle(node);
    const rect = node.getBoundingClientRect();
    if (style.display === 'none' || style.visibility === 'hidden' || rect.width < 2 || rect.height < 2) continue;
    dialog = clean(node.getAttribute('aria-label') || node.querySelector('h1,h2,h3,[role="heading"]')?.innerText || node.innerText).slice(0, 120) || 'Untitled dialog';
    break;
  }
  return { title: document.title, text: (document.body?.innerText || '').slice(0, ${MAX_PAGE_CHARS}), elements: out, dialog, more: Math.max(0, nodes.length - out.length) };
})()`;

/** Remembers which element a click focused, for visual editors (legacy rememberClickFocus). */
const REMEMBER_CLICK = ({ index, label }) => {
  window.__sprintClickFocus = document.activeElement;
  window.__sprintClickIndex = index;
  window.__sprintClickLabel = label;
};

const CURSOR = ({ x, y, button }) => {
  let cursor = document.getElementById('__sc_cursor');
  if (!cursor) {
    cursor = document.createElement('div');
    cursor.id = '__sc_cursor';
    cursor.setAttribute('aria-hidden', 'true');
    cursor.style.cssText = 'position:fixed;left:0;top:0;width:22px;height:22px;pointer-events:none;z-index:2147483647;transition:left .25s ease,top .25s ease;';
    cursor.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" style="display:block"><path d="M3 2l15 8-6.5 1.8L8.4 19z" fill="#faf9f5" stroke="#141413" stroke-width="1.4" stroke-linejoin="round"/></svg><span style="position:absolute;left:18px;top:18px;white-space:nowrap;font:600 11px system-ui,sans-serif;padding:2px 6px;border-radius:6px;background:#c96442;color:#faf9f5"></span>';
    document.documentElement.appendChild(cursor);
  }
  cursor.style.left = `${x}px`;
  cursor.style.top = `${y}px`;
  cursor.querySelector('span').textContent = button === 'right' ? 'Right click' : button === 'double' ? 'Double click' : 'Click';
};

export function createPlaywrightPort({ loader = () => import('playwright-core'), connectTimeoutMs = CONNECT_TIMEOUT_MS } = {}) {
  return {
    async connect({ sessionId, wsEndpoint }) {
      const { chromium } = await loader();
      let browser;
      try {
        browser = await chromium.connectOverCDP(wsEndpoint, { timeout: connectTimeoutMs });
      } catch (error) {
        throw new ApiError('UPSTREAM_UNAVAILABLE', 'Could not reach the hosted browser. Start a new session.', { cause: error });
      }
      const context = browser.contexts()[0] ?? await browser.newContext();
      const page = context.pages()[0] ?? await context.newPage();
      return { sessionId, browser, context, page, elements: [] };
    },

    async inspect(handle) {
      const snapshot = await handle.page.evaluate(COLLECT);
      handle.elements = snapshot.elements; // the index map used by actions until the next inspect
      return {
        url: handle.page.url(),
        title: snapshot.title,
        text: snapshot.text,
        elements: snapshot.elements,
        activeDialog: snapshot.dialog,
        ...(snapshot.more ? { moreControls: snapshot.more } : {}),
      };
    },

    async close(handle) {
      await handle.browser.close().catch(() => {});
    },

    url(handle) {
      return handle.page.url();
    },

    viewport(handle) {
      return handle.page.viewportSize() ?? VIEWPORT_FALLBACK;
    },

    async fileInputCount(handle) {
      return handle.page.locator('input[type="file"]').count();
    },

    /** Attaches a provider-side file to the Nth file input, through CDP (the same method as today). */
    async attachFile(handle, inputIndex, remotePath) {
      const cdp = await handle.context.newCDPSession(handle.page);
      try {
        const { root } = await cdp.send('DOM.getDocument');
        const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: 'input[type="file"]' });
        const nodeId = nodeIds[inputIndex];
        if (!nodeId) throw new ApiError('SESSION_STATE_CONFLICT', 'The file input changed before the upload could be attached.');
        await cdp.send('DOM.setFileInputFiles', { files: [remotePath], nodeId });
      } finally {
        await cdp.detach().catch(() => {});
      }
    },

    /** Describes the element at a point, or null when there is none. */
    async elementAt(handle, x, y) {
      return handle.page.evaluate(({ x, y }) => {
        const hit = document.elementFromPoint(x, y);
        if (!hit) return null;
        const control = hit.closest('a,button,input,select,textarea,label,[role=button],[role=link],[role=menuitem],[role=checkbox],[role=radio],[role=switch],[contenteditable="true"],[contenteditable=""]') || hit;
        return {
          tag: control.tagName.toLowerCase(),
          type: (control.getAttribute('type') || '').toLowerCase(),
          role: control.getAttribute('role') || '',
          label: String(control.getAttribute('aria-label') || control.getAttribute('title') || control.innerText || control.textContent || control.value || '').trim().replace(/\s+/g, ' ').slice(0, 180),
          href: control.closest('a')?.href || '', // resolved absolute URL, like the legacy service
          formId: Boolean(control.closest('form')),
          disabled: Boolean(control.disabled || control.getAttribute('aria-disabled') === 'true'),
        };
      }, { x, y });
    },

    /**
     * Finds the control for a visible text query. Prefers the last inspection's list (exact, then prefix,
     * then substring), like the legacy matcher, and falls back to visible text on the page.
     */
    async findTextTarget(handle, text) {
      const wanted = String(text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
      const labeled = (handle.elements ?? []).filter((el) => el.label);
      const fromList = labeled.find((el) => el.label.toLowerCase() === wanted)
        ?? labeled.find((el) => el.label.toLowerCase().startsWith(wanted))
        ?? labeled.find((el) => el.label.toLowerCase().includes(wanted));
      if (fromList) return { ...fromList, index: fromList.index };
      return handle.page.evaluate((needle) => {
        const lower = needle.toLowerCase();
        const visible = (el) => { const r = el.getBoundingClientRect(); return r.width >= 2 && r.height >= 2; };
        const candidates = [...document.querySelectorAll('a,button,input,select,textarea,label,h1,h2,h3,h4,h5,h6,[role=button],[role=link],div,span,p,li')];
        const matches = candidates.filter((c) => visible(c) && (c.innerText || c.textContent || '').trim().toLowerCase().includes(lower));
        // Take the most specific match (one with no matching descendant), not the outermost container that
        // happens to contain the text. Otherwise the gate would classify a whole page section.
        const el = matches.find((c) => !matches.some((o) => o !== c && c.contains(o)));
        if (!el) return null;
        const anchor = el.closest('a');
        return {
          tag: el.tagName.toLowerCase(),
          type: (el.getAttribute('type') || '').toLowerCase(),
          label: String(el.innerText || el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 180),
          href: anchor?.href || '',
          formId: Boolean(el.closest('form')),
          disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
        };
      }, wanted);
    },

    /** The focused element, or null when nothing relevant is focused. */
    async focusedTarget(handle) {
      return handle.page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        const tag = el.tagName.toLowerCase();
        return {
          tag,
          type: (el.getAttribute('type') || '').toLowerCase(),
          role: el.getAttribute('role') || '',
          label: String(el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name') || el.textContent || el.value || '').trim().slice(0, 180),
          formId: Boolean(el.closest('form')),
          disabled: Boolean(el.disabled),
          editable: Boolean(el.isContentEditable || tag === 'input' || tag === 'textarea'),
        };
      });
    },

    /** The focused element, described for the typing rule (legacy activeControl). */
    async activeControl(handle) {
      return handle.page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        const tag = el.tagName.toLowerCase();
        return {
          tag,
          type: (el.getAttribute('type') || '').toLowerCase(),
          label: String(el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('name') || '').slice(0, 180),
          role: el.getAttribute('role') || '',
          inForm: Boolean(el.closest && el.closest('form')),
          editable: Boolean(el.isContentEditable || tag === 'input' || tag === 'textarea'),
        };
      });
    },

    /** The last click's control, or null when nothing was clicked on this page. */
    async lastClick(handle) {
      return handle.page.evaluate(() => (window.__sprintClickFocus
        ? { index: window.__sprintClickIndex ?? null, label: window.__sprintClickLabel ?? '' }
        : null)).catch(() => null);
    },

    /** True when the focused element is the one the last click focused, or sits inside it. */
    async focusMatchesLastClick(handle) {
      return handle.page.evaluate(() => {
        const focus = document.activeElement;
        const clicked = window.__sprintClickFocus;
        if (!focus || focus === document.body || !clicked || clicked === document.body) return false;
        return focus === clicked || clicked.contains(focus);
      }).catch(() => false);
    },

    /** Performs one page operation. Only the validated operations from actions.mjs reach here. */
    async perform(handle, op, args = {}) {
      const page = handle.page;
      const locate = (index) => page.locator(`[data-sc-index="${index}"]`).first();
      const remember = async (index, label) => page.evaluate(REMEMBER_CLICK, { index, label }).catch(() => {});
      switch (op) {
        case 'navigate': await page.goto(args.url, { waitUntil: 'domcontentloaded', timeout: 25_000 }); break;
        case 'navigate_blank': await page.goto('about:blank').catch(() => {}); break;
        case 'click': await locate(args.index).click({ timeout: 8000 }); await remember(args.index, args.label ?? ''); break;
        case 'click_text': await page.getByText(args.text, { exact: false }).filter({ visible: true }).first().click({ timeout: 8000 }); break;
        case 'click_at': {
          await page.evaluate(CURSOR, { x: args.x, y: args.y, button: args.button }).catch(() => {});
          await page.mouse.move(args.x, args.y, { steps: 8 });
          await page.mouse.click(args.x, args.y, { button: args.button === 'right' ? 'right' : 'left', clickCount: args.button === 'double' ? 2 : 1 });
          await remember(null, '');
          break;
        }
        case 'type': await locate(args.index).fill(args.text, { timeout: 8000 }); break;
        case 'type_focused': await page.keyboard.type(args.text, { delay: 15 }); break;
        case 'press_key': await page.keyboard.press(args.key); break;
        case 'select_option': {
          const locator = locate(args.index);
          const byLabel = await locator.selectOption({ label: args.option }, { timeout: 6000 }).catch(() => null);
          if (!byLabel?.length) {
            const byValue = await locator.selectOption({ value: args.option }, { timeout: 6000 }).catch(() => null);
            if (!byValue?.length) throw new Error('option not found');
          }
          break;
        }
        case 'scroll': {
          if (args.direction === 'top' || args.direction === 'bottom') {
            await page.evaluate((to) => window.scrollTo({ top: to === 'top' ? 0 : document.documentElement.scrollHeight, behavior: 'instant' }), args.direction);
          } else {
            await page.mouse.move(640, 450);
            await page.mouse.wheel(0, args.direction === 'up' ? -args.amount : args.amount);
          }
          break;
        }
        case 'go_back': {
          const response = await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => null);
          return { moved: Boolean(response) };
        }
        case 'wait': await page.waitForTimeout(args.ms); break;
        case 'screenshot': {
          const viewport = page.viewportSize() ?? VIEWPORT_FALLBACK;
          await page.evaluate(() => document.getElementById('__sc_cursor')?.remove()).catch(() => {});
          const buffer = await page.screenshot({ type: 'jpeg', quality: 70, timeout: 15_000 });
          return { mime: 'image/jpeg', base64: buffer.toString('base64'), width: viewport.width, height: viewport.height };
        }
        default: throw new ApiError('INVALID_REQUEST', 'Unsupported browser action.');
      }
      return null;
    },
  };
}
