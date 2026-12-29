// Text the server writes: event types, labels and a small set of fixed sentences. The server
// always speaks English, so stored alerts stay the same whatever language the screen is in, and
// the translation happens here at display time. Anything not listed (camera names, plates, AI
// replies) is shown as it came.
import { tr, lang, LANGUAGES } from './i18n'

/** Whole labels. Matched without regard to case. */
export const LABELS = [
  // event and alert types
  'MOTION', 'PERSON', 'VEHICLE', 'ANIMAL', 'ENVIRONMENT', 'CAMERA', 'CAMERA HEALTH', 'SYSTEM', 'LIGHTNING', 'METEOR',
  'SATELLITE', 'RESTRICTED', 'RESTRICTED ZONE', 'LOITERING', 'LINE CROSS', 'RUNNING', 'STOPPED', 'U TURN', 'U-TURN',
  'WRONG DIRECTION', 'TAILGATING', 'QUEUE', 'FALLING', 'CROWDING', 'FIGHTING', 'ABANDONED OBJECT', 'REMOVED OBJECT',
  'DEFOCUS', 'OBSTRUCTION', 'CAMERA MOVED', 'ANOMALY', 'SUNRISE', 'SUNSET', 'CORRELATED THREAT', 'DIVERGENCE',
  'HAND RAISE', 'LOST IN FOG', 'PLATE WATCHLIST HIT', 'TRACKED OBJECT MOVED', 'UNUSUAL BEHAVIOUR', 'WATCHLIST HIT',
  'WEAPON DETECTED', 'WEAPON', 'YOUTUBE BLOCKED', 'OBJECT', 'TRACKED', 'TARGET', 'THREAT',
  'BOLO', 'AI PATROL', 'INCIDENT', 'VIBRATION PEAK', 'VIBRATION RMS', 'IMPACT', 'MODAL SHIFT', 'ALERT', 'EVENT',
  // what happened, in the detectors' own words
  'FIGHT', 'FALL', 'CROWD', 'GOLDEN HOUR', 'BLUE HOUR', 'DAY', 'CLEAR', 'EVENTS TODAY', 'TWILIGHT', 'SUN ROSE', 'SUN SET', 'FOG STARTED', 'FOG CLEARED',
  'RAIN STARTED', 'RAIN STOPPED', 'VIEW OBSTRUCTED', 'FOCUS LOSS', 'WIND PICKED UP', 'FOGGY', 'STORM', 'RAINY', 'CLOUDY', 'SUNNY',
  'FROZEN FRAME', 'STREAM LOST', 'STREAM RECOVERED', 'HAND RAISED', 'UNUSUAL ACTIVITY', 'LINE CROSSED',
  'DAY/NIGHT', 'FOG', 'RAIN', 'WIND', 'WEATHER', 'TAMPERING',
  'HANDBAG', 'BACKPACK', 'UMBRELLA', 'SUITCASE', 'KNIFE', 'SCISSORS', 'BAT', 'HORSE', 'SHEEP', 'COW', 'ELEPHANT', 'BEAR', 'ZEBRA', 'GIRAFFE',
  // readings
  'RESOLUTION', 'INFERENCE', 'BRIGHTNESS', 'MOTION %',
  // states, severities and levels
  'SAFE', 'PET', 'NONE', 'INVESTIGATING', 'REVIEW', 'RESOLVED', 'ARCHIVED', 'REAL', 'DOUBTFUL', 'REPEAT VISITOR',
  'INFO', 'WARNING', 'CRITICAL', 'LOW', 'MEDIUM', 'HIGH', 'ELEVATED', 'OPEN', 'CLOSED',
  'UNUSUAL', 'UNJUDGED', 'ORDINARY', 'NOTEWORTHY', 'TALL', 'SHORT', 'AREA', 'LINE',
  // colours, vehicles and what a person is doing
  'RED', 'ORANGE', 'YELLOW', 'GREEN', 'CYAN', 'BLUE', 'PURPLE', 'PINK', 'BROWN', 'WHITE', 'GRAY', 'GREY', 'BLACK',
  'SEDAN', 'HATCHBACK', 'STATION WAGON', 'SUV', 'PICKUP', 'MINIVAN', 'VAN', 'COUPE', 'CONVERTIBLE', 'CAR', 'TRUCK', 'BUS', 'MINIBUS',
  'MOTORCYCLE', 'BICYCLE', 'DOG', 'CAT', 'BIRD',
  'WAITING', 'HURRYING', 'STROLLING', 'TRANSITING', 'PACING', 'WANDERING', 'SEARCHING', 'SITTING', 'LYING DOWN', 'APPROACHING', 'MOVING AWAY',
  'SWIMMING', 'MONITORING SURROUNDINGS', 'BARE SKIN', 'NAVY', 'BEIGE', 'SILVER',
  'getting closer to the camera', 'moving away from the camera', 'horizontal, moving slowly through the scene',
  // places in a view, times of day, camera traits
  'NEAR LEFT', 'NEAR CENTRE', 'NEAR RIGHT', 'MID LEFT', 'MID CENTRE', 'MID RIGHT', 'FAR LEFT', 'FAR CENTRE', 'FAR RIGHT',
  'NIGHT', 'DAWN', 'MORNING', 'MIDDAY', 'AFTERNOON', 'DUSK',
  'VEHICLE HEAVY', 'PEDESTRIAN HEAVY', 'NIGHT DOMINANT', 'LOW LIGHT', 'CROWDED', 'QUIET', 'HIGH MOTION', 'STATIC SCENE',
  // Bedrock
  'WAS SEEN ON', 'WAS INSIDE', 'ENTERED', 'LEFT', 'WAS NEAR', 'WAS THERE WITH', 'WAS HIDDEN BY', 'WORE', 'HAS PLATE', 'IS A',
  'HAS BODY TYPE', 'IS MADE BY', 'IS ROUGHLY (CM)', 'APPEARED TO BE', 'WAS MOVING AT (KM/H)', 'STOOD STILL FOR (S)',
  'CONFORMITY PERCENTILE', 'IS THE SAME AS', 'WAS FLAGGED', 'IS ON THE WATCHLIST', 'RAISED THE ALERT',
  'DIVERGED BY (SIGMA)', 'VIBRATED AT (HZ)', 'COULD NOT BE OBSERVED AT', 'EVENTS', 'ALERTS', 'SIGHTINGS', 'SUBJECTS',
  'PRESENCE', 'SPATIAL', 'IDENTITY', 'APPEARANCE', 'BEHAVIOUR', 'ZONE', 'SUBJECT', 'PROBE', 'BLINDSPOT', 'DETECTOR', 'POSE', 'RULE', 'DREAM',
  'GRAIN', 'REID', 'ANPR', 'OPERATOR', 'BEFORE', 'AFTER', 'DURING', 'OVERLAPS', 'MEETS', 'STARTS', 'FINISHES', 'DONE',
  'CLIP', 'TIMELAPSE', 'CONTINUOUS',
  'I could not turn that into a query I can run.',
  'QUERY IS UNBOUNDED', 'A `NOT` CLAUSE NEEDS A TIME WINDOW', 'A QUERY NEEDS AT LEAST ONE CONCRETE CLAUSE',
  // Eardrum
  'UNCLEAR', 'CONSISTENT WITH OIL WHIRL OR LOOSENESS', 'CONSISTENT WITH MISALIGNMENT', 'CONSISTENT WITH IMBALANCE',
  'CONSISTENT WITH LOOSENESS', 'no dominant harmonic family', 'the running frequency dominates with weak harmonics',
  'a long harmonic series is present', 'frame too short', 'no mains flicker in this scene', 'not enough signal yet',
  'probe limit reached', 'no texture here: try an edge, a bolt or a joint', 'modal analysis needs at least three probes',
  // threat reasons
  'restricted-zone intrusion at speed', 'violence within a crowd', 'altercation with people running',
  'unattended item in a crowd', 'person down in a crowd', 'loitering then crossing — possible casing',
  'forced/tailgated entry against flow', 'camera tampering',
  // alert sentences without a variable part
  'Potential weapon / dangerous object in view', 'Raised-hand gesture detected',
  'YouTube download failed — add config/youtube_cookies.txt (see README)', 'subject behaviour', 'scene change',
  'moved in a way this place rarely sees',
  // the analyst's reasons for having no answer
  'THE AI PROVIDER GAVE NO USABLE ANSWER. TRY AGAIN, OR CHECK THE PROVIDER IN THE OPERATOR SETTINGS.',
  'THIS MOMENT IS NO LONGER IN THE RECORD.', 'NO PICTURE WAS KEPT FOR THIS MOMENT.', 'THIS JOURNEY IS NO LONGER IN THE RECORD.',
  'THIS PLACE IS STILL BEING LEARNED, SO THE JOURNEY CANNOT BE JUDGED.', 'THE PROBE HAS NOT LISTENED LONG ENOUGH YET.',
  'THE CAMERA IS MOVING, SO THE READING CANNOT BE TRUSTED.',
  'NOTHING STANDS ABOVE THE NOISE FLOOR, SO THERE IS NOTHING TO EXPLAIN.',
  'THIS CAMERA HAS NOT BEEN WATCHED LONG ENOUGH TO CHARACTERISE.', 'CASE NOT FOUND.', 'THIS CASE HAS NO EVENTS YET.',
  'TYPE A QUESTION FIRST.', 'base URL and API key required', 'backend down',
  'Connected but no frame received', 'Connection ok, frame received',
  // Grain: why a journey stood out
  'Took a route this place almost never sees', 'Moved at a speed that is rare for this spot',
  'Travelled against the usual direction here', 'Stood still far longer than anyone normally does here',
  'Moved unusually for this place', 'moved unusually',
  // suggestions and coverage advice
  'this area', 'an unobserved area',
  'very low brightness — add illumination or enable IR for reliable detection',
  'an object standing in the way casts a permanent shadow across this ground',
  'this ground is too far away to meet the chosen identification standard',
  'this region is too dark, too blown out or too blurred to be usable',
  'tracks keep ending here away from the frame edge, which means the system is losing people at this spot',
  'this ground cannot be observed',
  'RAISE THE CAMERA: A HIGHER MOUNT SHORTENS EVERY SHADOW', 'NARROW THE FIELD OF VIEW OR FIT A LONGER LENS',
  'CHECK THE LENS FOR DIRT OR CONDENSATION', 'REVIEW THE EXPOSURE: THIS REGION IS CLIPPING',
]

