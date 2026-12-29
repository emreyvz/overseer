// Single source of truth for LLM availability. Every AI affordance in the UI gates on
// this store: if the provider is unreachable/unconfigured, or a feature is switched off,
// the affordance simply isn't shown — the rest of the app is unaffected. Refreshed at
// startup and whenever settings are saved.
import { tr, lang } from './i18n'
import { writable } from 'svelte/store'
import { api, type AiStatus, type AiFeatureKey } from './api'

export const aiStatus = writable<AiStatus>({ enabled: false, features: {} })

/** What the AI writes follows the interface language. Sent once per change, so another reply
 * language picked in the operator settings stays. */
export async function syncAiLanguage(s: AiStatus): Promise<void> {
  const LS = 'overseer.lang.ai'
  try {
    if (!s.enabled || (localStorage.getItem(LS) ?? 'en') === lang) return
    await api.aiConfig({ limits: { language: lang } })
    localStorage.setItem(LS, lang)
  } catch { /* tried again at the next start */ }
}

export async function refreshAiStatus(): Promise<AiStatus> {
  try {
    const s = await api.aiStatus()
    aiStatus.set(s)
    return s
  } catch {
    const off: AiStatus = { enabled: false, features: {} }
    aiStatus.set(off)
    return off
  }
}

// True only when the provider is usable AND this capability is switched on. A missing
// flag counts as on (features default enabled), a disabled provider counts as off.
export function aiOn(s: AiStatus, feature: AiFeatureKey): boolean {
  return !!s.enabled && s.features?.[feature] !== false
}

// Feature catalogue for the settings panel — order shown top-to-bottom.
export const AI_FEATURES: { key: AiFeatureKey; label: string; desc: string }[] = [
  { key: 'operate', label: tr('AI OPERATOR'), desc: tr('Drives the whole system from a spoken or typed command') },
  { key: 'search', label: tr('NATURAL-LANGUAGE SEARCH'), desc: tr('Turns a sentence into a forensic filter') },
  { key: 'chat', label: tr('ASSISTANT CHAT'), desc: tr('Free-form question and answer') },
  { key: 'summarize', label: tr('SUMMARY / BRIEFING'), desc: tr('Summarizes events in plain language') },
  { key: 'explain', label: tr('ALERT EXPLANATION'), desc: tr('Why an alert matters') },
  { key: 'advise', label: tr('ACTION ADVICE'), desc: tr('Recommended operator action for an alert') },
  { key: 'correlate', label: tr('ALERT CORRELATION'), desc: tr('Links multiple alerts into one incident') },
  { key: 'semantic', label: tr('SEMANTIC EVENT SEARCH'), desc: tr('Meaning-based search over the timeline') },
  { key: 'rules', label: tr('NATURAL-LANGUAGE RULE'), desc: tr('Turns a sentence into an alert rule') },
  { key: 'triage', label: tr('ALERT VERIFICATION'), desc: tr('Looks at each alert picture: real, doubtful or false alarm') },
  { key: 'incidents', label: tr('INCIDENTS'), desc: tr('Groups related alerts and opens a case for a confirmed critical one') },
  { key: 'insights', label: tr('INSIGHTS'), desc: tr('Explains Dreamstate, Grain, Eardrum and coverage findings') },
  { key: 'casework', label: tr('CASE REPORTS'), desc: tr('Timeline, hypotheses and next steps for a case') },
  { key: 'briefing', label: tr('SHIFT BRIEFING'), desc: tr('What happened, what is open and what to watch') },
  { key: 'vision', label: tr('VLM SCENE DESCRIPTION'), desc: tr('Describes the frame with a vision model') },
]
