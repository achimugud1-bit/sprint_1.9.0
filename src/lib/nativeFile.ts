import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

/** Encode in bounded blocks; a multiple of three avoids padding between blocks. */
export function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  const block = 48 * 1024;
  for (let i = 0; i < bytes.length; i += block) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + block))));
  }
  return parts.join('');
}

/** These outcomes describe the handoff, not whether a recipient saved the file. */
export type SaveResult = 'shared' | 'downloaded' | 'cancelled';

/** A blob link works in browsers, but not in the Android WebView. */
export async function saveAndShare(
  filename: string, content: string | Blob, mime: string, assertCurrent?: () => Promise<void>,
): Promise<SaveResult> {
  if (!Capacitor.isNativePlatform()) {
    await assertCurrent?.();
    const blob = typeof content === 'string' ? new Blob([content], { type: mime }) : content;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    try {
      document.body.appendChild(a);
      a.click();
    } finally {
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    }
    return 'downloaded';
  }

  const safeName = filename.replace(/[/\\<>:"|?*\x00-\x1f\x7f]/g, '_');
  if (!safeName || safeName === '.' || safeName === '..') throw new Error('The filename is not safe to share.');
  // A unique cache directory prevents overlapping exports with the same visible
  // filename from changing a file while another app is still reading it.
  const path = `exports/${crypto.randomUUID()}/${safeName}`;
  const data = typeof content === 'string' ? content : bytesToBase64(new Uint8Array(await content.arrayBuffer()));
  await assertCurrent?.();
  await Filesystem.writeFile({
    path, data, directory: Directory.Cache, recursive: true,
    ...(typeof content === 'string' ? { encoding: Encoding.UTF8 } : {}),
  });
  const { uri } = await Filesystem.getUri({ path, directory: Directory.Cache });
  await assertCurrent?.();
  try {
    await Share.share({ title: safeName, files: [uri], dialogTitle: 'Save or send this file' });
    return 'shared';
  } catch (e) {
    const error = e as { code?: string; message?: string } | null;
    const message = error?.message ?? String(e);
    if (error?.code === 'ABORTED' || /^share (?:was )?cancel(?:led|ed)\.?$/i.test(message.trim())) return 'cancelled';
    throw e;
  }
}
