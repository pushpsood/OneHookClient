/**
 * Single-message Copy on the web (lib/message-clipboard.ts; chat-message-sharing.md, "Copy"): a photo
 * as `image/png` plus `T(m)` as `text/plain`, re-encoded to PNG when it is another type, and `T(m)` as
 * text wherever the browser cannot write images.
 */
import { describe, expect, it, vi } from 'vitest';
import { copyImageWithText, copyPlainText, type ClipboardEnv } from '../lib/message-clipboard';

class FakeItem {
  constructor(readonly items: Record<string, Blob | Promise<Blob>>) {}
}

function env(over: Partial<ClipboardEnv> & { write?: ReturnType<typeof vi.fn> } = {}) {
  const writeText = vi.fn(async () => undefined);
  // Like a browser: the write settles only once every value resolved, and fails when one rejects.
  const write =
    over.write ??
    vi.fn(async (items: FakeItem[]) => {
      await Promise.all(items.flatMap((item) => Object.values(item.items)));
    });
  const e: ClipboardEnv = {
    clipboard: { writeText, write } as unknown as ClipboardEnv['clipboard'],
    ClipboardItem: FakeItem as unknown as ClipboardEnv['ClipboardItem'],
    toPng: async (blob) => (blob.type === 'image/png' ? blob : new Blob(['png'], { type: 'image/png' })),
    ...over,
  };
  return { e, writeText, write };
}

const jpeg = () => new Blob(['jpeg-bytes'], { type: 'image/jpeg' });

describe('copyImageWithText', () => {
  it('writes the photo as image/png plus T(m) as text/plain (other types re-encoded to PNG)', async () => {
    const toPng = vi.fn(async () => new Blob(['png'], { type: 'image/png' }));
    const { e, write, writeText } = env({ toPng });
    await expect(copyImageWithText(async () => jpeg(), '[Photo] Sunset', e)).resolves.toBe('image');
    expect(write).toHaveBeenCalledTimes(1);
    const item = (write.mock.calls[0][0] as FakeItem[])[0];
    expect(Object.keys(item.items).sort()).toEqual(['image/png', 'text/plain']);
    const png = await item.items['image/png'];
    expect(png.type).toBe('image/png');
    expect(toPng).toHaveBeenCalledWith(expect.objectContaining({ type: 'image/jpeg' }));
    const text = (await item.items['text/plain']) as Blob;
    expect(text.type).toBe('text/plain');
    expect(await text.text()).toBe('[Photo] Sunset');
    expect(writeText).not.toHaveBeenCalled();
  });

  it('retries with Blob values where promise values are refused (older Chromium)', async () => {
    const write = vi.fn(async (items: FakeItem[]) => {
      if (items[0].items['image/png'] instanceof Promise) throw new TypeError('promises not supported');
    });
    const { e, writeText } = env({ write });
    await expect(copyImageWithText(async () => jpeg(), '[Photo]', e)).resolves.toBe('image');
    expect(write).toHaveBeenCalledTimes(2);
    expect(writeText).not.toHaveBeenCalled();
  });

  it('falls back to T(m) as text when the browser cannot write images', async () => {
    // No ClipboardItem.
    const a = env({ ClipboardItem: undefined });
    await expect(copyImageWithText(async () => jpeg(), '[Photo]', a.e)).resolves.toBe('text');
    expect(a.writeText).toHaveBeenCalledWith('[Photo]');
    // No clipboard.write.
    const b = env();
    (b.e.clipboard as { write?: unknown }).write = undefined;
    await expect(copyImageWithText(async () => jpeg(), '[Photo] x', b.e)).resolves.toBe('text');
    expect(b.writeText).toHaveBeenCalledWith('[Photo] x');
    // The image cannot be decoded (e.g. HEIC) or the photo cannot be opened.
    const c = env({ toPng: async () => Promise.reject(new Error('cannot decode')) });
    await expect(copyImageWithText(async () => jpeg(), '[Photo]', c.e)).resolves.toBe('text');
    expect(c.writeText).toHaveBeenCalledWith('[Photo]');
    const d = env();
    await expect(copyImageWithText(async () => Promise.reject(new Error('offline')), '[Photo]', d.e)).resolves.toBe('text');
    expect(d.writeText).toHaveBeenCalledWith('[Photo]');
    // The image write is refused.
    const f = env({ write: vi.fn(async () => Promise.reject(new Error('NotAllowedError'))) });
    await expect(copyImageWithText(async () => jpeg(), '[Photo]', f.e)).resolves.toBe('text');
    expect(f.writeText).toHaveBeenCalledWith('[Photo]');
  });

  it('rejects only when even the text copy is refused', async () => {
    const { e, writeText } = env({ ClipboardItem: undefined });
    writeText.mockRejectedValueOnce(new Error('denied'));
    await expect(copyImageWithText(async () => jpeg(), '[Photo]', e)).rejects.toThrow('denied');
  });
});

describe('copyPlainText', () => {
  it('writes the text', async () => {
    const { e, writeText } = env();
    await expect(copyPlainText('[Location] 1,2\nhttps://www.google.com/maps/search/?api=1&query=1,2', e)).resolves.toBe('text');
    expect(writeText).toHaveBeenCalledWith('[Location] 1,2\nhttps://www.google.com/maps/search/?api=1&query=1,2');
  });
});
