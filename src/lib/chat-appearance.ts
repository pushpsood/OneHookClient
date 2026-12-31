/**
 * Chat wallpaper store — a single source of truth for the chat background, shared by every surface
 * that can change it (the shield menu's "Choose wallpaper" and the chat-settings sheet) so the two
 * can never disagree.
 */
import { useEffect, useState } from 'react';

export interface ChatWallpaper {
  id: string;
  label: string;
  /** Tailwind classes that paint the wallpaper in both light and dark mode. */
  gradientClass: string;
}

// The picker and the conversation use exactly the same colours. Keep contrast in the
// wallpaper itself so an overlay cannot wash the chosen colour back to white or black.
export const CHAT_WALLPAPERS: ChatWallpaper[] = [
  { id: 'paper', label: 'Paper', gradientClass: 'bg-bg' },
  { id: 'dawn', label: 'Dawn', gradientClass: 'bg-linear-to-br from-[#ffdadf] via-[#fff0eb] to-[#fbe0ed] dark:from-[#482533] dark:via-[#321c29] dark:to-[#261821]' },
  { id: 'mist', label: 'Mist', gradientClass: 'bg-linear-to-br from-[#cfe3f4] via-[#e7eef7] to-[#c9dce9] dark:from-[#1d364d] dark:via-[#192839] dark:to-[#102233]' },
  { id: 'sand', label: 'Sand', gradientClass: 'bg-linear-to-br from-[#f8dfb6] via-[#fff1d9] to-[#f3deca] dark:from-[#48351e] dark:via-[#342a1c] dark:to-[#291f18]' },
  { id: 'sage', label: 'Sage', gradientClass: 'bg-linear-to-br from-[#c8e7d7] via-[#e4f3ea] to-[#d8e6cc] dark:from-[#163e35] dark:via-[#152f28] dark:to-[#1e3023]' },
  { id: 'dusk', label: 'Dusk', gradientClass: 'bg-linear-to-br from-[#d4d4ff] via-[#ece6fb] to-[#f8d6e6] dark:from-[#302a58] dark:via-[#281f40] dark:to-[#412037]' },
];

const DEFAULT_WALLPAPER_ID = 'paper';
const STORAGE_KEY = 'onehook.chat.wallpaper';
const CHANGE_EVENT = 'onehook:chat-wallpaper-changed';

export function getWallpaperById(id: string | null | undefined): ChatWallpaper {
  return CHAT_WALLPAPERS.find((w) => w.id === id) ?? CHAT_WALLPAPERS[0];
}

function readStoredWallpaperId(): string {
  if (typeof window === 'undefined') return DEFAULT_WALLPAPER_ID;
  try {
    return window.localStorage.getItem(STORAGE_KEY) || DEFAULT_WALLPAPER_ID;
  } catch {
    return DEFAULT_WALLPAPER_ID;
  }
}

/**
 * React hook exposing the shared wallpaper choice. All instances stay in sync via a same-tab custom
 * event and cross-tab `storage` events, so the shield menu and the settings sheet always agree.
 */
export function useChatWallpaper(): [ChatWallpaper, (id: string) => void] {
  const [id, setId] = useState<string>(readStoredWallpaperId);

  useEffect(() => {
    const sync = () => setId(readStoredWallpaperId());
    const onCustom = (e: Event) => {
      const next = (e as CustomEvent<string>).detail;
      if (typeof next === 'string') setId(next);
      else sync();
    };
    window.addEventListener(CHANGE_EVENT, onCustom as EventListener);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(CHANGE_EVENT, onCustom as EventListener);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const update = (next: string) => {
    setId(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* ignore quota / disabled storage */
    }
    window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: next }));
  };

  return [getWallpaperById(id), update];
}

export type ChatFontSize = 'compact' | 'default' | 'large';

export const CHAT_FONT_SIZES: ReadonlyArray<{ id: ChatFontSize; label: string; textClass: string }> = [
  { id: 'compact', label: 'Small', textClass: 'text-sm leading-[1.618]' },
  { id: 'default', label: 'Default', textClass: 'text-base leading-[1.618]' },
  { id: 'large', label: 'Large', textClass: 'text-lg leading-[1.618]' },
];

const FONT_SIZE_KEY = 'onehook.chat.fontSize';
const FONT_SIZE_EVENT = 'onehook:chat-font-size-changed';

export function readStoredChatFontSize(): ChatFontSize {
  if (typeof window === 'undefined') return 'default';
  try {
    const raw = window.localStorage.getItem(FONT_SIZE_KEY);
    return raw === 'compact' || raw === 'large' ? raw : 'default';
  } catch {
    return 'default';
  }
}

export function getChatFontSizeOption(size: ChatFontSize) {
  return CHAT_FONT_SIZES.find((s) => s.id === size) ?? CHAT_FONT_SIZES[1];
}

/** Shared device-local chat font-size preference (synced across chat bubbles and settings). */
export function useChatFontSize(): [ChatFontSize, (size: ChatFontSize) => void] {
  const [size, setSize] = useState<ChatFontSize>(readStoredChatFontSize);

  useEffect(() => {
    const sync = () => setSize(readStoredChatFontSize());
    const onCustom = (e: Event) => {
      const next = (e as CustomEvent<ChatFontSize>).detail;
      if (next === 'compact' || next === 'default' || next === 'large') setSize(next);
      else sync();
    };
    window.addEventListener(FONT_SIZE_EVENT, onCustom as EventListener);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(FONT_SIZE_EVENT, onCustom as EventListener);
      window.removeEventListener('storage', sync);
    };
  }, []);

  const update = (next: ChatFontSize) => {
    setSize(next);
    try {
      window.localStorage.setItem(FONT_SIZE_KEY, next);
    } catch {
      /* ignore */
    }
    window.dispatchEvent(new CustomEvent(FONT_SIZE_EVENT, { detail: next }));
  };

  return [size, update];
}
