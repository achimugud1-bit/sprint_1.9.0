// Playwright (CDP) adapter for the hosted browser. The provider websocket is server-side only.
// Local close uses browser.close(), as the current service does; the provider stop is separate.
import { ApiError } from '../http/errors.mjs';

const MAX_ELEMENTS = 60;
const MAX_TEXT_CHARS = 4000;
const CONNECT_TIMEOUT_MS = 20_000;

/** Collects visible controls and tags them with data-sc-index so later actions find the same element. */
const COLLECT = `(() => {
  const clean = (v) => String(v ?? '').trim().replace(/\\s+/g, ' ').slice(0, 180);
  const nodes = [...document.querySelectorAll('a,button,input,select,textarea,[role=button],[role=link],[role=checkbox],[role=menuitem]')];
  const out = [];
  nodes.slice(0, ${MAX_ELEMENTS}).forEach((el, index) => {
    el.setAttribute('data-sc-index', String(index));
    out.push({
      index,
      tag: el.tagName.toLowerCase(),
      type: (el.getAttribute('type') || '').toLowerCase(),
      role: el.getAttribute('role') || '',
      label: clean(el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText || el.textContent || el.value || el.placeholder || ''),
      href: el.getAttribute('href') || '',
      formId: Boolean(el.closest('form')),
      disabled: Boolean(el.disabled),
    });
  });
  return { title: document.title, text: (document.body?.innerText || '').slice(0, ${MAX_TEXT_CHARS}), elements: out, more: Math.max(0, nodes.length - ${MAX_ELEMENTS}) };
})()`;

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
        ...(snapshot.more ? { moreControls: snapshot.more } : {}),
      };
    },

    async close(handle) {
      await handle.browser.close().catch(() => {});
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
          label: String(control.getAttribute('aria-label') || control.innerText || control.textContent || control.value || '').trim().replace(/\s+/g, ' ').slice(0, 180),
          href: control.closest('a')?.getAttribute('href') || '',
          formId: Boolean(control.closest('form')),
          disabled: Boolean(control.disabled),
        };
      }, { x, y });
    },

    /** Describes the first visible control whose text matches, or null. */
    async findTextTarget(handle, text) {
      return handle.page.evaluate((needle) => {
        const lower = needle.toLowerCase();
        const candidates = [...document.querySelectorAll('a,button,input,select,textarea,label,[role=button],[role=link]')];
        const el = candidates.find((c) => (c.innerText || c.textContent || c.value || '').toLowerCase().includes(lower));
        if (!el) return null;
        return {
          tag: el.tagName.toLowerCase(),
          type: (el.getAttribute('type') || '').toLowerCase(),
          label: String(el.innerText || el.textContent || el.value || '').trim().replace(/\s+/g, ' ').slice(0, 180),
          href: el.closest('a')?.getAttribute('href') || '',
          formId: Boolean(el.closest('form')),
          disabled: Boolean(el.disabled),
        };
      }, text);
    },

    /** Describes the focused element, or null when nothing relevant is focused. */
    async focusedTarget(handle) {
      return handle.page.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        return {
          tag: el.tagName.toLowerCase(),
          type: (el.getAttribute('type') || '').toLowerCase(),
          label: String(el.getAttribute('aria-label') || el.textContent || el.value || '').trim().slice(0, 180),
          formId: Boolean(el.closest('form')),
          disabled: Boolean(el.disabled),
        };
      });
    },

    /** Performs one page operation. Only the validated operations from actions.mjs reach here. */
    async perform(handle, op, args) {
      const page = handle.page;
      const locate = (index) => page.locator(`[data-sc-index="${index}"]`).first();
      switch (op) {
        case 'navigate': await page.goto(args.url, { waitUntil: 'domcontentloaded', timeout: 20_000 }); break;
        case 'click': await locate(args.index).click({ timeout: 8000 }); break;
        case 'click_text': await page.getByText(args.text, { exact: false }).first().click({ timeout: 8000 }); break;
        case 'type': await locate(args.index).fill(args.text, { timeout: 8000 }); break;
        case 'press_key': await page.keyboard.press(args.key); break;
        case 'select_option': await locate(args.index).selectOption(args.option, { timeout: 8000 }); break;
        case 'click_at': await page.mouse.click(args.x, args.y, { button: args.button === 'right' ? 'right' : 'left', clickCount: args.button === 'double' ? 2 : 1 }); break;
        case 'scroll': await page.mouse.wheel(0, args.delta); break;
        case 'go_back': await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => null); break;
        case 'wait': await page.waitForTimeout(args.ms); break;
        case 'screenshot': {
          const buffer = await page.screenshot({ type: 'png', timeout: 15_000 });
          return { mime: 'image/png', base64: buffer.toString('base64'), width: 0, height: 0 };
        }
        default: throw new ApiError('INVALID_REQUEST', 'Unsupported browser action.');
      }
      return null;
    },
  };
}
