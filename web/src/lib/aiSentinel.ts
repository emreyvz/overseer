// AI verdicts on alerts and the incidents they form (server/ai_sentinel.py). Pure helpers and the
// REST calls; the stores that hold the result live in stores.ts beside the alerts themselves.
import { tr } from './i18n'
import { trUpper } from './lexicon'
import { api } from './api'
import type { AiVerdict, Alert, Severity } from './types'

/** A verdict as it is kept on an alert: `was` is the severity the alert was raised with, and
 *  `applied` says whether the AI's severity replaced it. */
export interface TriageVerdict extends AiVerdict { applied: boolean; was: Severity }
/** A verdict as the server sends it, with what is needed to find its alert. */
export interface VerdictRow extends TriageVerdict { uid: string; type: string; cam: string; ts: number; repeat?: boolean }

export interface IncidentAlert { uid: string; ts: number; type: string; cam: string; severity: Severity }
export interface Incident {
  id: string; ts: number; created: number
  title: string; assessment: string; severity: Severity; confidence: number
  nextStep: string | null; caseId: number | null
  cams: string[]; members: string[]; alerts: IncidentAlert[]
}

const RANK: Record<Severity, number> = { info: 0, warning: 1, critical: 2 }

async function rows<T>(path: string): Promise<T[]> {
  try {
    const r = await fetch(api.base + path)
    return r.ok ? ((await r.json()) as T[]) : []
  } catch { return [] }   // offline, or a server without this subsystem
}
export const fetchVerdicts = () => rows<VerdictRow>('/api/ai/verdicts')
export const fetchIncidents = () => rows<Incident>('/api/ai/incidents')

export const triageOf = (a: Alert) => a.ai as TriageVerdict | undefined

/** The alert with this verdict on it. Safe to repeat: severity is always worked out from `was`. */
export function withVerdict(a: Alert, v: VerdictRow): Alert {
  const own = triageOf(a)?.was ?? a.severity
  const was = RANK[v.was] > RANK[own] ? v.was : own
  const ai: TriageVerdict = {
    verdict: v.verdict, confidence: v.confidence, severity: v.severity, reason: v.reason,
    action: v.action, applied: v.applied, was,
  }
  return { ...a, severity: v.applied ? v.severity : was, ai }
}

/** Put a verdict on its alert, or return null when that alert is not in the list. One that came
 *  back more severe while still folded into an older row is matched by type and camera. */
export function mergeVerdict(list: Alert[], v: VerdictRow, windowMs: number): Alert[] | null {
  let i = list.findIndex((a) => a.uid === v.uid)
  if (i < 0 && !v.repeat) {
    i = list.findIndex((a) => a.type === v.type && a.cam === v.cam && Math.abs(a.ts - v.ts) < windowMs)
  }
  return i < 0 ? null : list.map((a, n) => (n === i ? withVerdict(a, v) : a))
}

/** Verdict for an alert loaded from history: its own, else the one of the alert it repeated. */
export function historyVerdict(a: Alert, verdicts: VerdictRow[], windowMs: number): Alert {
  const same = verdicts.filter((v) => v.type === a.type && v.cam === a.cam && v.ts <= a.ts && a.ts - v.ts < windowMs)
  if (!same.length) return a
  const v = same.reduce((x, y) => (y.ts > x.ts ? y : x))
  return withVerdict(a, v.was === a.severity ? v : { ...v, was: a.severity, applied: false })
}

/** The alerts as they look with AI on, or exactly as they were raised with AI off. */
export function aiView(list: Alert[], on: boolean): Alert[] {
  return on ? list : list.map((a) => (a.ai ? { ...a, severity: triageOf(a)?.was ?? a.severity, ai: undefined } : a))
}

export const likelyFalse = (a: Alert) => a.ai?.verdict === 'false'
const LABEL = { real: tr('REAL'), doubtful: tr('DOUBTFUL'), false: tr('LIKELY FALSE') } as const
export const verdictLabel = (v: AiVerdict) => tr('AI: {LABEL} {confidence}%', { LABEL: LABEL[v.verdict], confidence: Math.round(v.confidence * 100) })
/** 'WAS CRITICAL' after a change, 'SUGGESTS WARNING' when the AI may only propose one. */
export function severityNote(a: Alert): string {
  const v = triageOf(a)
  if (!v || v.severity === v.was) return ''
  return v.applied ? tr('WAS {was}', { was: trUpper(v.was) }) : tr('SUGGESTS {severity}', { severity: trUpper(v.severity) })
}
