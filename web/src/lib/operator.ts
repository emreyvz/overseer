// OVERSEER: AI Operator. A typed or spoken command goes to the operator agent on the server
// (lib/aiAgent.ts), which looks things up in the record itself and names UI actions to run here;
// every result goes back to it, so it can react to what really happened. Without a provider, or
// when it does not answer, a deterministic router handles the common commands. While it works, the
// screen border lights up (green = navigation/query, red = alarm/critical) and every step is
// written to a transparent transcript.
import { tr, locale } from './i18n'
import { trServer } from './serverText'
import { termName } from './glossary'
import { get, writable } from 'svelte/store'
import {
  mode, activeCam, cameras, stage, forensicSeed, zoneEditor, alertRules, watchlistOpen, operatorOpen,
  suggestionsOpen, spatialOpen, walkthroughAuto, storageScreen, commandOpen, investigateCase, alertsScreen, objectRegister,
  rosterInit, modules, toggleModule, detections, alerts, timeline, timelineOpen, petRegistry,
  povZoom, muted, frame, system, narrateOn, followOn, xrayOn, enhanceMode, selectedDetection,
  flashBanner, triggerGlitch, coverage, coverageScreen, blindSpots, grainScreen, grainStatus,
  divergences, dreamConsole, dreamStatus, bedrockQuery, bedrockResult, bedrockAsOf,
  probes, probeFrames, eardrumDrawer, listenPlacing, aiCenterOpen, conn, type Mode,
} from './stores'
import { setFogTask } from './fog'
import { runQuery as runBedrock } from './bedrock'
import type { DoriTask } from './types'
import { sendCommand } from './ws'
import { SIM } from './sim'
import { api } from './api'
import { annotate } from './annotations'
import { zones, delZone } from './zones'
import { recordFeedback } from './feedback'
import { aiStatus } from './ai'
import { sfx, toggleMute } from './audio'
import { agentStop, agentTurn, type AgentCall, type AgentPost, type AgentResult } from './aiAgent'

// A compact guide to the whole app, given to the assistant so it can answer "how do I…" and
// "what does X do" questions about ANY feature, not just run commands.
export const APP_GUIDE = `Overseer is a single-camera AI surveillance app. You are its operator assistant: you can DO things
(the actions) and also EXPLAIN how to use any part of the app. Key knowledge:
SCREENS (open by voice/text, a nav button, or a key): POV live view; Roster (people/vehicles seen,
filter by colour/type/height/BOLO); Forensic (appearance search by colour/type/plate/time); Watchlist;
Smart Suggestions (key G — proactive alert & zone recommendations you accept in one click); Spatial 3D
(key D — lift a frame into a 3D scene); Storage; Cases; Alerts board (all alerts across cameras);
Alert Rules; Zone editor (key Z); AI Center (key J: shift briefing, incidents, what the AI did on its
own and why).
HOW TO ADD AN ALERT: three ways — (1) open Smart Suggestions (G) and accept a proposed rule; (2) open
Alert Rules and add one; (3) just tell me, e.g. "alarm on loitering at the store" or "alarm if you see
a weapon" (a weapon turns on weapon detection which auto-alerts).
HOW TO MAKE A ZONE: press Z (or say "draw zone") to draw a line/area on the POV, or accept a zone
suggestion in Smart Suggestions (it proposes where to put it). Zones drive loitering/line-cross/
restricted alerts.
HOW TO WATCH SOMEONE/A PLATE: click a subject then ENROLL, or say "watch that person"/"watch plate 34ABC".
DETECTION & OVERLAYS: the left panel toggles every detector (person/vehicle/animal/weapon/motion/
tracking) and overlays (heatmap, tactical, foresight, tracklet), plus OCCLUSION X-RAY (keep tracking a
subject behind cover) and LIVE NARRATION (describe the scene aloud). Say "show the heatmap" etc.
EXPERIENTIAL: Follow-Cam (key F or the FOLLOW button on a locked target's card) keeps them centred;
Live Narration (key N) speaks what the camera sees; Occlusion X-ray shows subjects behind cover;
Enhance (key E or the ⊹ ENHANCE button) lets you drag a box on the frame to clarify that region.
SHORTCUTS: I operator, G suggestions, Z zone, W watchlist, A forensic, D spatial 3D, N narration,
F follow, E enhance, J AI Center, 1-9 switch camera, SPACE command palette.
AI AUTHORITY: the operator console settings (the gear) set how much the AI may do on its own (OBSERVE,
ASSIST, ACT), its hourly budget and whether it patrols the cameras.`

// ---- operator state (read by the border overlay + the console transcript) ------------------
export type BorderKind = 'nav' | 'alert'
export const operatorActive = writable<BorderKind | null>(null)
export const operatorBusy = writable(false)
export type LogKind = 'you' | 'step' | 'say' | 'ask' | 'error'
export type LogEntry = { t: number; text: string; kind: LogKind }
export const operatorLog = writable<LogEntry[]>([])

function olog(text: string, kind: LogKind = 'step') {
  operatorLog.update((l) => [...l.slice(-60), { t: Date.now(), text, kind }])
}

// ---- plan shape -------------------------------------------
// A step may name its result with `as`, and later steps may reference it in args as "$name"
// (data passing) — e.g. find a car `as:"car"`, then watch {subject:"$car"}. This is what lets the
// Operator run a real chain: "go to the street cam, if there's a car add it to the watchlist,
// name it, enhance its photo, tell me when it was last seen".
export type Step = { action: string; args?: Record<string, unknown>; as?: string }
export type Plan = { steps?: Step[]; say?: string; ask?: string; border?: BorderKind; disabled?: boolean }
// An action returns either a human summary string, or {say, value} where `value` is the data a
// later step consumes via `as` + "$ref". ok:false says that nothing was done, and why.
type ActionResult = string | { say?: string; value?: unknown; ok?: boolean } | void
const fail = (say: string) => ({ ok: false, say })

// ---- helpers -------------------------------------------------------------------------------
function findCam(q: string) {
  const list = get(cameras)
  const s = q.trim().toLowerCase()
  if (!s) return get(activeCam) ? list.find((c) => c.id === get(activeCam)) : undefined
  return (
    list.find((c) => c.name.toLowerCase() === s) ??
    list.find((c) => c.name.toLowerCase().includes(s)) ??
    list.find((c) => String(c.id) === s)
  )
}

// The camera an action is about: the named one, else the active one. A name that matches nothing is
// an error, never the active camera.
function camFor(q: unknown) {
  const s = q == null ? '' : String(q).trim()
  const cam = findCam(/^(active|current)$/i.test(s) ? '' : s)
  if (cam) return { cam }
  return { err: fail(s ? tr('no camera called {name}; there are: {cameras}', { name: s, cameras: get(cameras).map((c) => c.name).join(', ') }) : tr('no camera is active')) }
}

// Put a camera on screen. Its picture arrives seconds later, so questions about the live view wait
// for it (livePicture) instead of reading the previous camera's boxes.
let switchedAt = 0, onlineAt = 0, seenAt = 0
conn.subscribe((c) => { if (c === 'online') onlineAt = Date.now() })
detections.subscribe(() => { seenAt = Date.now() })
function goCam(cam: { id: string; name: string }) {
  if (cam.id !== get(activeCam) && !SIM) switchedAt = Date.now()
  stage.set('live'); mode.set('pov')
  activeCam.set(cam.id)
  if (!SIM) sendCommand(`connect:${cam.name}`)
}
async function livePicture(): Promise<boolean> {
  for (const end = Date.now() + 10_000; switchedAt && Date.now() < end;) {
    if (onlineAt >= switchedAt && seenAt > onlineAt) switchedAt = 0
    else await new Promise((r) => setTimeout(r, 150))
  }
  return !switchedAt
}

// A subject as find_subject returns it, or just its roster id.
type Subject = { id?: string; cls?: string; plate?: string | null; subject_uid?: number | null; last_ts?: number; name?: string }
async function subjectOf(v: unknown): Promise<Subject | undefined> {
  if (v && typeof v === 'object') return v as Subject
  const id = v == null ? '' : String(v).trim().toUpperCase()
  if (!id) return undefined
  const e = await api.rosterGet(id).catch(() => null)
  return e?.id ? { id: e.id, cls: e.cls, plate: e.plate, subject_uid: e.subject_uid ?? null, last_ts: e.last_ts, name: '' } : undefined
}

const MODES: Mode[] = ['pov', 'montage', 'topology', 'forensic', 'archive', 'case', 'roster', 'bedrock']

// ---- the action registry: the whole system's controllable surface -------------------------
// Each action drives real stores / API. Adding a capability here makes it available to both the
// deterministic router and the LLM planner. Returns a short human summary for the transcript.
type Action = (args: Record<string, unknown>) => Promise<ActionResult> | ActionResult
const S = (v: unknown, d = '') => (v == null ? d : String(v))
// an on/off argument; absent means on, and a model may well send "false" as text
const isOn = (v: unknown) => !(v === false || v === 0 || /^(false|off|no|0)$/i.test(S(v)))
// resolve "$name" args against the running chain's result bag (data passing between steps)
function resolveArgs(args: Record<string, unknown> | undefined, bag: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(args ?? {})) {
    out[k] = typeof v === 'string' && v.startsWith('$') ? bag[v.slice(1)] : v
  }
  return out
}

