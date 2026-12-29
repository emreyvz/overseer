// OVERSEER: client of the operator agent (server/ai_agent.py). One command is a short exchange:
// the server answers, or names UI actions to run here, whose results are posted back.
const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? 'http://127.0.0.1:8787'

export interface AgentCall { id: string; action: string; args?: Record<string, unknown> }
export interface AgentResult { id: string; ok: boolean; text: string; value?: unknown }
export interface AgentReply {
  say?: string
  ask?: string
  calls?: AgentCall[]
  confirm?: AgentCall & { question: string }  // needs the operator's yes; answered as a result
  trace?: string[]                            // what the server looked up on the way
  done: boolean
  failed?: boolean
  stopped?: boolean
  disabled?: boolean
}
export interface AgentPost {
  session: string
  command?: string
  results?: AgentResult[]
  context?: unknown
  guide?: string
}

async function post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const r = await fetch(API_BASE + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal,
  })
  if (!r.ok) throw new Error(`${r.status}`)
  return r.json() as Promise<T>
}

/** Null when the server cannot be reached or the request was aborted. */
export const agentTurn = (body: AgentPost, signal?: AbortSignal): Promise<AgentReply | null> =>
  post<AgentReply>('/api/ai/agent/turn', body, signal).catch(() => null)

export const agentStop = (session: string): Promise<unknown> =>
  post('/api/ai/agent/stop', { session }).catch(() => null)
