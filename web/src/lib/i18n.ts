// Interface languages. The English text is the key, so the source stays readable and anything
// untranslated shows in English. The dictionary is loaded once, before the app is imported
// (see main.ts), which lets module-level constants be translated too; changing the language
// therefore reloads the page.
export const LANGUAGES = {
  en: { name: 'English', bcp: 'en-US' },
  tr: { name: 'Türkçe', bcp: 'tr-TR' },
  es: { name: 'Español', bcp: 'es-ES' },
  pt: { name: 'Português', bcp: 'pt-BR' },
  fr: { name: 'Français', bcp: 'fr-FR' },
  de: { name: 'Deutsch', bcp: 'de-DE' },
  ru: { name: 'Русский', bcp: 'ru-RU' },
  zh: { name: '中文', bcp: 'zh-CN' },
  ja: { name: '日本語', bcp: 'ja-JP' },
  ko: { name: '한국어', bcp: 'ko-KR' },
  ar: { name: 'العربية', bcp: 'ar-SA' },
  hi: { name: 'हिन्दी', bcp: 'hi-IN' },
} as const
export type Lang = keyof typeof LANGUAGES

const LS = 'overseer.lang'
type Dict = Record<string, string>
const files = import.meta.glob<{ default: Dict }>('../locales/*.json')

const isLang = (v: unknown): v is Lang => typeof v === 'string' && v in LANGUAGES

/** The saved choice, else the system's language when we have it, else English. */
function pick(): Lang {
  try {
    const saved = localStorage.getItem(LS)
    if (isLang(saved)) return saved
  } catch { /* private mode */ }
  for (const l of navigator.languages ?? []) {
    const short = l.slice(0, 2).toLowerCase()
    if (isLang(short)) return short
  }
  return 'en'
}

export const lang: Lang = pick()
/** For dates and numbers. */
export const locale: string = lang === 'en' ? 'en-GB' : LANGUAGES[lang].bcp
let dict: Dict = {}

export async function loadLanguage(): Promise<void> {
  document.documentElement.lang = LANGUAGES[lang].bcp
  // the desktop shell shows its startup screen before this page exists, so it keeps its own copy
  ;(window as unknown as { overseer?: { setLanguage?: (l: string) => void } }).overseer?.setLanguage?.(lang)
  if (lang === 'en') return
  try {
    dict = (await files[`../locales/${lang}.json`]()).default
  } catch { /* the interface stays in English */ }
}

export function setLanguage(l: Lang) {
  if (l === lang) return
  try { localStorage.setItem(LS, l) } catch { /* private mode */ }
  location.reload()
}

const fill = (s: string, vars?: Record<string, unknown>) =>
  vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k] ?? '') : m)) : s

/** Text of our own interface. The argument must be a literal: scripts/i18n.mjs collects them. */
export const tr = (text: string, vars?: Record<string, unknown>): string => fill(dict[text] ?? text, vars)
