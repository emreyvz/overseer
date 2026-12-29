// OVERSEER — the PERCEPTION suite's shared catalogue.
//
// The five engines were shipped with beautiful instrumentation and no way in: no visible entry
// point, no statement of what any of them is FOR, and readouts hidden underneath the rails. An
// operator could see the art and had no way to learn what it meant without asking.
//
// This file is the answer to "what is this and is it ready", in one place, in plain language.
// Every string here is written for someone seeing the feature for the first time.
import { tr, locale } from './i18n'
import { derived, get, writable, type Readable } from 'svelte/store'
import {
  bedrockAsOf, coverage, coverageScreen, dreamConsole, dreamStatus, eardrumDrawer, grainScreen,
  grainStatus, listenPlacing, mode, modules, probes, stage, toggleModule,
} from './stores'

export type Ready = 'ready' | 'learning' | 'setup' | 'off'

export interface Feature {
  key: string                 // MODULES key, or '' for Bedrock which is a mode
  name: string
  /** What the operator will SEE, and why they should care. No jargon, no metaphor. */
  what: string
  /** The single next thing to do once it is on. */
  next: string
  /** Where its detail screen lives, for the OPEN action. */
  open: () => void
  /** A function, not a string: the label has to name what will ACTUALLY happen, and for Eardrum
   *  that depends on whether any probes exist yet. A button that lies about its destination is
   *  how an operator ends up on a screen they did not know they could open. */
  openLabel: () => string
  accel: string               // the keyboard accelerator, shown but never required
}

export const FEATURES: Feature[] = [
  {
    key: 'unseen',
    name: tr('FOG OF WAR'),
    what: tr('Shades the ground this camera cannot usefully watch: hidden behind something, too far away to identify anyone, too dark to use, or where it keeps losing people. The ring tells you how much of the view you are actually covering.'),
    next: tr('Press the coverage ring to see each blind spot and what would fix it.'),
    open: () => coverageScreen.set(true),
    openLabel: () => tr('SEE EVERY BLIND SPOT'),
    accel: 'U',
  },
  {
    key: 'dream',
    name: tr('DREAMSTATE'),
    what: tr('Learns what this place normally looks like at this hour, then marks anything that does not match. It cannot tell you WHAT happened, only that something here is not usual.'),
    next: tr('Leave it on for a day. It stays blank until it has learned, and blank means calm.'),
    open: () => dreamConsole.set('live'),
    openLabel: () => tr('COMPARE NOW WITH WHAT IT REMEMBERS'),
    accel: 'M',
  },
  {
    key: 'grain',
    name: tr('GRAIN'),
    what: tr('Learns which way people normally move through here and draws it as a slow current. Each person gets a ring that stays quiet unless their movement is rare for this place. It never looks at what anyone looks like.'),
    next: tr('Needs a couple of weeks of traffic before it will judge anyone.'),
    open: () => grainScreen.set(true),
    openLabel: () => tr('SEE THE LEARNED MOVEMENT MODEL'),
    accel: 'H',
  },
  {
    key: 'listen',
    name: tr('EARDRUM'),
    what: tr('Reads vibration from movements too small to see in the picture, so a camera with no microphone can tell you a motor is running rough or something struck a surface, days before anyone would hear it.'),
    next: tr('Draw a box on a machine or a rail, then freeze a baseline while it is healthy.'),
    // With probes already placed there was NO route to the analysis except a shortcut you had to
    // already know, so the operator reported that the Eardrum UI simply did not open. The way in
    // now depends on what you have: place your first probe, or read the ones you have.
    open: () => { if (get(probes).length) eardrumDrawer.set(true); else listenPlacing.set(true) },
    openLabel: () => (get(probes).length ? tr('SEE WHAT THE PROBES HEAR') : tr('PLACE YOUR FIRST PROBE')),
    accel: 'L',
  },
  {
    key: '',
    name: tr('BEDROCK'),
    what: tr('Turns the past into something you can question. Ask what happened, who was near what, and what the system believed at the time rather than what it believes now.'),
    next: tr('Open it and press BUILD THE RECORD once to import the history you already have.'),
    open: () => { stage.set('live'); mode.set('bedrock') },
    openLabel: () => tr('ASK THE RECORD A QUESTION'),
    accel: 'B',
  },
]

/** Is a feature switched on right now? Bedrock is a mode, so it is never "on". */
export function isOn(key: string): boolean {
  if (!key) return false
  return !!get(modules).find((m) => m.key === key)?.on
}

export function toggle(key: string) {
  if (key) toggleModule(key)
}

/** Readiness, plus the one line that explains the state. This is what stops an operator
 *  concluding a feature is broken when it is simply still learning. */
