import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

/**
 * Save a file in a way that works both in a browser and inside the Android app.
 *
 * Browser: normal download via a temporary link.
 * Android app: a link with a "blob:" address does nothing inside the WebView, so
 * we write the file to the app cache and open the Android share sheet. From there
 * you can save to Drive / Files, or send it to yourself on WhatsApp or email.
 */

function isNative(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result);
      resolve(s.slice(s.indexOf(',') + 1));
    };
    r.onerror = () => reject(r.error ?? new Error('Could not read file'));
    r.readAsDataURL(blob);
  });
}

export type SaveResult = 'shared' | 'downloaded' | 'cancelled';

export async function saveAndShare(filename: string, content: string | Blob, mime: string): Promise<SaveResult> {
  if (!isNative()) {
    const blob = typeof content === 'string' ? new Blob([content], { type: mime }) : content;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return 'downloaded';
  }

  const safeName = filename.replace(/[^A-Za-z0-9._-]/g, '_');
  if (typeof content === 'string') {
    await Filesystem.writeFile({ path: safeName, data: content, directory: Directory.Cache, encoding: Encoding.UTF8 });
  } else {
    await Filesystem.writeFile({ path: safeName, data: await blobToBase64(content), directory: Directory.Cache });
  }
  const { uri } = await Filesystem.getUri({ path: safeName, directory: Directory.Cache });
  try {
    await Share.share({ title: safeName, url: uri, dialogTitle: 'Save or send this file' });
    return 'shared';
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/cancel/i.test(msg)) return 'cancelled';
    throw e;
  }
}
