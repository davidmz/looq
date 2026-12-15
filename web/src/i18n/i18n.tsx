import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import { en } from './en.ts';
import { type Dict, ru } from './ru.ts';

export type Locale = 'ru' | 'en';
const DICTS: Record<Locale, Dict> = { ru, en };
const KEY = 'looq:locale';

/** The browser's language until the user logs in: ru for Russian, en for everything else. */
export function detectLocale(languages: readonly string[]): Locale {
  return languages[0]?.toLowerCase().startsWith('ru') ? 'ru' : 'en';
}

function initial(): Locale {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'ru' || saved === 'en') return saved;
  } catch {
    // storage may be blocked; fall back to the browser language
  }
  return detectLocale(navigator.languages ?? [navigator.language]);
}

const Ctx = createContext<{ locale: Locale; t: Dict; setLocale: (l: Locale) => void }>({
  locale: 'ru',
  t: ru,
  setLocale: () => {},
});

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(initial);
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  const value = useMemo(
    () => ({
      locale,
      t: DICTS[locale],
      setLocale: (l: Locale) => {
        setLocaleState(l);
        try {
          localStorage.setItem(KEY, l);
        } catch {
          // not persisted, still applied
        }
      },
    }),
    [locale],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useT = () => useContext(Ctx).t;
export const useLocale = () => useContext(Ctx);
