/**
 * Single-message Copy on the web (OneHookBackend/docs/chat-message-sharing.md, "Copy").
 *
 *  - A photo goes on the clipboard as `image/png` plus its `T(m)` as `text/plain`. Browsers only accept
 *    PNG images, so any other image type is redrawn to PNG first. Where the browser cannot write images
 *    (no `ClipboardItem`, no `clipboard.write`, the image cannot be decoded, or the write is refused),
 *    `T(m)` is copied as text instead.
 *  - Every other kind is plain text (the caller builds it with `messageCopyText`): browsers cannot put
 *    arbitrary files on the clipboard.
 *
 * The clipboard and the image decoder are injected so the rules are unit-testable outside a browser.
 */

export type CopyOutcome = 'image' | 'text';

type ClipboardItemCtor = new (items: Record<string, Blob | Promise<Blob>>) => ClipboardItem;

export interface ClipboardEnv {
  clipboard: Pick<Clipboard, 'writeText'> & Partial<Pick<Clipboard, 'write'>>;
  ClipboardItem?: ClipboardItemCtor;
  /** Re-encodes an image as PNG. Defaults to {@link toPngBlob}. */
  toPng?: (blob: Blob) => Promise<Blob>;
}

function browserEnv(): ClipboardEnv {
  const ctor = (globalThis as { ClipboardItem?: ClipboardItemCtor }).ClipboardItem;
  return { clipboard: navigator.clipboard, ClipboardItem: ctor };
}

/** Copies plain text. Rejects when the browser refuses. */
export async function copyPlainText(text: string, env: ClipboardEnv = browserEnv()): Promise<CopyOutcome> {
  await env.clipboard.writeText(text);
  return 'text';
}

/**
 * Re-encodes an image as PNG (a PNG is returned as is). Uses `createImageBitmap` and a canvas, so it
 * runs only in a browser; it rejects for a type the browser cannot decode (e.g. HEIC outside Safari).
 */
export async function toPngBlob(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob;
  const bitmap = await createImageBitmap(blob);
  try {
    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('No 2D canvas.');
      ctx.drawImage(bitmap, 0, 0);
      return await canvas.convertToBlob({ type: 'image/png' });
    }
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No 2D canvas.');
    ctx.drawImage(bitmap, 0, 0);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((png) => (png ? resolve(png) : reject(new Error('PNG encoding failed.'))), 'image/png')
    );
  } finally {
    bitmap.close?.();
  }
}

/**
 * Copies a photo as `image/png` plus `text` as `text/plain`, or `text` alone where the browser cannot
 * write images. `image` resolves to the decrypted photo bytes; it is started at once so the clipboard
 * write can be issued inside the click (Safari needs the promise form for that). Rejects only when even
 * the plain-text copy is refused.
 */
export async function copyImageWithText(
  image: () => Promise<Blob>,
  text: string,
  env: ClipboardEnv = browserEnv()
): Promise<CopyOutcome> {
  const { clipboard, ClipboardItem: Item } = env;
  if (Item && typeof clipboard.write === 'function') {
    const toPng = env.toPng ?? toPngBlob;
    const png = image().then(toPng);
    // Keep an unhandled rejection out of the console when the first attempt already fails on it.
    png.catch(() => undefined);
    const plain = () => new Blob([text], { type: 'text/plain' });
    try {
      // Promise values: Safari keeps the user activation while the image is being prepared.
      await clipboard.write([new Item({ 'image/png': png, 'text/plain': plain() })]);
      return 'image';
    } catch {
      // Older Chromium accepts only Blob values.
    }
    try {
      const blob = await png;
      await clipboard.write([new Item({ 'image/png': blob, 'text/plain': plain() })]);
      return 'image';
    } catch {
      // Fall through to text.
    }
  }
  await clipboard.writeText(text);
  return 'text';
}