/** Sentences with variable parts, tried in order. A part that is itself known is translated too. */
export const TEMPLATES = [
  'Opened case #{id}: {type} on {cam}',
  'Opened case #{id}: {what}',
  'Correlated signals: {list}',
  'Unusual activity: {type}',
  'Weather changed: {type}',
  'ANY {family} · {label} · LAST 24H',
  'horizontal, still for {n}s',
  'seated, still for {n}s',
  'mostly stationary for {n}s',
  'direct movement ({n}% direct)',
  'moving but not getting anywhere ({n}% direct)',
  '{n} direction changes',
  '{why}; a peak sits near Nyquist, so it may have folded down from above',
  'THE COVERAGE OF THIS CAMERA COULD NOT BE MEASURED ({reason}).',
  'Connection error: {reason}',
  'Not MJPEG: {reason}',
  '{model} reachable',
  'unknown predicate: {name}',
  'clause {n} refers to a clause that does not exist',
  '{subject} re-identified on {cam}',
  'BOLO subject {id} seen again — {n} sightings total',
  'Plate {plate} read on {cam}',
  'Watched plate {plate} detected',
  '{object} left view — possibly taken or hidden',
  'Something here does not match what this place normally looks like at this hour ({sigma} sigma, {cause})',
  '{id} entered an unobservable area and has not reappeared within the expected crossing time',
  '{subject} ({n}th percentile for this camera)',
  'Abandoned object: {object} at {place}, stationary {duration}. Review advised.',
  'Abandoned object: {object} at {place}. Review advised.',
  'Restricted zone breach: person detected at {place} ({cam}).',
  'Crowd: {n} people ({cam}).',
  'Loitering: person lingering at {place} ({cam}).',
  'Stationary target: {cam}, {duration}.',
  'Stationary target: {cam}.',
  '{n} min',
  '{n} h',
  '{h} h {m} min',
  'Alert on {event} at {cam}',
  '{event} seen {n}× here in the last {days} days, with no rule yet',
  'Set up a watch zone at {cam}',
  '{pct}% of the foot traffic here clusters in one area ({n} tracks seen) and no zone watches it yet — this is where a loitering/intrusion zone belongs',
  'Frequent disconnects at {cam}',
  '{n} reconnects this session — check the network link or power',
  'Poor lighting at {cam}',
  'Low detection quality at {cam}',
  "reputation {pct}% — check the camera's angle, focus or occlusion",
  'Blind spot at {place} on {cam}',
  '{text}. Suggested: {remedy}',
  '{text}; {n} track already lost here',
  '{text}; {n} tracks already lost here',
  '{text} (~{area} m2, estimated)',
  'MOVE OR REMOVE THE OBJECT AT {place}',
  'A SECOND CAMERA OPPOSITE {place} WOULD SEE BEHIND IT',
  'A CAMERA CLOSER TO {place} WOULD MEET THE TASK',
  'ADD LIGHT AT {place}',
  'TRACKS KEEP ENDING AT {place}: LOOK FOR AN OCCLUDER OR A LIGHTING EDGE',
  'REPOSITION TO COVER {area} OF LOST GROUND',
  'energy at {hz} Hz, about half the running speed',
  '2x is {db} dB above 1x',
]

