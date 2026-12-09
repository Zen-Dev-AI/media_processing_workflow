import { useState } from 'react';

/** Whether two links point at the same object, whatever their signatures. */
export function sameObject(a: string, b: string): boolean {
  const left = new URL(a);
  const right = new URL(b);
  return left.origin === right.origin && left.pathname === right.pathname;
}

/**
 * The first signed link seen for an object. The API signs a new link on
 * every poll; handing a new `src` to a media element restarts playback, so
 * the page keeps the one it started with (each lasts an hour).
 */
export function useStableUrl(url: string | null): string | null {
  const [kept, setKept] = useState(url);
  if (
    url !== kept &&
    (url === null || kept === null || !sameObject(kept, url))
  ) {
    setKept(url);
    return url;
  }
  return kept;
}