export const ACTIONS: Record<string, Action> = {
  open_screen: ({ name }) => {
    const n = S(name).toLowerCase()
    if (MODES.includes(n as Mode)) { stage.set('live'); mode.set(n as Mode); triggerGlitch(160); return tr('opened {n}', { n }) }
    const opener: Record<string, () => void> = {
      map: () => { stage.set('select') },
      watchlist: () => watchlistOpen.set(true),
      suggestions: () => suggestionsOpen.set(true),
      alerts: () => alertsScreen.set(true),
      storage: () => storageScreen.set(true),
      zones: () => { stage.set('live'); mode.set('pov'); zoneEditor.set(true) },
      rules: () => { stage.set('live'); alertRules.set(true) },
      assistant: () => operatorOpen.set(true),
      command: () => commandOpen.set(true),
      enroll: () => { stage.set('live'); mode.set('pov'); objectRegister.set(true) },
      ai_center: () => aiCenterOpen.set(true),
    }
    if (n === 'spatial') return ACTIONS.open_spatial({})
    if (opener[n]) { opener[n](); return tr('opened {n}', { n }) }
    return fail(tr('no such screen: {n}', { n }))
  },

  switch_camera: ({ name }) => {
    const cam = findCam(S(name))
    if (!cam || !S(name).trim()) return fail(tr('camera not found: {name}; there are: {cameras}', { name: S(name), cameras: get(cameras).map((c) => c.name).join(', ') }))
    goCam(cam)
    sfx('glitch'); flashBanner(`> ${cam.name}`, false, 900)
    return tr('switched to {name}', { name: cam.name })
  },

  // Multi-camera live wall (montage). It always shows every feed.
  side_by_side: () => {
    stage.set('live'); mode.set('montage'); triggerGlitch(180)
    return tr('live wall (all cameras)')
  },

  forensic_search: ({ query, time }) => {
    const q = S(query)
    if (!q) return fail(tr('nothing to search'))
    forensicSeed.set(time ? `${q} @${S(time)}` : q)
    stage.set('live'); mode.set('forensic')
    return tr('searching: {q}', { q })
  },

  find_watched: () => {
    stage.set('live'); mode.set('roster')
    rosterInit.set({ bolo: true })
    return tr('roster: red-flagged subjects')
  },

  // Drive the roster's detailed filters: class, colour, vehicle type, height, BOLO-only, text.
  filter_roster: ({ cls, color, subtype, height, watched, query }) => {
    stage.set('live'); mode.set('roster')
    rosterInit.set({
      cls: cls != null ? S(cls).toLowerCase() : undefined,
      color: color != null ? S(color).toLowerCase() : undefined,
      subtype: subtype != null ? S(subtype).toLowerCase() : undefined,
      height: height != null ? S(height).toLowerCase() : undefined,
      bolo: watched != null ? isOn(watched) : undefined,
      query: query != null ? S(query) : undefined,
    })
    const bits = [cls, color, subtype, height, watched != null && isOn(watched) ? 'watched' : ''].map((x) => S(x)).filter(Boolean)
    return tr('roster filtered{n}', { n: bits.length ? ': ' + bits.join(' ') : '' })
  },

  // Detailed forensic appearance search across the record (colour, type, make, height, time…).
  search_forensic: ({ kind, color, height, subtype, make, query, time }) => {
    const terms = [kind, color, height, subtype, make, query].map((x) => S(x)).filter(Boolean)
    const seed = terms.join(' ').trim()
    if (!seed && !time) return fail(tr('nothing to search'))
    forensicSeed.set(time ? `${seed} @${S(time)}` : seed)
    stage.set('live'); mode.set('forensic')
    return tr('forensic search: {seed}', { seed: seed || S(time) })
  },

  describe_scene: async ({ camera }) => {
    const { cam, err } = camFor(camera)
    if (!cam) return err
    if (cam.id === get(activeCam) && !(await livePicture())) return fail(tr('no picture from {name} yet', { name: cam.name }))
    const r = await api.aiDescribe(cam.id).catch(() => null)
    return r?.description || fail(r?.disabled ? tr('scene description needs a vision model') : tr('could not describe the scene'))
  },
  // Look at the live frame and answer a visual question (colour, object, what someone holds…) —
  // sends a snapshot to the vision model, for anything not in our structured data.
  ask_vision: async ({ question, camera }) => {
    const { cam, err } = camFor(camera)
    if (!cam) return err
    const q = S(question); if (!q) return fail(tr('what should I look for in the frame?'))
    if (cam.id === get(activeCam) && !(await livePicture())) return fail(tr('no picture from {name} yet', { name: cam.name }))
    const r = await api.aiVqa(cam.id, q).catch(() => null)
    return r?.answer || fail(r?.disabled ? tr('this needs a vision model configured (settings ⚙)') : tr('could not read the frame'))
  },

  create_case: async ({ name }) => {
    const c = await api.addCase(S(name, tr('CASE'))).catch(() => null)
    if (!c) return fail(tr('could not create the case'))
    investigateCase.set(c.id); stage.set('live'); mode.set('case')
    return tr('case created: {name}', { name: S(name, tr('CASE')) })
  },

  // Toggle ANY module/overlay by name (every checkbox in the panel): detection classes, the
  // environment/sky analysers, and the visual overlays (heatmap, tactical, foresight, tracklet).
  // "alarm on weapons" turns weapon detection on, which then auto-alerts on sight.
  set_module: ({ key, on }) => {
    const q = S(key).toLowerCase().trim()
    if (!q) return fail(tr('which module?'))
    const mods = get(modules)
    const m = mods.find((x) => x.key === q)
      || mods.find((x) => x.label.toLowerCase() === q)
      || (/(foresight|ghost|predict)/.test(q) ? mods.find((x) => x.key === 'ghosts') : undefined)
      || (/track/.test(q) ? mods.find((x) => x.key === 'track') : undefined)
      || (/(day.?night|night)/.test(q) ? mods.find((x) => x.key === 'daynight') : undefined)
      || mods.find((x) => x.key.includes(q) || x.label.toLowerCase().includes(q))
    if (!m) return fail(tr('no such module: {q}; there are: {mods}', { q, mods: mods.map((x) => x.key).join(', ') }))
    const want = isOn(on)
    if (m.on !== want) toggleModule(m.key)
    return `${m.label.toLowerCase()} ${want ? 'on' : 'off'}`
  },
  watch_plate: async ({ plate }) => {
    const p = S(plate).toUpperCase().replace(/\s+/g, '')
    if (!p) return fail(tr('no plate given'))
    if (!(await api.watchPlate(p, true).catch(() => null))) return fail(tr('could not add {p} to the watchlist', { p }))
    return tr('watching plate {p}: a re-read on any camera will alert', { p })
  },

  // Standing rule (e.g. "alarm if you see a weapon") — NOT an immediate alarm.
  create_alert_rule: async ({ text }) => {
    const r = await api.aiRule(S(text), true).catch(() => null)
    if (r?.created) return tr('alert rule created: {n}', { n: r.rule?.name ?? S(text) })
    return fail(r?.disabled ? tr('rule creation needs the AI configured') : tr('could not create the rule'))
  },

  // ---- queries: answer questions from live data (the app's core purpose) -------------------
  count: async ({ cls }) => {
    if (!(await livePicture())) return fail(tr('the camera has not sent a picture yet, so there is nothing to count'))
    const want = S(cls, 'person').toLowerCase()
    const live = get(detections).filter((d) => !d.coasting)
    const n = want === 'any'
      ? live.length
      : live.filter((d) => d.cls === want).length
    const camName = get(cameras).find((c) => c.id === get(activeCam))?.name ?? tr('the current camera')
    const noun = want === 'vehicle' ? (n === 1 ? 'vehicle' : 'vehicles')
      : want === 'person' ? (n === 1 ? 'person' : 'people') : (n === 1 ? 'object' : 'objects')
    return tr('{n} {noun} on {camName} right now', { n, noun, camName })
  },
  count_people: () => ACTIONS.count({ cls: 'person' }),
  count_vehicles: () => ACTIONS.count({ cls: 'vehicle' }),

  // how many un-acked alerts, optionally by severity
  count_alerts: ({ severity }) => {
    const sev = S(severity).toLowerCase()
    const list = get(alerts).filter((a) => !a.ack && (!sev || a.severity === sev))
    return tr('{list} {sev}alert{s} active', { list: list.length, sev: sev ? sev + ' ' : '', s: list.length === 1 ? '' : 's' })
  },

  // ---- subjects: find one, then act on it (data-passing chain) -----------------------------
  // Find the most recent roster subject matching cls (+ optional camera / colour). Returns the
  // subject as `value` so later steps can consume it via `as` + "$ref".
  find_subject: async ({ cls, camera, color }) => {
    const rows = await api.roster().catch(() => null)
    if (!rows) return fail(tr('the roster is unavailable'))
    const want = S(cls).toLowerCase()
    const cam = S(camera).toLowerCase()
    const col = S(color).toLowerCase()
    let cand = rows.filter((r) => !want || want === 'any' || r.cls === want)
    if (cam) cand = cand.filter((r) => (r.cam ?? '').toLowerCase().includes(cam) || (r.first_cam ?? '').toLowerCase().includes(cam))
    if (col) cand = cand.filter((r) => {
      const uc = (r.attrs?.upper_color ?? '').toLowerCase(), lc = (r.attrs?.lower_color ?? '').toLowerCase(), st = (r.attrs?.subtype ?? '').toLowerCase()
      return uc.includes(col) || col.includes(uc) && !!uc || lc.includes(col) || st.includes(col)
    })
    cand.sort((a, b) => (b.last_ts ?? 0) - (a.last_ts ?? 0))
    const hit = cand[0]
    if (!hit) return fail(tr('no {want}{n} found', { want: trServer(want || 'subject'), n: cam ? tr(' on {camera}', { camera }) : '' }))
    const label = `${trServer(hit.cls)}${hit.plate ? ' ' + hit.plate : ''}`
    return { say: tr('found a {label}', { label }), value: { id: hit.id, cls: hit.cls, plate: hit.plate, subject_uid: hit.subject_uid ?? null, last_ts: hit.last_ts, name: '' } }
  },
  // Add a found subject to the watchlist and optionally name it.
  watch_subject: async ({ subject, name }) => {
    const s = await subjectOf(subject)
    if (!s?.id) return fail(tr('no subject to add to the watchlist'))
    if (!(await api.watchRoster(s.id, true).catch(() => null))) return fail(tr('could not add the subject to the watchlist'))
    const nm = S(name)
    if (nm) { annotate(s.id, { alias: nm }); s.name = nm }
    return tr('added {nm} to the watchlist', { nm: nm || tr('the subject') })
  },
  // Super-resolution "clarify" of a subject's photo (uses the persistent subject if available).
  super_fuse: async ({ subject }) => {
    const s = await subjectOf(subject)
    if (!s?.id) return fail(tr('no subject to enhance'))
    const who = s.name || tr('the subject')
    if (s.subject_uid != null) {
      const r = await api.subjectReconstruct(s.subject_uid).catch(() => null)
      if (r) return tr('enhanced {who}\'s photo (super-fuse)', { who })
    }
    const r = await api.supercut(s.id).catch(() => null)
    return r?.url ? tr('built an enhanced supercut for {who}', { who }) : fail(tr('could not build a supercut for {who}', { who }))
  },
  // When was this subject last seen.
  last_seen: async ({ subject }) => {
    const s = await subjectOf(subject)
    if (!s?.last_ts) return fail(tr('no sighting on record for that subject'))
    const when = new Date(s.last_ts).toLocaleString(locale)
    return tr('{name} was last seen {when}', { name: s.name || tr('the subject'), when })
  },

  // ---- view control -------------------------------------------------------------------------
  zoom: ({ level, x, y }) => {
    const z = Math.max(1, Math.min(5, Number(level) || 2))
    povZoom.set({ zoom: z, x: Number(x) || 0, y: Number(y) || 0 })
    return z <= 1 ? tr('reset zoom') : tr('zoomed {z}×', { z })
  },
  reset_view: () => { povZoom.set({ zoom: 1, x: 0, y: 0 }); return tr('view reset') },
  next_camera: ({ dir }) => {
    const list = get(cameras); if (!list.length) return fail(tr('no cameras'))
    const i = Math.max(0, list.findIndex((c) => c.id === get(activeCam)))
    const cam = list[(i + (Number(dir) || 1) + list.length) % list.length]
    goCam(cam)
    return tr('switched to {name}', { name: cam.name })
  },
  go_home: () => { stage.set('select'); return tr('back to the map') },
  fullscreen: async ({ on }) => {
    const want = isOn(on)
    try {
      if (want && !document.fullscreenElement) await document.documentElement.requestFullscreen()
      else if (!want && document.fullscreenElement) await document.exitFullscreen()
    } catch { return fail(tr('the window refused; press F11')) }   // browsers want a recent key or click
    return want ? tr('fullscreen on') : tr('fullscreen off')
  },
  mute: ({ on }) => {
    const want = isOn(on)
    if (get(muted) !== want) toggleMute()
    return want ? 'muted' : 'unmuted'
  },

  // ---- alerts / analysis --------------------------------------------------------------------
  // `before` keeps an alert that arrived while the operator was being asked out of it.
  acknowledge_alerts: ({ before }) => {
    let n = 0
    const until = Number(before) || Infinity
    alerts.update((l) => l.map((a) => { if (a.ack || a.ts > until) return a; n++; return { ...a, ack: true } }))
    return tr('acknowledged {n} alert{s}', { n, s: n === 1 ? '' : 's' })
  },
  summarize: async () => {
    const ev = [
      ...get(alerts).slice(0, 20).map((a) => ({ type: a.type, cam: a.cam, label: a.summary })),
      ...get(timeline).slice(0, 20).map((e) => ({ type: e.type, cam: e.cam, label: e.label })),
    ]
    if (!ev.length) return tr('nothing to summarise yet')
    const r = await api.aiSummarize(ev).catch(() => null)
    return r?.summary || fail(r?.disabled ? tr('summaries need the AI configured') : tr('could not summarise'))
  },
  correlate_alerts: async () => {
    const al = get(alerts).slice(0, 20).map((a) => ({ ts: new Date(a.ts).toLocaleTimeString(), severity: a.severity, type: a.type, cam: a.cam, summary: a.summary }))
    if (!al.length) return tr('no alerts to correlate')
    const r = await api.aiCorrelate(al).catch(() => null)
    if (!r || r.disabled) return fail(r ? tr('correlation needs the AI configured') : tr('could not check the alerts'))
    if (r?.result?.incident) return `${r.result.title || tr('incident')}: ${r.result.assessment || ''}${r.result.action ? ` ${r.result.action}` : ''}`
    return r?.result?.assessment || (r.result ? tr('the alerts look independent') : fail(tr('could not check the alerts')))
  },

  // ---- status queries -----------------------------------------------------------------------
  camera_status: async ({ camera }) => {
    const { cam, err } = camFor(camera)
    if (!cam) return err
    const camName = cam.name
    // the live numbers only exist for the camera on screen
    if (cam.id !== get(activeCam)) return tr('{camName} is {health}; switch to it for live numbers', { camName, health: cam.health ?? tr('not on screen') })
    if (!(await livePicture())) return fail(tr('no picture from {camName} yet', { camName }))
    const f = get(frame)
    const live = get(detections).filter((d) => !d.coasting)
    const ppl = live.filter((d) => d.cls === 'person').length
    const veh = live.filter((d) => d.cls === 'vehicle').length
    return tr('{camName}: {fps} fps, brightness {brightness}, {ppl} people, {veh} vehicles right now', { camName, fps: f.fps.toFixed(0), brightness: Math.round(f.brightness), ppl, veh })
  },
  camera_dna: async ({ camera }) => {
    const { cam, err } = camFor(camera)
    if (!cam) return err
    const camName = cam.name
    const r = await api.cameraDna().catch(() => null)
    const c = r?.cameras?.find((x) => x.name === camName)
    if (!c) return fail(tr('no profile yet for {camName}', { camName }))
    const tags = (c.dna ?? []).join(', ') || tr('still learning')
    return tr('{camName}: {tags} (reputation {reputation}%)', { camName, tags, reputation: Math.round((c.reputation ?? 0) * 100) })
  },
  system_status: () => {
    const s = get(system)
    return tr('CPU {cpu}%, GPU {n}, RAM {ram}%, storage {storageGB} GB', { cpu: Math.round(s.cpu), n: s.gpu == null ? tr('N/A') : Math.round(s.gpu) + '%', ram: Math.round(s.ram), storageGB: s.storageGB.toFixed(1) })
  },
  storage_status: async () => {
    const r = await api.storage().catch(() => null)
    return r ? tr('{recordings} recordings, {sizeGB} GB used', { recordings: r.recordings, sizeGB: r.sizeGB.toFixed(2) }) : fail(tr('storage info unavailable'))
  },
  list_cameras: () => {
    const names = get(cameras).map((c) => c.name)
    return names.length ? tr('{names} cameras: {names2}', { names: names.length, names2: names.join(', ') }) : tr('no cameras')
  },
  offline_cameras: () => {
    const off = get(cameras).filter((c) => c.health === 'offline').map((c) => c.name)
    return off.length ? tr('offline: {off}', { off: off.join(', ') }) : tr('all cameras online')
  },
  busiest_camera: async ({ go }) => {
    const r = await api.cameraDna().catch(() => null)
    const cams = (r?.cameras ?? []) as Array<{ name?: string; person?: number; vehicle?: number }>
    if (!cams.length) return fail(tr('no activity data yet'))
    const top = [...cams].sort((a, b) => ((b.person ?? 0) + (b.vehicle ?? 0)) - ((a.person ?? 0) + (a.vehicle ?? 0)))[0]
    if (go != null && isOn(go)) {
      const c = get(cameras).find((x) => x.name === top.name)
      if (c) goCam(c)
    }
    return tr('busiest is {name} ({person} seen)', { name: top.name, person: (top.person ?? 0) + (top.vehicle ?? 0) })
  },
  pan: ({ dir }) => {
    const cur = get(povZoom); const d = S(dir).toLowerCase(); const step = 0.15
    let x = cur.x, y = cur.y
    if (/left|sol/.test(d)) x -= step; else if (/right|sağ/.test(d)) x += step
    else if (/up|yukar/.test(d)) y -= step; else if (/down|aşağ/.test(d)) y += step
    povZoom.set({ zoom: Math.max(1.4, cur.zoom), x: Math.max(-1, Math.min(1, x)), y: Math.max(-1, Math.min(1, y)) })
    return tr('panned {d}', { d: d || 'view' })
  },

  // ---- alerts: top / explain / advise / open a case -----------------------------------------
  latest_alert: () => {
    const a = get(alerts)[0]
    return a ? tr('latest: {severity} {type} at {cam}: {summary}', { severity: trServer(a.severity), type: trServer(a.type), cam: a.cam, summary: trServer(a.summary) }) : tr('no alerts')
  },
  explain_alert: async () => {
    const a = get(alerts)[0]; if (!a) return fail(tr('no alert to explain'))
    const r = await api.aiExplain({ type: a.type, summary: a.summary, cam: a.cam }).catch(() => null)
    return r?.explanation || fail(r?.disabled ? tr('explanations need the AI configured') : tr('could not explain that alert'))
  },
  advise_alert: async () => {
    const a = get(alerts)[0]; if (!a) return fail(tr('no alert to advise on'))
    const r = await api.aiAdvise({ type: a.type, summary: a.summary, cam: a.cam }).catch(() => null)
    return r?.action || fail(r?.disabled ? tr('advice needs the AI configured') : tr('no advice'))
  },
  case_from_alert: async () => {
    const a = get(alerts)[0]; if (!a) return fail(tr('no alert to open a case from'))
    const c = await api.caseFromAlert({ ts: String(a.ts), severity: a.severity, type: a.type, cam: a.cam, summary: a.summary }).catch(() => null)
    if (c?.id == null) return fail(tr('could not open a case'))
    investigateCase.set(c.id); stage.set('live'); mode.set('case')
    return tr('opened a case for {type}', { type: trServer(a.type) })
  },
  search_events: async ({ query }) => {
    const q = S(query); if (!q) return fail(tr('ask a question about recent events'))
    const ev = get(timeline).slice(0, 60).map((e) => ({ ts: new Date(e.ts).toLocaleTimeString(), type: e.type, cam: e.cam, label: e.label }))
    if (!ev.length) return tr('no events on the timeline yet')
    const r = await api.aiSearchEvents(q, ev).catch(() => null)
    return r?.result?.answer || fail(r?.disabled ? tr('semantic search needs the AI configured') : tr('could not search the events'))
  },

  // ---- roster stats ---------------------------------------------------------
  count_subjects: async ({ cls, color, subtype }) => {
    const rows = await api.roster().catch(() => null)
    if (!rows) return fail(tr('the roster is unavailable'))
    const c = S(cls).toLowerCase(), col = S(color).toLowerCase(), st = S(subtype).toLowerCase()
    const n = rows.filter((r) =>
      (!c || r.cls === c) &&
      (!col || (r.attrs?.upper_color ?? '').toLowerCase() === col) &&
      (!st || (r.attrs?.subtype ?? '').toLowerCase().includes(st))).length
    const desc = [col, st, c].filter(Boolean).join(' ') || 'subjects'
    return tr('{n} {desc} seen this session', { n, desc })
  },
  list_watched: async () => {
    const rows = await api.roster().catch(() => null)
    if (!rows) return fail(tr('the roster is unavailable'))
    const w = rows.filter((r) => r.watched)
    return w.length
      ? tr('{w} watched: {w2}', { w: w.length, w2: w.slice(0, 6).map((r) => (r.attrs?.upper_color ? trServer(r.attrs.upper_color) + ' ' : '') + trServer(r.cls)).join(', ') })
      : tr('no watched subjects')
  },

  // ---- zones ----------------------------------------------------------------
  clear_zones: () => {
    const zs = get(zones); const n = zs.length
    zs.forEach((z) => delZone(z.id))
    return n ? tr('cleared {n} zone{s}', { n, s: n === 1 ? '' : 's' }) : tr('no zones to clear')
  },

  // ---- forensic plate + stats + help ----------------------------------------
  find_plate: ({ plate }) => {
    const p = S(plate).toUpperCase().replace(/\s+/g, '')
    if (!p) return fail(tr('give a plate to search for'))
    forensicSeed.set(p); stage.set('live'); mode.set('forensic')
    return tr('searching for plate {p}', { p })
  },
  stats: async ({ period }) => {
    const nowMs = Date.now()
    const win = /week|hafta|7/.test(S(period)) ? 7 : 1
    const r = await api.stats((nowMs - win * 86400000) / 1000, nowMs / 1000).catch(() => null)
    if (!r) return fail(tr('stats unavailable'))
    const top = Object.entries(r).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => `${v} ${k.toLowerCase()}`)
    return top.length ? tr('last {win}d: {top}', { win, top: top.join(', ') }) : tr('no events in that window')
  },
  help: () => tr('I can switch/compare cameras, open any screen, search and filter the roster and forensics in detail, count people/vehicles/alerts, answer camera and system status, toggle any detector or overlay, create zones/rules/cases, watch plates or subjects, super-fuse a photo, brief you, and chain all of it together. Just say what you want.'),

  // ---- more alert / subject / panel control ----------------------------------
  // The alert the operator was asked about, when it is named; else the newest.
  mark_false: ({ uid, ts, type, cam }) => {
    const list = get(alerts)
    const a = uid ? list.find((x) => x.uid === uid)
      : type ? list.find((x) => x.type === type && x.cam === cam && x.ts >= (Number(ts) || 0))
      : list[0]
    if (!a) return fail(tr('no alert to mark'))
    recordFeedback(a.type, a.cam, 'false')
    alerts.update((l) => l.map((x) => (x === a ? { ...x, ack: true } : x)))
    return tr('marked "{type}" at {cam} as a false alarm', { type: trServer(a.type), cam: a.cam })
  },
  unwatch_subject: async ({ subject }) => {
    const s = await subjectOf(subject)
    if (!s?.id) return fail(tr('no subject to remove'))
    if (!(await api.watchRoster(s.id, false).catch(() => null))) return fail(tr('could not take the subject off the watchlist'))
    return tr('removed {name} from the watchlist', { name: s.name || tr('the subject') })
  },
  relationships: async ({ subject }) => {
    const s = await subjectOf(subject)
    if (!s?.id) return fail(tr('no subject given'))
    const r = await api.entityRelationships(s.id).catch(() => null)
    if (!r) return fail(tr('relationships are unavailable'))
    const a = r.associates ?? []
    return a.length
      ? tr('{a} associates; most often with a {cls}{n} ({count}×)', { a: a.length, cls: trServer(a[0].cls), n: a[0].plate ? ' ' + a[0].plate : '', count: a[0].count })
      : tr('no associates found for that subject')
  },
  alerts_here: ({ camera }) => {
    const { cam, err } = camFor(camera)
    if (!cam) return err
    const camName = cam.name
    const n = get(alerts).filter((x) => x.cam === camName && !x.ack).length
    return tr('{n} active alert{s} on {camName}', { n, s: n === 1 ? '' : 's', camName })
  },
  close_panels: () => {
    zoneEditor.set(false); alertRules.set(false); objectRegister.set(false); storageScreen.set(false)
    watchlistOpen.set(false); suggestionsOpen.set(false); alertsScreen.set(false); spatialOpen.set(null)
    aiCenterOpen.set(false); petRegistry.set(false); commandOpen.set(false); timelineOpen.set(false)
    dreamConsole.set(null); coverageScreen.set(false); grainScreen.set(false); eardrumDrawer.set(false)
    return tr('closed the open panels')
  },
  reconnect: () => {
    const c = get(cameras).find((x) => x.id === get(activeCam))
    if (!c) return fail(tr('no active camera'))
    if (!SIM) sendCommand(`connect:${c.name}`)
    return tr('reconnecting {name}', { name: c.name })
  },

  // ---- cases / objects / pets / spatial / timeline / plates ------------------
  open_case: async ({ id, name }) => {
    if (id != null || name) {
      const list = await api.cases().catch(() => null)
      if (!list) return fail(tr('the cases are unavailable'))
      const c = id != null ? list.find((x) => x.id === Number(id)) : list.find((x) => x.name.toLowerCase().includes(S(name).toLowerCase()))
      if (!c) return fail(tr('no case {n}', { n: id != null ? tr('with id {id}', { id: S(id) }) : tr('called {name}', { name: S(name) }) }))
      investigateCase.set(c.id); stage.set('live'); mode.set('case')
      return tr('opened case {name}', { name: trServer(c.name) })
    }
    stage.set('live'); mode.set('case'); return tr('opened cases')
  },
  list_cases: async () => {
    const list = await api.cases().catch(() => null)
    if (!list) return fail(tr('the cases are unavailable'))
    return list.length ? tr('{list} case{s}: {list2}', { list: list.length, s: list.length === 1 ? '' : 's', list2: list.slice(0, 6).map((c) => c.name).join(', ') }) : tr('no cases yet')
  },
  summarize_case: async ({ id }) => {
    const cid = id != null && !isNaN(Number(id)) ? Number(id) : get(investigateCase)
    if (cid == null) return fail(tr('open a case first, or tell me which one'))
    const d = await api.caseDetail(Number(cid)).catch(() => null)
    if (!d) return fail(tr('could not load that case'))
    if (d.aiSummary) return d.aiSummary
    const ev = (d.events ?? []).slice(0, 30).map((e) => ({ type: (e as { type?: string }).type ?? '?', cam: (e as { cam?: string }).cam ?? '', label: (e as { label?: string }).label }))
    const r = ev.length ? await api.aiSummarize(ev).catch(() => null) : null
    return r?.summary || tr('{name}: {n} events, {n2} subjects', { name: d.name, n: d.events?.length ?? 0, n2: d.subjects?.length ?? 0 })
  },
  alerts_with_clips: () => {
    const withClip = get(alerts).filter((a) => a.clip)
    stage.set('live'); alertsScreen.set(true)
    return withClip.length ? tr('{withClip} alert{s} have a replay clip', { withClip: withClip.length, s: withClip.length === 1 ? '' : 's' }) : tr('no alerts have a clip yet')
  },
  track_object: () => { stage.set('live'); mode.set('pov'); objectRegister.set(true); return tr('draw a box around the object to track') },
  find_pet: () => { stage.set('live'); mode.set('pov'); petRegistry.set(true); return tr('pet finder opened') },
  open_spatial: ({ camera }) => {
    const { cam, err } = camFor(camera)
    if (!cam) return err
    stage.set('live'); mode.set('pov'); spatialOpen.set(cam.id)
    return tr('3D scene of {name} opened', { name: cam.name })
  },
  timeline: ({ on }) => { timelineOpen.set(isOn(on)); return !isOn(on) ? tr('timeline hidden') : tr('timeline open') },
  list_plates: async () => {
    const r = await api.watchedPlates().catch(() => null)
    if (!r) return fail(tr('the plate list is unavailable'))
    const p = r.plates ?? []
    return p.length ? tr('watching {p} plate{s}: {p2}', { p: p.length, s: p.length === 1 ? '' : 's', p2: p.join(', ') }) : tr('no plates on the watchlist')
  },
  unwatch_plate: async ({ plate }) => {
    const p = S(plate).toUpperCase().replace(/\s+/g, '')
    if (!p) return fail(tr('which plate?'))
    if (!(await api.watchPlate(p, false).catch(() => null))) return fail(tr('could not take {p} off the watchlist', { p }))
    return tr('stopped watching {p}', { p })
  },

  // ---- camera analytics / locate / recap ------------------------------------
  list_zones: () => {
    const zs = get(zones)
    return zs.length ? tr('{zs} zone{s}: {zs2}', { zs: zs.length, s: zs.length === 1 ? '' : 's', zs2: zs.map((z) => z.name).join(', ') }) : tr('no zones drawn')
  },
  quietest_camera: async () => {
    const r = await api.cameraDna().catch(() => null)
    const cams = (r?.cameras ?? []).filter((c) => (c.frames ?? 0) > 20)
    if (!cams.length) return fail(tr('not enough data yet'))
    const q = [...cams].sort((a, b) => ((a.person ?? 0) + (a.vehicle ?? 0)) - ((b.person ?? 0) + (b.vehicle ?? 0)))[0]
    return tr('quietest is {name} ({person} seen)', { name: q.name, person: (q.person ?? 0) + (q.vehicle ?? 0) })
  },
  night_cameras: async () => {
    const r = await api.cameraDna().catch(() => null)
    if (!r) return fail(tr('camera profiles are unavailable'))
    const n = (r.cameras ?? []).filter((c) => (c.dna ?? []).some((t) => /night/.test(t))).map((c) => c.name)
    return n.length ? tr('night-dominant: {n}', { n: n.join(', ') }) : tr('no night-dominant cameras')
  },
  flagged_cameras: async () => {
    const r = await api.cameraDna().catch(() => null)
    if (!r) return fail(tr('camera profiles are unavailable'))
    const f = (r.cameras ?? []).filter((c) => (c.reputation ?? 1) < 0.4 && (c.frames ?? 0) > 30).map((c) => c.name)
    return f.length ? tr('low detection quality: {f}', { f: f.join(', ') }) : tr('all cameras look healthy')
  },
  where_seen: async ({ subject }) => {
    const s = await subjectOf(subject)
    if (!s?.id) return fail(tr('no subject given'))
    const e = await api.rosterGet(s.id).catch(() => null)
    const trailCams = (e?.trail ?? []).map((t) => (t as { cam?: string }).cam).filter(Boolean)
    const uniq = [...new Set([e?.first_cam, ...trailCams, e?.cam].filter(Boolean))]
    return uniq.length ? tr('seen on: {uniq}', { uniq: uniq.join(' → ') }) : tr('no camera trail recorded')
  },
  locate: async ({ subject }) => {
    const s = await subjectOf(subject)
    if (!s?.id) return fail(tr('no subject to locate'))
    const r = await api.findAcross(s.id).catch(() => null)
    const top = (r?.matches ?? []).slice().sort((a, b) => b.score - a.score)[0]
    if (!top) return fail(tr('couldn\'t locate {name} right now', { name: s.name || tr('the subject') }))
    const cam = get(cameras).find((c) => c.id === top.camId || c.name === top.cam)
    if (cam) goCam(cam)
    return tr('{name} is on {cam} ({score}% match)', { name: s.name || tr('the subject'), cam: top.cam, score: Math.round(top.score * 100) })
  },
  repeat_last: () => {
    const last = [...get(operatorLog)].reverse().find((e) => e.kind === 'say')
    return last ? last.text : tr('nothing to repeat')
  },

  // ---- experiential: narrate / follow-cam / occlusion x-ray ------------------
  narrate: ({ on }) => {
    const want = isOn(on)
    if (want) { stage.set('live'); mode.set('pov') }
    narrateOn.set(want)
    return want ? tr('live narration on — I will describe the scene aloud') : tr('narration off')
  },
  follow: ({ on }) => {
    const want = isOn(on)
    if (want && !get(selectedDetection)) return fail(tr('lock onto a target first, then I can follow it'))
    followOn.set(want)
    return want ? tr('follow-cam on') : tr('follow-cam off')
  },
  xray: ({ on }) => {
    const want = isOn(on)
    xrayOn.set(want)
    return tr('occlusion x-ray {n}', { n: want ? tr('on — subjects behind cover stay tracked') : 'off' })
  },
  // Social X-ray: draw each person's attention direction + who is interacting with whom.
  social_xray: ({ on }) => {
    const want = isOn(on)
    if (want) { stage.set('live'); mode.set('pov') }
    const m = get(modules).find((x) => x.key === 'social')
    if (m && m.on !== want) toggleModule('social')
    return want ? tr('social x-ray on — showing gaze and who is interacting') : tr('social x-ray off')
  },
  // Walkthrough: open the 3D view in live mode so you can move through the scene as it rebuilds.
  walkthrough: ({ camera }) => {
    const { cam, err } = camFor(camera)
    if (!cam) return err
    stage.set('live'); mode.set('pov'); walkthroughAuto.set(true); spatialOpen.set(cam.id)
    return tr('opening the 3D walkthrough: the scene keeps rebuilding; drag to move through it in 3D')
  },
  enhance: () => {
    stage.set('live'); mode.set('pov'); enhanceMode.set(true)
    return tr('draw a box on the frame and I will clarify that region')
  },

  // ── FOG OF WAR ────────────────────────────────────────────────────────────────────────────
  fog_of_war: ({ on }) => {
    const want = isOn(on)
    if (want) { stage.set('live'); mode.set('pov') }
    const m = get(modules).find((x) => x.key === 'unseen')
    if (m && m.on !== want) toggleModule('unseen')
    return want
      ? tr('fog of war on — everything this camera cannot see is now drawn as static')
      : tr('fog of war off')
  },
  coverage_report: () => {
    stage.set('live'); coverageScreen.set(true)
    const c = get(coverage)
    return c
      ? { say: tr('coverage is {percent}% of the observed ground at the {task} standard', { percent: Math.round(c.percent), task: termName(c.task) }),
          value: c.percent }
      : tr('opening the coverage report — building the observability field now')
  },
  coverage_task: ({ task }) => {
    const t = S(task).toLowerCase()
    const valid = ['detect', 'observe', 'recognise', 'recognize', 'identify']
    if (!valid.includes(t)) return fail(tr('pick one of: detect, observe, recognise, identify'))
    setFogTask((t === 'recognize' ? 'recognise' : t) as DoriTask)
    return tr('coverage is now measured against the {t} standard', { t })
  },
  blind_spots: () => {
    const spots = get(blindSpots).filter((s) => !s.dismissed && s.persistent)
    stage.set('live'); coverageScreen.set(true)
    if (!spots.length) return { say: tr('no persistent blind spots on this camera'), value: 0 }
    const worst = spots[0]
    return { say: tr('{spots} persistent blind spot{s}; the worst is {name}', { spots: spots.length, s: spots.length === 1 ? '' : 's', name: worst.name }),
             value: spots.length }
  },

  // ── GRAIN ─────────────────────────────────────────────────────────────────────────────────
  grain: ({ on }) => {
    const want = isOn(on)
    if (want) { stage.set('live'); mode.set('pov') }
    const m = get(modules).find((x) => x.key === 'grain')
    if (m && m.on !== want) toggleModule('grain')
    return want
      ? tr('grain on — showing the learned current of this place, and how ordinary each subject is')
      : tr('grain off')
  },
  who_is_odd: async () => {
    if (!(await livePicture())) return fail(tr('the camera has not sent a picture yet'))
    const odd = get(detections).filter((d) => d.conformity?.state === 'unusual')
    if (!odd.length) {
      const st = get(grainStatus)
      if (st && !st.mature) {
        return { say: tr('still learning this place — {maturity} percent of the way there', { maturity: Math.round(st.maturity * 100) }), value: 0 }
      }
      return { say: tr('nobody in view is moving unusually for this place'), value: 0 }
    }
    const worst = odd.reduce((a, b) => ((a.conformity!.p <= b.conformity!.p) ? a : b))
    selectedDetection.set(worst)
    return {
      say: tr('{odd} subject{s} moving unusually; {id} is at the {p} percentile — {why}', { odd: odd.length, s: odd.length === 1 ? '' : 's', id: worst.id, p: worst.conformity!.p.toFixed(1), why: worst.conformity!.why }),
      value: odd.length,
    }
  },
  grain_model: () => {
    stage.set('live'); grainScreen.set(true)
    const st = get(grainStatus)
    return st
      ? { say: tr('learned from {tracks} tracks over {days} days', { tracks: st.tracks, days: st.days }), value: st.tracks }
      : tr('opening the grain model')
  },

  // ── DREAMSTATE ────────────────────────────────────────────────────────────────────────────
  dreamstate: ({ on }) => {
    const want = isOn(on)
    if (want) { stage.set('live'); mode.set('pov') }
    const m = get(modules).find((x) => x.key === 'dream')
    if (m && m.on !== want) toggleModule('dream')
    return want
      ? tr('dreamstate on — I will mark anything that does not match what this place normally looks like at this hour')
      : tr('dreamstate off')
  },
  anything_odd: () => {
    const st = get(dreamStatus)
    const recent = get(divergences).filter((d) => Date.now() - d.ts < 3600_000)
    if (st && st.maturity < 1) {
      return { say: tr('still learning this hour — {maturity} percent of the way there, so I am not reporting yet', { maturity: Math.round(st.maturity * 100) }), value: 0 }
    }
    if (!recent.length) return { say: tr('nothing has diverged in the last hour; the scene is behaving'), value: 0 }
    const worst = recent.reduce((a, b) => (a.peak_sigma >= b.peak_sigma ? a : b))
    dreamConsole.set(worst.id)
    return {
      say: tr('{recent} divergence{s} in the last hour; the largest is {peak_sigma} sigma and looks like a {n}', { recent: recent.length, s: recent.length === 1 ? '' : 's', peak_sigma: worst.peak_sigma.toFixed(1), n: worst.triage === 'subject' ? tr('subject behaviour') : tr('scene change') }),
      value: recent.length,
    }
  },
  dream_console: () => { stage.set('live'); dreamConsole.set('live'); return tr('opening the dreamstate console') },
  dream_sensitivity: async ({ sigma }) => {
    const v = Math.max(3, Math.min(8, Number(sigma) || 5))
    const cam = get(activeCam)
    if (!cam) return fail(tr('no camera is active'))
    if (!SIM && !(await api.dreamThreshold(cam, v).catch(() => null))) return fail(tr('could not change the threshold'))
    return tr('divergence threshold set to {v} sigma', { v: v.toFixed(1) })
  },

  // ── BEDROCK ───────────────────────────────────────────────────────────────────────────────
  bedrock_query: async ({ text }) => {
    stage.set('live'); mode.set('bedrock')
    const question = S(text)
    if (!question) return tr('opening bedrock')
    if (SIM) return tr('asking bedrock: {question}', { question })
    try {
      const r = await api.aiBedrock(question)
      if (!r.query) return fail(r.say ?? tr('I could not turn that into a query I can run'))
      bedrockQuery.set(r.query)
      await runBedrock(r.query)
      const res = get(bedrockResult)
      return {
        ok: !!res,
        say: res ? tr('{entities} match{s} in the record', { entities: res.entities.length, s: res.entities.length === 1 ? '' : 'es' }) : tr('the query did not run'),
        value: res?.entities.length ?? 0,
      }
    } catch { return fail(tr('bedrock is unreachable')) }
  },
  bedrock_asof: async ({ when }) => {
    // belief-time travel: "what did we know last Tuesday"
    const ms = Number(when)
    bedrockAsOf.set(Number.isFinite(ms) && ms > 0 ? ms : null)
    stage.set('live'); mode.set('bedrock')
    await runBedrock()
    return ms > 0
      ? tr('showing what the system believed on {n}', { n: new Date(ms).toLocaleString(locale) })
      : tr('back to what the system believes now')
  },

  // ── EARDRUM ───────────────────────────────────────────────────────────────────────────────
  listen: ({ on }) => {
    const want = isOn(on)
    if (want) { stage.set('live'); mode.set('pov'); listenPlacing.set(true) }
    else listenPlacing.set(false)
    const m = get(modules).find((x) => x.key === 'listen')
    if (m && m.on !== want) toggleModule('listen')
    return want
      ? tr('listening mode on — drag a box on a textured, rigid surface and I will read its vibration')
      : tr('listening off')
  },
  probe_status: () => {
    const list = get(probes)
    if (!list.length) return { say: tr('no probes are placed on this camera'), value: 0 }
    const frames = get(probeFrames)
    const hot = list.filter((p) => (frames[String(p.id)]?.db ?? 0) >= 6)
    stage.set('live'); eardrumDrawer.set(true)
    if (!hot.length) return { say: tr('{list} probes, all within their baseline', { list: list.length }), value: 0 }
    const worst = hot.reduce((a, b) =>
      ((frames[String(a.id)]?.db ?? 0) >= (frames[String(b.id)]?.db ?? 0) ? a : b))
    const f = frames[String(worst.id)]
    const peak = f?.peaks?.[0]
    return {
      say: tr('{name} is {n} dB above its baseline{n2}', { name: worst.name, n: f?.db.toFixed(1), n2: peak ? tr(', strongest at {hz} hertz', { hz: peak.hz.toFixed(1) }) : '' }),
      value: hot.length,
    }
  },
  set_baseline: async () => {
    const list = get(probes).filter((p) => p.kind !== 'ref')
    if (!list.length) return fail(tr('place a probe first'))
    if (!SIM) {
      const saved = await Promise.all(list.map((p) => api.probeBaseline(p.id).then((x) => x.ok !== false).catch(() => false)))
      const n = saved.filter(Boolean).length
      if (n < list.length) return fail(tr('baseline frozen for {n} of {list} probes', { n, list: list.length }))
    }
    return tr('baseline frozen for {list} probe{s}', { list: list.length, s: list.length === 1 ? '' : 's' })
  },

  say: ({ text }) => S(text),
}

