// Client for the AI analysis (server/ai_analyst.py): explanations of what the engines found, case
// reports, the shift briefing and questions over the record.
import { tr, locale } from './i18n'
import { trUpper } from './lexicon'
import { trServer } from './serverText'
import { writable, type Readable } from 'svelte/store'
import { onAi } from './aiFeed'
import type { Severity } from './types'

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? 'http://127.0.0.1:8787'

async function send<T>(method: string, path: string, body?: unknown): Promise<T & Fail> {
  try {
    const r = await fetch(API_BASE + path, {
      method, headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (!r.ok) throw new Error(`${r.status}`)
    return (await r.json()) as T & Fail
  } catch {
    return { error: tr('THE SERVER DID NOT ANSWER.') } as T & Fail
  }
}

/** Why there is no result. Every route answers 200 with one of these instead of failing. */
export interface Fail { disabled?: boolean; none?: boolean; notEnough?: string; error?: string }
export const failText = (f: Fail): string =>
  f.disabled ? tr('THIS AI FEATURE IS SWITCHED OFF.') : trServer(f.notEnough ?? f.error)

type Level = 'low' | 'medium' | 'high'
export type InsightKind = 'dreamstate' | 'grain' | 'eardrum' | 'coverage' | 'camera'
export interface Insight {
  kind: InsightKind; ref: string; ts: number
  // dreamstate
  what_changed?: string; likely_cause?: string; benign?: 'yes' | 'no' | 'unsure'
  // grain, eardrum
  facts?: string; guesses?: { text: string; why: string; likelihood: Level }[]; enough_data?: boolean
  check?: string
  // coverage; the gain is computed by the engine, never by the model
  summary?: string; steps?: { action: string; text: string; spot: string | null; gain_m2: number | null }[]
  // camera
  cam?: string; character?: string; tags?: string[]
  modules?: { key: string; why: string }[]; rules?: { event: string; why: string }[]
}
export interface CaseReport {
  ts: number; caseId: number; eventCount: number; eventsRead: number
  title: string; summary: string
  timeline: { ts: number; text: string; type: string; cam: string }[]
  hypotheses: { text: string; support: string; against: string }[]
  open_questions: string[]; next_steps: string[]; confidence: Level
}
export interface Figure { now: number; before: number | null; change: number | null }
export interface Figures {
  events: Figure; alerts: Figure; critical: Figure; divergences: Figure; unusual: Figure
  yesterday: 'none' | 'partial' | 'full'
  bars: { t: number; events: number; alerts: number }[]
  from: number; to: number
}
export interface Briefing extends Fail {
  ts?: number; empty?: boolean; hours?: number; figures?: Figures
  headline?: string; summary?: string; quiet?: string; watch_next?: string[]
  notable?: { text: string; cam: string | null; severity: Severity }[]
}
export interface EventRef {
  kind: 'event' | 'alert'; id: number | string; ts: number; type: string; cam: string
  label: string; severity?: Severity; snapshot?: string | null
}
export interface SubjectRef {
  kind: 'subject'; id: string; cls: string; plate: string | null; cameras: string[]
  first: number; last: number; snapshot?: string | null
}
export interface Answer extends Fail {
  answer?: string | null; empty?: boolean
  events?: EventRef[]; subjects?: SubjectRef[]
  matched?: { events: number; alerts: number; subjects: number }
  cut?: Record<string, { matched: number; sent: number }>
  plan?: { from: number; to: number; cameras: string[]; event_types: string[] }
}
export interface BrainStatus {
  callsHour: number; callsMax: number; imagesHour: number; imagesMax: number
  autonomy: string; coolingDown: boolean
  usage: { calls: number; failed: number; cached: number; tokensIn: number; tokensOut: number }
  actions: { ts: number; action: string; text: string; caseId?: number }[]
}

const insightPath = (kind: InsightKind, ref: string) => `/api/ai/insight/${kind}/${encodeURIComponent(ref)}`

export const analyst = {
  insight: (kind: InsightKind, ref: string, force = false) => send<Insight>('POST', insightPath(kind, ref), { force }),
  storedReport: (id: number) => send<CaseReport>('GET', `/api/ai/case/${id}/report`),
  report: (id: number) => send<CaseReport>('POST', `/api/ai/case/${id}/report`, { force: true }),
  briefing: (hours: number, force = false) => send<Briefing>('GET', `/api/ai/briefing?hours=${hours}&force=${force ? 1 : 0}`),
  ask: (question: string) => send<Answer>('POST', '/api/ai/ask', { question }),
  askRoster: (question: string) => send<Answer>('POST', '/api/ai/ask', { question, rosterOnly: true }),
  brain: () => send<BrainStatus>('GET', '/api/ai/brain'),
}

export const snapUrl = (u?: string | null) => (u ? (u.startsWith('http') ? u : API_BASE + u) : '')
export const hhmm = (ms: number) => new Date(ms).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
export const dayTime = (ms: number) =>
  new Date(ms).toDateString() === new Date().toDateString() ? hhmm(ms)
    : `${new Date(ms).toLocaleDateString(locale, { day: '2-digit', month: '2-digit' })} ${hhmm(ms)}`

// ---- the EXPLAIN block of the engine screens (drawn by explainBlock in AiCenter.svelte) ----------
export interface ExplainState { ref: string | null; busy: boolean; data: Insight | null; note: string }
export interface Explainer extends Readable<ExplainState> {
  /** Follow the selected object. Shows a stored explanation; never asks the model. */
  follow: (ref: string | number | null | undefined) => void
  run: (force: boolean) => Promise<void>
  /** Take explanations the server made by itself. Returns the unsubscribe function. */
  listen: () => () => void
}

export function explainer(kind: InsightKind): Explainer {
  const blank = (ref: string | null): ExplainState => ({ ref, busy: false, data: null, note: '' })
  const s = writable<ExplainState>(blank(null))
  let cur: string | null = null

  async function follow(next: string | number | null | undefined) {
    const ref = next == null ? null : String(next)
    if (ref === cur) return
    cur = ref
    s.set(blank(ref))
    if (ref === null) return
    const r = await send<Insight>('GET', insightPath(kind, ref))
    if (cur === ref && r.ts) s.update((x) => (x.data || x.busy ? x : { ...x, data: r }))
  }
  async function run(force: boolean) {
    const ref = cur
    if (ref === null) return
    s.update((x) => ({ ...x, busy: true, note: '' }))
    const r = await analyst.insight(kind, ref, force)
    if (cur !== ref) return      // the operator moved on; the server has kept the result
    s.update((x) => (r.ts ? { ...x, busy: false, data: r } : { ...x, busy: false, note: failText(r) }))
  }
  const listen = () => onAi('insight', (m) => {
    if (m.source === kind && String(m.refId) === cur) s.set({ ...blank(cur), data: m.insight as Insight })
  })
  return { subscribe: s.subscribe, follow, run, listen }
}

/** Any insight in the one shape the block draws: measured first, supposed second. */
export function insightView(d: Insight) {
  const harm = { yes: tr('LOOKS HARMLESS'), no: tr('MAY MATTER'), unsure: tr('CANNOT TELL') }
  if (d.kind === 'coverage') {
    return {
      tag: '', lead: d.summary ?? '', title: tr('WHAT TO CHANGE'), check: '',
      items: (d.steps ?? []).map((s) => ({
        text: s.text, level: '',
        sub: [trServer(s.spot), s.gain_m2 ? tr('RECOVERS ~{area} M2', { area: s.gain_m2.toFixed(0) }) : ''].filter(Boolean).join(' · '),
      })),
    }
  }
  return {
    tag: d.benign ? harm[d.benign] : d.enough_data === false ? tr('TOO LITTLE DATA') : '',
    lead: d.what_changed ?? d.facts ?? '', title: tr('POSSIBLE CAUSES · NOT MEASURED'), check: d.check ?? '',
    items: d.likely_cause ? [{ text: d.likely_cause, sub: '', level: '' }]
      : (d.guesses ?? []).map((g) => ({ text: g.text, sub: g.why, level: g.likelihood })),
  }
}

export function reportText(r: CaseReport): string {
  const list = (title: string, rows: string[]) => (rows.length ? ['', title, ...rows] : [])
  return [
    r.title, tr('Written by AI, {time}. Check it against the evidence.', { time: new Date(r.ts).toLocaleString(locale) }),
    '', r.summary,
    ...list(tr('TIMELINE'), r.timeline.map((t) => `${new Date(t.ts).toLocaleString(locale)}  ${t.cam}  ${t.text}`)),
    ...list(tr('HYPOTHESES · CONFIDENCE IN THE FIRST: {confidence}', { confidence: trUpper(r.confidence) }),
      r.hypotheses.flatMap((h, i) => [`${i + 1}. ${h.text}`, `   ${tr('For: {reason}', { reason: h.support })}`, `   ${tr('Against: {reason}', { reason: h.against })}`])),
    ...list(tr('OPEN QUESTIONS'), r.open_questions.map((q) => `- ${q}`)),
    ...list(tr('NEXT STEPS'), r.next_steps.map((q) => `- ${q}`)),
  ].join('\n')
}
