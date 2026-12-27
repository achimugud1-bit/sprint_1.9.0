/** Read-aloud. The Android WebView has no speechSynthesis, so the APK uses the native engine. */
import { Capacitor } from '@capacitor/core';
import { TextToSpeech } from '@capacitor-community/text-to-speech';
import { speakable } from './speakable';

export async function stopSpeaking(): Promise<void> {
  try {
    if (Capacitor.isNativePlatform()) await TextToSpeech.stop();
    else window.speechSynthesis?.cancel();
  } catch { /* nothing was playing */ }
}

/** Returns false when the phone or browser cannot speak. */
export async function speak(markdown: string): Promise<boolean> {
  const text = speakable(markdown);
  if (!text) return true;
  await stopSpeaking();
  try {
    if (Capacitor.isNativePlatform()) {
      await TextToSpeech.speak({ text, lang: 'en-US', rate: 1.0 });
    } else {
      if (!window.speechSynthesis) return false;
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
    }
    return true;
  } catch {
    return false;
  }
}
