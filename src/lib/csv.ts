/** CSV build + download (Outreach / Money exports). */
import { saveAndShare } from './nativeFile';
import { useStore } from '../store/useStore';

export function toCsv(headers: string[], rows: (string | number | boolean | null)[][]): string {
  const esc = (v: string | number | boolean | null): string => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n');
}

/**
 * Save a text file. In a browser this downloads it; inside the Android app it opens
 * the share sheet (plain downloads do nothing in the WebView).
 */
export function downloadText(filename: string, text: string, mime = 'text/csv'): void {
  saveAndShare(filename, text, mime).catch((e) => {
    useStore.getState().toast(`Could not save file: ${e instanceof Error ? e.message : String(e)}`);
  });
}
