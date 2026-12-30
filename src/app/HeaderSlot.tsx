import { useLayoutEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** Views can also render standalone, without the signed-in app header. */
export function HeaderSlot({
  id,
  children,
}: {
  id: 'topbar-center-slot' | 'topbar-chat-tools';
  children: ReactNode;
}) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setSlot(document.getElementById(id)), [id]);
  return slot ? createPortal(children, slot) : children;
}
