/** Shared browser-service DTOs and action contract consumed by the UI and client. */
export interface BrowserPageState {
  url: string;
  title: string;
  text: string;
  elements: BrowserControl[];
  activeDialog?: string | null;
  moreControls?: number;
}

export interface BrowserControl {
  index: number;
  tag: string;
  type: string;
  label: string;
  role: string;
  disabled: boolean;
  href: string;
  formId: boolean;
  inView?: boolean;
  covered?: boolean;
  editable?: boolean;
  options?: string[];
}

export interface BrowserSession {
  sessionId: string;
  liveViewUrl: string;
  page: BrowserPageState;
}

export interface BrowserDownload {
  id: string;
  filename: string;
  mimeType: string;
  size: number | null;
  tooLarge: boolean | null;
}

export interface BrowserScreenshot { mime: string; base64: string; width: number; height: number }

export interface BrowserActionResult {
  /** Server-issued, short-lived, single-use approval token for this exact action. */
  approvalToken?: string;
  page?: BrowserPageState;
  needsHuman?: boolean;
  /** A consequential control needs the user's answer (allow once, allow always, or do it myself). */
  needsApproval?: boolean;
  approvalLabel?: string;
  reason?: string;
  screenshot?: BrowserScreenshot;
}

export type BrowserAction =
  | { action: 'inspect' }
  | { action: 'screenshot' }
  | { action: 'click_at'; x: number; y: number; button?: 'left' | 'right' | 'double'; approvalToken?: string }
  | { action: 'navigate'; url: string; approvalToken?: string }
  | { action: 'click'; index: number; approvalToken?: string }
  | { action: 'click_text'; text: string; approvalToken?: string }
  | { action: 'type'; index: number; text: string; approvalToken?: string }
  | { action: 'press_key'; key: string; approvalToken?: string }
  | { action: 'select_option'; index: number; option: string; approvalToken?: string }
  | { action: 'scroll'; direction: 'up' | 'down' | 'top' | 'bottom'; amount?: number }
  | { action: 'go_back' }
  | { action: 'wait'; ms?: number };

/** Actions that change the page or send input, so they require the origin to be trusted. */