export const readiness: Readable<Record<string, { state: Ready; note: string }>> = derived(
  [modules, coverage, dreamStatus, grainStatus, probes],
  ([$modules, $coverage, $dream, $grain, $probes]) => {
    const on = (k: string) => !!$modules.find((m) => m.key === k)?.on
    const out: Record<string, { state: Ready; note: string }> = {}

    out.unseen = !on('unseen')
      ? { state: 'off', note: tr('Off') }
      : $coverage
        ? { state: 'ready', note: tr('Covering {percent}% of the ground it can see', { percent: Math.round($coverage.percent) }) }
        : { state: 'learning', note: tr('Working out the shape of the scene') }

    out.dream = !on('dream')
      ? { state: 'off', note: tr('Off') }
      : !$dream
        ? { state: 'learning', note: tr('Starting up') }
        : $dream.maturity >= 1
          ? { state: 'ready', note: tr('Has learned this hour and is watching') }
          : { state: 'learning', note: tr('Learning this hour, {maturity}% of the way', { maturity: Math.round($dream.maturity * 100) }) }

    out.grain = !on('grain')
      ? { state: 'off', note: tr('Off') }
      : !$grain
        ? { state: 'learning', note: tr('Starting up') }
        : $grain.mature
          ? { state: 'ready', note: tr('Learned from {tracks} journeys', { tracks: $grain.tracks.toLocaleString(locale) }) }
          : { state: 'learning', note: tr('Watching how people move, {maturity}% of the way', { maturity: Math.round($grain.maturity * 100) }) }

    out.listen = !on('listen')
      ? { state: 'off', note: tr('Off') }
      : $probes.length
        ? { state: 'ready', note: tr('Listening at {probes} point{s}', { probes: $probes.length, s: $probes.length === 1 ? '' : 's' }) }
        : { state: 'setup', note: tr('Nothing is listening yet') }

    out[''] = { state: 'ready', note: tr('Ask the record a question') }
    return out
  },
)

export const READY_LABEL: Record<Ready, string> = {
  ready: tr('READY'), learning: tr('LEARNING'), setup: tr('NEEDS SETUP'), off: tr('OFF'),
}

// ── first-run coaching ──────────────────────────────────────────────────────────────────────
// Shown once, next to the thing it explains, then never again. The alternative is an operator
// staring at a beautiful overlay with no idea what it is telling them, which is exactly what
// happened.

const SEEN_KEY = 'overseer.perception.coached'

function seenSet(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) || '[]')) } catch { return new Set() }
}

export const coached = writable<Set<string>>(seenSet())

export function hasCoached(id: string): boolean {
  return get(coached).has(id)
}

export function markCoached(id: string) {
  const s = new Set(get(coached))
  s.add(id)
  coached.set(s)
  try { localStorage.setItem(SEEN_KEY, JSON.stringify([...s])) } catch { /* private mode */ }
}

export function resetCoaching() {
  coached.set(new Set())
  try { localStorage.removeItem(SEEN_KEY) } catch { /* ignore */ }
}

/** The card shown the first time each overlay appears: what you are looking at, and what to do. */
export const COACH: Record<string, { title: string; body: string; tip?: string }> = {
  unseen: {
    title: tr('THIS IS WHAT THE CAMERA CANNOT SEE'),
    body: tr('Anything covered in static is ground you are not really watching: behind an object, too far to make anyone out, too dark, or a spot where people keep disappearing from tracking. Clean picture means you can see it properly.'),
    tip: tr('The lines across the view are distances. Past each one, a person is too few pixels for the task named on it.'),
  },
  dream: {
    title: tr('AN EMPTY SCREEN IS THE GOOD NEWS'),
    body: tr('This draws nothing while the scene matches what it has learned about this hour. When something appears, changes or vanishes in a way this place does not normally do, that patch gets a red hatch and a number saying how unusual it is.'),
    tip: tr('It does not know WHAT it found. Open the comparison to see the remembered scene beside the live one.'),
  },
  grain: {
    title: tr('THE FAINT STREAKS ARE THE USUAL FLOW'),
    body: tr('Each streak points the way people normally walk in that spot, and the brighter it is the more consistent they are. Scattered, still specks mean the model has not seen that area enough to have an opinion.'),
    tip: tr('The ring on each person is how ordinary their movement is here. Quiet grey is normal; you are meant to ignore it.'),
  },
  listen: {
    title: tr('YOU ARE PLACING A VIBRATION SENSOR'),
    body: tr('Draw a box on something solid and textured, like a machine housing, a rail or a bolt. Overseer measures how much that surface trembles by tracking movements far smaller than one pixel.'),
    tip: tr('The first box becomes the reference: put it somewhere that does NOT vibrate, so the camera’s own shake can be subtracted from everything else.'),
  },
}
