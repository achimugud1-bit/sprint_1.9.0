// AI chat preferences persisted at `sc.ai.prefs`.
// controlEnabled: Settings kill switch for app-control tools
// readAloud: read assistant replies aloud on generation end
// researchMode: allow web search on supported models
// deepThinking: opt in to high reasoning effort on the text model
// customInstructions: user's own always-on instruction appended to the prompt

export type AiPrefs = {
  controlEnabled: boolean;
  readAloud: boolean;
  researchMode: boolean;
  deepThinking: boolean;
  customInstructions: string;
};

const KEY = 'sc.ai.prefs';

export const DEFAULT_AI_PREFS: AiPrefs = {
  controlEnabled: true,
  readAloud: false,
  researchMode: true,
  deepThinking: false,
  customInstructions: '',
};

export function loadAiPrefs(): AiPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<AiPrefs>;
      return { ...DEFAULT_AI_PREFS, ...p };
    }
  } catch { /* defaults */ }
  return { ...DEFAULT_AI_PREFS };
}

export function saveAiPrefs(p: AiPrefs): void {
  try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* best-effort */ }
}