// ---- deterministic router: instant, no LLM round-trip for the common commands --------------
// Returns a Plan when it confidently understands the command, else null (fall back to the LLM).
const SCREEN_WORDS: Array<[RegExp, string]> = [
  [/roster|künye|kişiler|personel/i, 'roster'],
  [/forensic|forensik|adli/i, 'forensic'],
  [/watchlist|izleme listesi|takip listesi|bolo/i, 'watchlist'],
  [/(smart )?(alert|zone)? ?(öneri|suggestion|suggest)/i, 'suggestions'],
  [/3 ?d|spatial|üç boyut/i, 'spatial'],
  [/storage|depolama|kayıtlar/i, 'storage'],
  [/(yan ?yana|side ?by ?side|montage|live ?wall|duvar)/i, 'montage'],
  [/(harita|\bmap\b|topology|topoloji)/i, 'topology'],
  [/(archive|arşiv)/i, 'archive'],
  [/(\bcase\b|vaka|dava)/i, 'case'],
  [/(zone|bölge).*(çiz|ekle|oluştur|draw|add)|(çiz|draw).*(zone|bölge)/i, 'zones'],
  [/(alert|alarm)? ?(kural|rule)/i, 'rules'],
]

export function routeCommand(raw: string): Plan | null {
  const text = raw.trim()
  const low = text.toLowerCase()
  if (!text) return null

  // "X kamerasına geç" / "switch to X (camera)" / "go to camera X"
  const camMatch =
    low.match(/(?:switch|go|geç|git|aç|open)\s*(?:to\s*)?(?:the\s*)?(?:camera\s*|cam\s*)?["“]?([\w\s-]+?)["”]?\s*(?:camera|cam|kameras[ıi]na|kameras[ıi]|kameraya)?\s*(?:geç|git|switch|aç)?\.?$/i)
  const camMatch2 = low.match(/["“]?([\w\s-]+?)["”]?\s*kameras[ıi]na\s*geç/i)
  if (/kamera|camera|\bcam\b/.test(low) && (camMatch2 || camMatch)) {
    const name = (camMatch2?.[1] || camMatch?.[1] || '').trim()
    if (name && findCam(name)) return { steps: [{ action: 'switch_camera', args: { name } }], border: 'nav' }
  }

  // side-by-side / live wall
  if (/(yan ?yana|side ?by ?side|live ?wall)/i.test(low)) {
    return { steps: [{ action: 'side_by_side', args: {} }], border: 'nav' }
  }

  // enable/disable a detector; "alarm on / if you see a weapon" turns weapon detection on
  const MODS: Array<[RegExp, string]> = [
    [/silah|weapon|gun|knife|bıçak/i, 'weapon'],
    [/insan|kişi|person|people|pedestrian/i, 'person'],
    [/araç|araba|vehicle|\bcar\b/i, 'vehicle'],
    [/hayvan|animal/i, 'animal'],
    [/hareket|motion/i, 'motion'],
  ]
  if (/(tespit|detection|algıla|modül|module|dedekt)/i.test(low) ||
      /(silah|weapon|gun).*(alarm|gör|see|tetikle|trigger)|(alarm|gör|see).*(silah|weapon|gun)/i.test(low)) {
    for (const [re, key] of MODS) {
      if (re.test(low)) {
        const on = !/(kapat|disable|\boff\b|durdur|stop)/i.test(low)
        return { steps: [{ action: 'set_module', args: { key, on } }], border: key === 'weapon' ? 'alert' : 'nav' }
      }
    }
  }
  // show / hide any overlay or analyser by name
  if (/(show|hide|göster|gizle|enable|disable|toggle|\baç|kapat)/i.test(low)) {
    const OV: Array<[RegExp, string]> = [
      [/heat ?map|ısı ?harita/i, 'heatmap'], [/tactical|taktik|god ?view|radar/i, 'tactical'],
      [/foresight|öngörü|ghost|predict/i, 'ghosts'], [/tracklet|iz(ler)?/i, 'tracklet'],
      [/day.?night|gündüz|gece/i, 'daynight'], [/weather|hava durumu/i, 'weather'],
    ]
    for (const [re, key] of OV) {
      if (re.test(low)) {
        const on = !/(hide|gizle|kapat|disable|\boff\b|kaldır)/i.test(low)
        return { steps: [{ action: 'set_module', args: { key, on } }], border: 'nav' }
      }
    }
  }

  // "describe the scene" / "sahneyi anlat"
  if (/(sahneyi anlat|anlat|describe (the )?scene|ne görüyorsun|what do you see)/i.test(low)) {
    return { steps: [{ action: 'describe_scene', args: {} }], border: 'nav' }
  }

  // red-flagged roster
  if (/(kırmızı|red[- ]?flag|watched|bolo|tehlikeli)/i.test(low) && /(roster|kişi|subject|people|person)/i.test(low)) {
    return { steps: [{ action: 'open_screen', args: { name: 'roster' } }, { action: 'find_watched', args: {} }], border: 'nav' }
  }

  // "open X screen" / "X ekranını aç" — needs an open verb OR the word "ekran/screen"
  const wantsOpen = /(\baç|open|göster|show|ekran|screen|geçiş)/i.test(low)
  if (wantsOpen) {
    for (const [re, screen] of SCREEN_WORDS) {
      if (re.test(low)) {
        if (screen === 'montage') return { steps: [{ action: 'side_by_side', args: {} }], border: 'nav' }
        return { steps: [{ action: 'open_screen', args: { name: screen } }], border: 'nav' }
      }
    }
  }

  // query: "how many people/cars (on camera X)?" / "kaç insan/araba var (X kamerasında)?"
  if (/(kaç|how many|how much)/i.test(low) && /(insan|kişi|kisi|adam|people|person|pedestrian|araç|araba|arac|\bcars?\b|vehicles?|alarm|alert)/i.test(low)) {
    const cls = /(araç|araba|arac|\bcars?\b|vehicles?)/i.test(low) ? 'vehicle' : /(alarm|alert)/i.test(low) ? 'alert' : 'person'
    const steps: Step[] = []
    const cm = low.match(/([\wçğıöşü-]+)\s*kameras[ıi]nda/i) || low.match(/\bon (?:the )?(.+?)(?:\s+camera)?\s*\??$/i)
    const camName = (cm?.[1] || cm?.[2] || '').trim()
    if (camName && findCam(camName)) steps.push({ action: 'switch_camera', args: { name: camName } })
    steps.push(cls === 'alert' ? { action: 'count_alerts', args: {} } : { action: 'count', args: { cls } })
    return { steps, border: 'nav' }
  }

  // quick view / system verbs
  if (/(zoom out|uzaklaş|reset (zoom|view)|görünümü sıfırla)/i.test(low)) return { steps: [{ action: 'reset_view', args: {} }], border: 'nav' }
  if (/(zoom|yakınlaş|büyüt)/i.test(low)) { const m = low.match(/(\d)/); return { steps: [{ action: 'zoom', args: { level: m ? Number(m[1]) : 2.5 } }], border: 'nav' } }
  if (/(next|sonraki)\s*(camera|kamera)|sonraki kameraya/i.test(low)) return { steps: [{ action: 'next_camera', args: { dir: 1 } }], border: 'nav' }
  if (/(previous|önceki|prev)\s*(camera|kamera)|önceki kameraya/i.test(low)) return { steps: [{ action: 'next_camera', args: { dir: -1 } }], border: 'nav' }
  if (/(unmute|sesi aç)/i.test(low)) return { steps: [{ action: 'mute', args: { on: false } }], border: 'nav' }
  if (/(\bmute\b|sustur|sesi kapat)/i.test(low)) return { steps: [{ action: 'mute', args: { on: true } }], border: 'nav' }
  if (/(haritaya (dön|geç)|ana ekran|go home|to the map|back to (the )?map)/i.test(low)) return { steps: [{ action: 'go_home', args: {} }], border: 'nav' }
  if (/(özetle|brief(ing)?|summary|summarize|neler oldu|ne oldu|what happened|shift report)/i.test(low)) return { steps: [{ action: 'summarize', args: {} }], border: 'nav' }
  if (/(acknowledge|onayla|okundu işaretle|clear (the )?alerts|alarmları onayla)/i.test(low)) return { steps: [{ action: 'acknowledge_alerts', args: {} }], border: 'nav' }
  if (/(camera (status|health)|kamera durumu|nasıl (görünüyor|durumda))/i.test(low)) return { steps: [{ action: 'camera_status', args: {} }], border: 'nav' }
  if (/(system|sistem).*(status|durum|load|yük)|kaynak kullanım|cpu.*gpu/i.test(low)) return { steps: [{ action: 'system_status', args: {} }], border: 'nav' }
  if (/(offline|çevrimdışı|kapalı|down).*(camera|kamera)|(camera|kamera).*(offline|çevrimdışı)/i.test(low)) return { steps: [{ action: 'offline_cameras', args: {} }], border: 'nav' }
  if (/(which|list|hangi).*(camera|kamera)|kameraları listele|list all cameras/i.test(low)) return { steps: [{ action: 'list_cameras', args: {} }], border: 'nav' }
  if (/(busiest|en (yoğun|kalabalık)).*(camera|kamera)/i.test(low)) return { steps: [{ action: 'busiest_camera', args: {} }], border: 'nav' }
  if (/(latest|last|son|en son).*(alert|alarm)/i.test(low)) return { steps: [{ action: 'latest_alert', args: {} }], border: 'nav' }
  if (/(clear|remove).*(zone|bölge)|(zone|bölge).*(temizle|sil|kaldır)/i.test(low)) return { steps: [{ action: 'clear_zones', args: {} }], border: 'nav' }
  if (/(what can you do|ne yapabilirsin|neler yapabilirsin|\bhelp\b|yardım|komutlar)/i.test(low)) return { steps: [{ action: 'help', args: {} }], border: 'nav' }
  if (/(false alarm|yanlış alarm|mark.*false|hatalı alarm)/i.test(low)) return { steps: [{ action: 'mark_false', args: {} }], border: 'nav' }
  if (/(close|kapat|dismiss).*(panel|overlay|pencere)|panelleri kapat/i.test(low)) return { steps: [{ action: 'close_panels', args: {} }], border: 'nav' }
  if (/(reconnect|yeniden bağlan|tekrar bağlan)/i.test(low)) return { steps: [{ action: 'reconnect', args: {} }], border: 'nav' }
  if (/(list|hangi|which).*(case|vaka|dava)|vakaları listele/i.test(low)) return { steps: [{ action: 'list_cases', args: {} }], border: 'nav' }
  if (/(list|hangi|which).*(plate|plaka)|plakaları listele/i.test(low)) return { steps: [{ action: 'list_plates', args: {} }], border: 'nav' }
  if (/(track|takip).*(object|nesne|obje)|nesne takip/i.test(low)) return { steps: [{ action: 'track_object', args: {} }], border: 'nav' }
  if (/(find|bul).*(pet|evcil)|evcil hayvan/i.test(low)) return { steps: [{ action: 'find_pet', args: {} }], border: 'nav' }
  if (/(timeline|zaman çizelgesi|olay geçmişi)/i.test(low)) return { steps: [{ action: 'timeline', args: {} }], border: 'nav' }
  if (/(quietest|en (sakin|sessiz)).*(camera|kamera)/i.test(low)) return { steps: [{ action: 'quietest_camera', args: {} }], border: 'nav' }
  if (/(night|gece).*(camera|kamera)|karanlık kamera/i.test(low)) return { steps: [{ action: 'night_cameras', args: {} }], border: 'nav' }
  if (/(list|hangi|which).*(zone|bölge)|bölgeleri listele/i.test(low)) return { steps: [{ action: 'list_zones', args: {} }], border: 'nav' }
  if (/(repeat|tekrar( et| söyle)|ne demiştin)/i.test(low)) return { steps: [{ action: 'repeat_last', args: {} }], border: 'nav' }
  if (/(narrat|sesli anlat|canlı anlat|anlatmaya başla|start describing)/i.test(low)) return { steps: [{ action: 'narrate', args: { on: !/(kapat|stop|\boff\b|durdur|sustur)/i.test(low) } }], border: 'nav' }
  if (/(follow.?cam|takip et|takip kamerası|follow (the |that )?(target|subject|him|her|it|kişi))/i.test(low)) return { steps: [{ action: 'follow', args: { on: !/(kapat|stop|\boff\b|durdur|bırak)/i.test(low) } }], border: 'nav' }
  if (/(x.?ray|röntgen|thru cover|behind cover|arkasını gör|occlusion)/i.test(low)) return { steps: [{ action: 'xray', args: { on: !/(kapat|\boff\b|disable|gizle)/i.test(low) } }], border: 'nav' }
  if (/(social x.?ray|sosyal|gaze|attention|who.*(talking|interact)|kim.*(konuş|etkileş)|bakış)/i.test(low)) return { steps: [{ action: 'social_xray', args: { on: !/(kapat|\boff\b|disable|gizle)/i.test(low) } }], border: 'nav' }
  // FOG OF WAR — "what can't you see", "kör nokta", "coverage"
  if (/(blind ?spot|kör nokta|göremediğ|what.*(can.?t|cannot).*see|neyi göremiyor)/i.test(low)) return { steps: [{ action: 'blind_spots' }], border: 'nav' }
  if (/(coverage|kapsama|kaç.*yüzde.*gör|how much.*see)/i.test(low)) return { steps: [{ action: 'coverage_report' }], border: 'nav' }
  if (/(fog of war|savaş sisi|sis(i)? (aç|kapat)|unseen)/i.test(low)) return { steps: [{ action: 'fog_of_war', args: { on: !/(kapat|\boff\b|disable|gizle)/i.test(low) } }], border: 'nav' }
  // GRAIN — "who is behaving oddly", "normal nedir burada"
  if (/(who.*(odd|unusual|strange|weird|out of place)|kim.*(tuhaf|garip|anormal|sıra ?dışı))/i.test(low)) return { steps: [{ action: 'who_is_odd' }], border: 'nav' }
  if (/(grain model|learned (normal|pattern)|öğrenilen|normal nedir|akış deseni)/i.test(low)) return { steps: [{ action: 'grain_model' }], border: 'nav' }
  if (/(grain|doku|davranış deseni|behaviou?ral (grain|field))/i.test(low)) return { steps: [{ action: 'grain', args: { on: !/(kapat|\boff\b|disable|gizle)/i.test(low) } }], border: 'nav' }
  // DREAMSTATE — "is anything off", "her şey normal mi"
  if (/(anything (odd|off|unusual|wrong)|her ?şey normal|bir ?şey var mı|divergence|sapma)/i.test(low)) return { steps: [{ action: 'anything_odd' }], border: 'nav' }
  if (/(dream ?state|rüya|beklenti modeli|expectation model)/i.test(low)) return { steps: [{ action: 'dreamstate', args: { on: !/(kapat|\boff\b|disable|gizle)/i.test(low) } }], border: 'nav' }
  // BEDROCK — questions about the PAST go to the fact store, not to live detections
  if (/(has .*(been here|come here) before|daha önce (geldi|burada)|ever been here|kaç kez geldi)/i.test(low)) return { steps: [{ action: 'bedrock_query', args: { text }  }], border: 'nav' }
  if (/(bedrock|kayıt defteri|fact store|what did we (know|believe))/i.test(low)) return { steps: [{ action: 'bedrock_query', args: { text }  }], border: 'nav' }
  // EARDRUM — "listen to that", "titreşim"
  if (/(vibration|titreşim|probe status|makine sesi|machine (sound|health))/i.test(low)) return { steps: [{ action: 'probe_status' }], border: 'nav' }
  if (/(eardrum|listen|dinle|kulak)/i.test(low)) return { steps: [{ action: 'listen', args: { on: !/(kapat|off|disable|dur)/i.test(low) } }], border: 'nav' }
  if (/(walkthrough|walk.?through|chronoscape|zaman yolcul|3d.*(gez|dolaş|walk|yürü)|içinde (gez|dolaş))/i.test(low)) return { steps: [{ action: 'walkthrough', args: {} }], border: 'nav' }
  if (/(enhance|netleştir|yakınlaş.*netleş|clarify|zoom.*enhance|büyüt.*netleş)/i.test(low)) return { steps: [{ action: 'enhance', args: {} }], border: 'nav' }
  if (/(plaka|plate)\s*[:#]?\s*([a-z0-9]{4,})/i.test(low)) { const m = low.match(/(plaka|plate)\s*[:#]?\s*([a-z0-9\s]{4,})/i); return { steps: [{ action: 'find_plate', args: { plate: m?.[2] ?? '' } }], border: 'nav' } }

  // "search/find <q>" / "<q> ara/bul"
  const sm = low.match(/(?:forensic\s*)?(?:search|find|ara|bul|aratt?[ıi]r)\b[:\s]+(.{2,})/i) ||
             low.match(/^(.{2,}?)\s+(?:ara|bul)\.?$/i)
  if (sm && sm[1]) return { steps: [{ action: 'forensic_search', args: { query: sm[1].trim() } }], border: 'nav' }

  return null
}

// Does a plan change what's on screen (navigation), or is it just an answer/query? The console
// keeps answers in the full panel and only docks to the companion for navigation.
export function planNavigates(plan: Plan): boolean {
  return (plan.steps ?? []).some((s) => !ANSWER_ACTIONS.has(s.action))
}

// ---- executor ------------------------------------------------------------------------------
// Actions whose return value is an ANSWER to the operator (spoken + shown as a reply), not just a
// step log. The last such answer in a chain becomes the plan's spoken reply.
const ANSWER_ACTIONS = new Set(['count', 'count_people', 'count_vehicles', 'count_alerts', 'describe_scene', 'ask_vision',
  'last_seen', 'find_subject', 'watch_subject', 'super_fuse', 'unwatch_subject',
  'camera_status', 'camera_dna', 'summarize', 'correlate_alerts', 'system_status', 'storage_status',
  'list_cameras', 'offline_cameras', 'busiest_camera', 'latest_alert', 'explain_alert', 'advise_alert',
  'search_events', 'count_subjects', 'list_watched', 'stats', 'help', 'relationships', 'alerts_here',
  'list_cases', 'list_plates', 'list_zones', 'quietest_camera', 'night_cameras', 'flagged_cameras',
  'where_seen', 'repeat_last', 'summarize_case', 'alerts_with_clips', 'say'])

// Light the border while it drives. It lingers a beat so a fast chain still registers visually.
let borderTimer: ReturnType<typeof setTimeout> | undefined
function border(kind: BorderKind | null) {
  clearTimeout(borderTimer)
  if (kind) operatorActive.set(kind)
  else borderTimer = setTimeout(() => operatorActive.set(null), 900)
}

type Outcome = { ok: boolean; text: string; value?: unknown }
async function runAction(action: string, args: Record<string, unknown>): Promise<Outcome> {
  if (!Object.hasOwn(ACTIONS, action)) return { ok: false, text: tr('unknown action: {action}', { action }) }
  try {
    const r = await ACTIONS[action](args)
    if (!r || typeof r === 'string') return { ok: true, text: r || tr('done') }
    return { ok: r.ok !== false, text: r.say ?? '', value: r.value }
  } catch (e) {
    return { ok: false, text: tr('{action} failed: {message}', { action, message: e instanceof Error ? e.message : String(e) }) }
  }
}

export async function runPlan(plan: Plan): Promise<void> {
  if (plan.ask) { olog(plan.ask, 'ask'); return }
  const steps = plan.steps ?? []
  if (!steps.length && plan.say) { olog(plan.say, 'say'); return }
  operatorBusy.set(true)
  border(plan.border ?? 'nav')
  let lastAnswer = ''
  const bag: Record<string, unknown> = {}   // results of prior steps, for "$ref" data passing
  try {
    for (const step of steps) {
      if (stopping) { olog('stopped'); return }
      const r = await runAction(step.action, resolveArgs(step.args, bag))
      if (step.as && r.value !== undefined) bag[step.as] = r.value
      const isAnswer = ANSWER_ACTIONS.has(step.action)
      if (r.text) { olog(r.text, isAnswer ? 'say' : r.ok ? 'step' : 'error'); if (isAnswer || !r.ok) lastAnswer = r.text }
    }
    // The ACTUAL outcome (an answer/verify action's result) wins over the LLM's optimistic "Done"
    // confirmation, so we never say "added to the watchlist" when the subject wasn't found.
    if (lastAnswer) plan.say = lastAnswer            // already logged in the loop
    else if (plan.say) olog(plan.say, 'say')
  } finally {
    stopping = false
    border(null)
    operatorBusy.set(false)
  }
}

// ---- the agent loop --------------------------------------------------------------------------
// A question that waits for the operator's yes. `local` is set when it came from the local router.
export type Confirm = { id: string; question: string; local?: Plan }
export const operatorConfirm = writable<Confirm | null>(null)

const newSession = () => `op_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
let session = newSession()      // one conversation per app load, until NEW
let stopping = false
let inFlight: AbortController | null = null

/** End the running command after its current step. */
export function stopOperator() {
  if (!get(operatorBusy) || stopping) return
  stopping = true
  agentStop(session)
  inFlight?.abort()
}

/** Forget the conversation and clear the transcript. */
export function newConversation() {
  stopOperator()
  session = newSession()
  operatorConfirm.set(null)
  operatorLog.set([])
}

// What is on screen right now. Sent with every post, so the server's tools know it too.
function liveContext() {
  const list = get(alerts)
  const brief = (a: (typeof list)[number]) =>
    ({ uid: a.uid, ts: a.ts, severity: a.severity, type: a.type, cam: a.cam, summary: a.summary, ack: a.ack })
  const target = get(selectedDetection)
  return {
    active_camera: get(cameras).find((c) => c.id === get(activeCam))?.name ?? null,
    mode: get(stage) === 'select' ? 'camera map' : get(mode),
    modules: get(modules).filter((m) => m.on).map((m) => m.key),
    zones: get(zones).slice(0, 30).map((z) => ({ name: z.name, kind: z.kind, camera: get(cameras).find((c) => c.id === z.cam)?.name ?? z.cam })),
    alerts: list.slice(0, 60).map(brief),
    latest_alert: list[0] ? brief(list[0]) : null,
    selected: target ? { id: target.id, cls: target.cls } : null,
  }
}

const smallValue = (v: unknown) => {
  try { return v !== undefined && JSON.stringify(v).length <= 1500 ? v : undefined } catch { return undefined }
}

// Run one command to its end: post, run the actions that come back, post their results, repeat.
async function drive(first: Pick<AgentPost, 'command' | 'results'>, onNavigate?: () => void): Promise<Plan> {
  const steps: Step[] = []
  const mine = session
  const log = (text: string, kind: LogKind = 'step') => { if (mine === session) olog(text, kind) }
  let body = first
  stopping = false
  operatorBusy.set(true)
  try {
    for (let round = 0; round < 40; round++) {
      inFlight = new AbortController()
      const r = await agentTurn({ session: mine, guide: APP_GUIDE, context: liveContext(), ...body }, inFlight.signal)
      if (stopping || r?.stopped) { log('stopped'); return { steps } }
      if (r?.disabled || !r || (r.failed && !r.say)) {
        if (first.command && !steps.length) return await driveLocally(first.command, !!r?.disabled)
        const say = tr('the AI did not answer')
        log(say, 'error')
        return { steps, say }
      }
      for (const t of r.trace ?? []) log(t)
      if (r.calls?.length) {
        const results: AgentResult[] = []
        for (const call of r.calls) {
          results.push(await runCall(call, steps, log, onNavigate))
          if (stopping) { log('stopped'); return { steps } }
        }
        body = { results }
        continue
      }
      if (r.confirm) {
        if (mine !== session) return { steps }
        operatorConfirm.set({ id: r.confirm.id, question: r.confirm.question })
        log(r.confirm.question, 'ask')
        return { steps, ask: r.confirm.question }
      }
      if (r.ask) log(r.ask, 'ask')
      else if (r.say) log(r.say, r.failed ? 'error' : 'say')
      return { steps, say: r.say, ask: r.ask }
    }
    return { steps }
  } finally {
    inFlight = null
    stopping = false
    border(null)
    operatorBusy.set(false)
  }
}

async function runCall(call: AgentCall, steps: Step[], log: (t: string, k?: LogKind) => void, onNavigate?: () => void): Promise<AgentResult> {
  const step: Step = { action: call.action, args: call.args ?? {} }
  border(call.action === 'create_alert_rule' || (call.action === 'set_module' && /weapon/i.test(S(step.args?.key))) ? 'alert' : 'nav')
  if (planNavigates({ steps: [step] })) onNavigate?.()
  const r = await runAction(step.action, step.args ?? {})
  steps.push(step)
  log(r.text || call.action.replace(/_/g, ' '), r.ok ? 'step' : 'error')
  return { id: call.id, ok: r.ok, text: r.text, value: smallValue(r.value) }
}

// The provider is configured but gave nothing: use the local router. It guesses from keywords, so
// here too nothing is deleted or silenced before the operator says yes.
const ASK_FIRST = new Set(['clear_zones', 'acknowledge_alerts', 'mark_false'])
async function driveLocally(cmd: string, disabled: boolean): Promise<Plan> {
  const plan = routeCommand(cmd)
  if (!plan) {
    olog(disabled ? tr('the AI Operator is switched off in the settings ⚙') : tr('the AI did not answer, and this is not a command I know without it'), 'error')
    return { disabled: true }
  }
  const risky = disabled ? undefined : plan.steps?.find((s) => ASK_FIRST.has(s.action))
  if (risky) {
    const question = tr('The AI is not answering. Run "{action}"?', { action: risky.action.replace(/_/g, ' ') })
    operatorConfirm.set({ id: 'local', question, local: plan })
    olog(question, 'ask')
    return { ask: question }
  }
  await runPlan(plan)
  return plan
}

/** The operator's answer to the pending question. */
export async function answerConfirm(yes: boolean, onNavigate?: () => void): Promise<Plan> {
  const c = get(operatorConfirm)
  if (!c || get(operatorBusy)) return {}
  operatorConfirm.set(null)
  olog(yes ? 'yes' : 'no', 'you')
  if (!c.local) return drive({ results: [{ id: c.id, ok: yes, text: yes ? 'yes' : 'no' }] }, onNavigate)
  if (!yes) { olog(tr('left as it was'), 'say'); return { say: tr('left as it was') } }
  await runPlan(c.local)
  return c.local
}

// ---- top-level entry ---------------------------------------------------------------------------
/** Carry out a command. `onNavigate` is called just before the screen changes. */
export async function operate(command: string, onNavigate?: () => void): Promise<Plan> {
  const cmd = command.trim()
  if (!cmd || get(operatorBusy)) return { say: '' }
  stopping = false
  const pending = get(operatorConfirm)
  if (pending?.local && /^\W*(yes|ok|okay|evet|tamam|no|hayır|hayir)\W*$/i.test(cmd)) return answerConfirm(!/no|hay/i.test(cmd), onNavigate)
  operatorConfirm.set(null)     // the server reads a typed yes or no itself
  olog(cmd, 'you')
  // With a provider the agent interprets EVERYTHING, so a stray keyword never fires the wrong
  // command. The deterministic router is only for when there is none, or it does not answer.
  if (get(aiStatus).enabled) return drive({ command: cmd }, onNavigate)
  const local = routeCommand(cmd)
  if (local) { await runPlan(local); return local }
  olog(tr('the AI Operator needs a provider configured (settings ⚙)'), 'error')
  return { disabled: true }
}