const bcp = LANGUAGES[lang].bcp
const known = new Map(LABELS.map((l) => [l.toUpperCase(), l]))
/** Slots that only ever hold a number, and slots that must hold a label we know. */
const NUMBER = new Set(['n', 'h', 'm', 'pct', 'days', 'sigma'])
const LABEL = new Set(['type', 'family', 'label'])
const patterns = TEMPLATES.map((t) => ({
  text: t,
  caps: !/[a-z]/.test(t.replace(/\{\w+\}/g, '')),
  names: [...t.matchAll(/\{(\w+)\}/g)].map((m) => m[1]),
  re: new RegExp(`^${t.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{(\w+)\}/g, (_, n) => (NUMBER.has(n) ? '([\\d.,]+)' : '(.+?)'))}$`, 'i'),
}))

/** German nouns keep their capital, and a label is nearly always a noun there. */
const lower = (s: string): string => {
  const low = s.toLocaleLowerCase(bcp)
  return lang === 'de' ? low.slice(0, 1).toUpperCase() + low.slice(1) : low
}

/** Give the translation the case the server used: 'red' stays lower case, 'RED' upper. */
function sameCase(from: string, key: string, to: string): string {
  if (from === key) return to
  if (key !== key.toUpperCase()) {   // a sentence: only its first letter differs
    const first = from.slice(0, 1) === from.slice(0, 1).toLowerCase() ? to.slice(0, 1).toLocaleLowerCase(bcp) : to.slice(0, 1).toLocaleUpperCase(bcp)
    return first + to.slice(1)
  }
  if (from === from.toLowerCase()) return lower(to)
  if (from === from.toUpperCase()) return to.toLocaleUpperCase(bcp)
  const low = lower(to)
  return low.slice(0, 1).toLocaleUpperCase(bcp) + low.slice(1)
}

