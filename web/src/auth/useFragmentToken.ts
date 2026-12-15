import { useState } from 'react';
import { tokenFromHash } from './token.ts';

/** Takes the token from the URL fragment once and removes it from the address bar and history. */
export function useFragmentToken(): string | null {
  const [token] = useState(() => {
    const t = tokenFromHash(location.hash);
    if (t) history.replaceState(history.state, '', location.pathname + location.search);
    return t;
  });
  return token;
}
