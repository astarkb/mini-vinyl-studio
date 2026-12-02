import React, { createContext, useContext, useEffect, useMemo, useState } from 'react'

export type Lang = 'en' | 'fr'

interface I18nContextValue {
  lang: Lang
  isFr: boolean
  setLang: (lang: Lang) => void
  toggleLang: () => void
  t: (en: string, fr: string) => string
}

const I18nContext = createContext<I18nContextValue | null>(null)

const STORAGE_KEY = 'mbv_lang'

function getInitialLang(): Lang {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (saved === 'en' || saved === 'fr') return saved
  } catch {
    // ignore
  }
  return 'en'
}

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [lang, setLangState] = useState<Lang>(getInitialLang)

  useEffect(() => {
    document.documentElement.lang = lang
    try {
      localStorage.setItem(STORAGE_KEY, lang)
    } catch {
      // ignore
    }
  }, [lang])

  const value = useMemo<I18nContextValue>(
    () => ({
      lang,
      isFr: lang === 'fr',
      setLang: (next: Lang) => setLangState(next),
      toggleLang: () => setLangState((prev) => (prev === 'en' ? 'fr' : 'en')),
      t: (en: string, fr: string) => (lang === 'fr' ? fr : en),
    }),
    [lang]
  )

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext)
  if (!ctx) {
    throw new Error('useI18n must be used within an I18nProvider')
  }
  return ctx
}

export const LanguageSwitcher: React.FC<{ className?: string }> = ({ className = '' }) => {
  const { lang, setLang } = useI18n()
  return (
    <div
      className={`inline-flex items-center rounded-xl bg-[#0e0f12] border border-zinc-800 p-0.5 text-[11px] font-semibold ${className}`}
      role="group"
      aria-label="Language"
    >
      <button
        type="button"
        onClick={() => setLang('en')}
        className={`px-2 py-1 rounded-lg transition-colors cursor-pointer ${
          lang === 'en' ? 'bg-zinc-800 text-amber-300' : 'text-zinc-400 hover:text-zinc-200'
        }`}
      >
        EN
      </button>
      <button
        type="button"
        onClick={() => setLang('fr')}
        className={`px-2 py-1 rounded-lg transition-colors cursor-pointer ${
          lang === 'fr' ? 'bg-zinc-800 text-amber-300' : 'text-zinc-400 hover:text-zinc-200'
        }`}
      >
        FR
      </button>
    </div>
  )
}