function whole(raw: string): string | null {
  const s = raw.replace(/_/g, ' ')   // event types travel as ABANDONED_OBJECT
  const key = known.get(s.toUpperCase())
  return key === undefined ? null : sameCase(s, key, tr(key))
}

export function trServer(text: string | null | undefined): string {
  const s = text ?? ''
  if (lang === 'en' || !s) return s
  const direct = whole(s)
  if (direct !== null) return direct
  for (const p of patterns) {
    const m = p.re.exec(s)
    if (!m || p.names.some((n, i) => LABEL.has(n) && whole(m[i + 1]) === null)) continue
    const out = tr(p.text, Object.fromEntries(p.names.map((n, i) => [n, trServer(m[i + 1])])))
    return p.caps && s === s.toLowerCase() ? lower(out) : out
  }
  if (s.includes(' · ')) return s.split(' · ').map(trServer).join(' · ')
  for (const sep of ['; ', ', ']) {   // reasons and event types come as lists
    const parts = s.split(sep).map(whole)
    if (parts.length > 1 && parts.every((x) => x !== null)) return parts.join(sep)
  }
  // Grain joins up to two reasons, optionally after the subject's id.
  if (s.endsWith('.')) {
    const id = /^(\S+-\S+) (.+)$/.exec(s)
    const said = (id ? id[2] : s).slice(0, -1).split(', and ').map(whole)
    if (said.every((x) => x !== null)) return `${id ? `${id[1]}: ` : ''}${said.join(', ')}.`
  }
  // "Running: Yard (CAM 2)."
  const head = /^([A-Za-z -]+?)(: .+| \(.+\)\.)$/.exec(s)
  const label = head && whole(head[1])
  return label ? label + head[2] : s
}
