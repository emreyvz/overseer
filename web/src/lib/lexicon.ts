// OVERSEER — HUD lexicon (ALL CAPS, machine-verb, `_` for in-progress).

import { LANGUAGES, lang, tr } from './i18n'
import { trServer } from './serverText'

/** A server label in the interface language, upper case by that language's rules. */
export const trUpper = (s: string): string => trServer(s).toLocaleUpperCase(LANGUAGES[lang].bcp)
export const enUpper = trUpper

import type { ConnState, Severity } from './types'

export const LEX = {
  conn: {
    connecting: tr('CONNECTING_'),
    online: tr('FEED ONLINE'),
    reconnecting: tr('RECONNECTING_'),
    offline: tr('NO SIGNAL'),
  } as Record<ConnState, string>,

  scanning: tr('SCANNING SOURCE_'),
  vector: tr('ACQUIRING TARGET VECTOR_'),
  exporting: tr('EXPORTING DATA_'),
  trajectory: tr('CALCULATING TRAJECTORY_'),
  located: tr('TARGET LOCATED'),
  rec: tr('● REC'),

  prompt: tr('ENTER TARGET_'),
  cmd: tr('COMMAND_'),
  cmdUnknown: tr('COMMAND UNKNOWN'),

  boot1: tr('INITIALIZING PRIMARY OPERATIONS_'),
  boot2: tr('ESTABLISHING FEED ACCESS_'),
  boot3: tr('CORE ONLINE'),

  anon: tr('ANONYMOUS · EVENT-BASED ANALYSIS'),

  dominant: tr('DOMINANT'),
  auxiliary: tr('AUXILIARY'),
  modules: tr('MODULES'),
  timeline: tr('EVENT TIMELINE'),
  modes: {
    pov: tr('POV'), montage: tr('MONTAGE'), topology: tr('TOPOLOGY'),
    forensic: tr('FORENSIC'), archive: tr('ARCHIVE'), case: tr('CASE'),
  },
} as const

export const SEVERITY_LABEL: Record<Severity, string> = {
  info: tr('INFO'), warning: tr('WARNING'), critical: tr('CRITICAL'),
}

export const MODULES = [
  { key: 'motion', label: tr('MOTION'), group: tr('DETECTION') },
  { key: 'person', label: tr('PERSON'), group: tr('DETECTION') },
  { key: 'vehicle', label: tr('VEHICLE'), group: tr('DETECTION') },
  { key: 'animal', label: tr('ANIMAL'), group: tr('DETECTION') },
  { key: 'weapon', label: tr('WEAPON'), group: tr('DETECTION') },
  { key: 'track', label: tr('TRACKING'), group: tr('DETECTION') },
  { key: 'daynight', label: tr('DAY/NIGHT'), group: tr('ENVIRONMENT') },
  { key: 'fog', label: tr('FOG'), group: tr('ENVIRONMENT') },
  { key: 'rain', label: tr('RAIN'), group: tr('ENVIRONMENT') },
  { key: 'wind', label: tr('WIND'), group: tr('ENVIRONMENT') },
  { key: 'weather', label: tr('WEATHER'), group: tr('ENVIRONMENT') },
  { key: 'lightning', label: tr('LIGHTNING'), group: tr('SKY') },
  { key: 'meteor', label: tr('METEOR'), group: tr('SKY') },
  { key: 'satellite', label: tr('SATELLITE'), group: tr('SKY') },
  { key: 'tracklet', label: tr('TRACKLET'), group: tr('FORENSIC') },
  { key: 'heatmap', label: tr('HEATMAP'), group: tr('VISUAL') },
  { key: 'tactical', label: tr('TACTICAL'), group: tr('VISUAL') },
  { key: 'ghosts', label: tr('FORESIGHT'), group: tr('VISUAL') },
  { key: 'social', label: tr('SOCIAL X-RAY'), group: tr('VISUAL') },
  // PERCEPTION: the four engines that model the place itself rather than the objects in it.
  // NOTE `unseen`, not `fog` — the `fog` key above is weather fog under ENVIRONMENT.
  { key: 'dream', label: tr('DREAMSTATE'), group: tr('PERCEPTION') },
  { key: 'unseen', label: tr('FOG OF WAR'), group: tr('PERCEPTION') },
  { key: 'grain', label: tr('GRAIN'), group: tr('PERCEPTION') },
  { key: 'listen', label: tr('EARDRUM'), group: tr('PERCEPTION') },
] as const

export const clock = (d = new Date()): string =>
  [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':')
