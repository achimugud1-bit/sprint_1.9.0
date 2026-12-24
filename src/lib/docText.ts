// File → text for AI attachments (wave 2). CSV/TXT/MD/JSON/LOG/YAML read
// directly; PDFs are extracted client-side with PDF.js and its bundled worker.
// Groq's Files API is batch-only, so nothing is uploaded — text goes inline.

import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

export const DOC_EXTS = ['pdf', 'csv', 'tsv', 'txt', 'md', 'markdown', 'json', 'log', 'yaml', 'yml'];
export const DOC_MIMES = [
  'application/pdf', 'text/csv', 'text/tab-separated-values', 'text/plain',
  'application/json', 'text/markdown', 'text/yaml', 'application/x-yaml', 'text/yaml',
];
export const DOC_CHAR_LIMIT = 24000; // ~6k tokens — keeps one attachment affordable

export function isDocFile(file: { name: string; type?: string }): boolean {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  if (DOC_EXTS.includes(ext)) return true;
  return !!file.type && DOC_MIMES.includes(file.type);
}

export function isPdfFile(file: { name: string; type?: string }): boolean {
  return file.name.toLowerCase().endsWith('.pdf') || file.type === 'application/pdf';
}

function clamp(text: string): string {
  const t = text.replace(/\r\n/g, '\n').trim();
  if (t.length <= DOC_CHAR_LIMIT) return t;
  return t.slice(0, DOC_CHAR_LIMIT) + `\n\n…[truncated at ${DOC_CHAR_LIMIT} characters]`;
}

export async function extractDocText(file: File): Promise<string> {
  if (isPdfFile(file)) {
    const data = new Uint8Array(await file.arrayBuffer());
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
    const loading = pdfjs.getDocument({
      data,
      useWorkerFetch: false,
      isEvalSupported: false,
      disableAutoFetch: true,
    });
    try {
      const doc = await loading.promise;
      let out = '';
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const content = await page.getTextContent();
        out += content.items.map((it) => ('str' in it ? it.str : '')).join(' ') + '\n';
        if (out.length > DOC_CHAR_LIMIT * 2) break; // enough to clamp later
      }
      if (!out.trim()) throw new Error('No extractable text (scanned/image PDF?)');
      return clamp(out);
    } finally {
      await loading.destroy();
    }
  }
  return clamp(await file.text());
}

export function formatDocPreview(name: string, text: string): string {
  return `📄 Attached file: ${name}\n${text}`;
}
