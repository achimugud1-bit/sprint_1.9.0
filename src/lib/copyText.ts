import { Capacitor } from '@capacitor/core';
import { Clipboard } from '@capacitor/clipboard';

/** Copy that also works inside the Android app when no tap is in progress. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (Capacitor.isNativePlatform()) await Clipboard.write({ string: text });
    else await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
