// Keeps web/src/locales/*.json in step with the text in the source.
//   node scripts/i18n.mjs            check: every text translated, placeholders intact (exit 1 if not)
//   node scripts/i18n.mjs keys FILE  write the numbered list of texts
//   node scripts/i18n.mjs missing LANG   list the texts LANG lacks
//   node scripts/i18n.mjs add LANG FILE  merge "number<TAB>translation" lines made from that list
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src')
const locales = path.join(root, 'locales')
const read = (f) => fs.readFileSync(f, 'utf8')

function* sources(dir) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name)
    if (f.isDirectory()) yield* sources(p)
    else if (/\.(svelte|ts)$/.test(f.name) && f.name !== 'i18n.ts') yield p
  }
}

/** Every literal given to tr(), found by scanning tokens so that it works inside markup too. */
function literals(code, file) {
  const out = []
  for (const m of code.matchAll(/(?<![\w.$])tr\(\s*(?=(['"`]?))/g)) {
    const at = m.index + m[0].length
    if (!m[1]) { if (!/serverText\.ts$/.test(file)) throw new Error(`${file}: tr() needs a literal: ${code.slice(m.index, at + 40)}`); continue }
    const sc = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, code, undefined, at)
    const kind = sc.scan()
    if (kind !== ts.SyntaxKind.StringLiteral) throw new Error(`${file}: tr() needs a plain string: ${code.slice(at, at + 40)}`)
    out.push(sc.getTokenValue())
  }
  return out
}

function keys() {
  const all = new Set()
  for (const f of sources(root)) for (const k of literals(read(f), f)) all.add(k)
  const server = ts.createSourceFile('s.ts', read(path.join(root, 'lib', 'serverText.ts')), ts.ScriptTarget.Latest)
  for (const st of server.statements) if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations)
    if (['LABELS', 'TEMPLATES'].includes(d.name.text)) for (const e of d.initializer.elements) all.add(e.text)
  return [...all].sort((a, b) => (a < b ? -1 : 1))
}

const slots = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
/** English plural endings ({s}, {s2}) mean nothing in another language and may be left out. */
const needed = (s) => [...new Set(slots(s))].filter((n) => !/^s\d?$/.test(n))
function problem(key, text) {
  if (typeof text !== 'string' || !text.trim()) return 'empty'
  const have = new Set(slots(text)), known = new Set(slots(key))
  if (needed(key).some((n) => !have.has(n))) return 'placeholder lost'
  if ([...have].some((n) => !known.has(n))) return 'unknown placeholder'
  if ((key.match(/<b>/g) ?? []).length !== (text.match(/<b>.*?<\/b>/g) ?? []).length) return '<b> lost'
  return null
}
/** Feature names have a translation in every language. */
const NAMES = /dreamstate|fog of war|\bgrain\b|eardrum|bedrock|holoreel|\bbolo\b/i
/** Words that are the same everywhere: names, protocols, units, codes. */
const SAME = /overseer|github|youtube|yolo|mjpeg|rtsp|rtmp|onvif|https?|url|api|fps|gpu|cpu|ram|esc|tab|suv|dori|rms|nyquist|glm|openai|claude|gpt|sys|ctl|sns|ctrl|input|\bdo\b|rec|pov|xray|k?m\/?h|k?hz|cm|live|db|[kmg]b|px|\bai\b|\b3d\b|\b\w\b/gi
/** Text left in English: a feature name, or in another script a whole text without one letter of it. */
function english(lang, key, text) {
  if (NAMES.test(text)) return true
  return /ru|zh|ja|ko|ar|hi/.test(lang) && text === key && /[a-z]{2}/i.test(key.replace(/\{\w+\}/g, '').replace(SAME, ''))
}

const [cmd = 'check', a, b] = process.argv.slice(2)
const list = keys()
const load = (l) => { try { return JSON.parse(read(path.join(locales, `${l}.json`))) } catch { return {} } }

if (cmd === 'keys') {
  fs.writeFileSync(a, list.map((k, i) => `${i + 1}\t${k.replace(/\n/g, '\\n')}`).join('\n'))
  console.log(`${list.length} texts`)
} else if (cmd === 'missing') {
  const d = load(a)
  list.forEach((k, i) => { const p = problem(k, d[k]); if (p) console.log(`${i + 1}\t${k.replace(/\n/g, '\\n')}\t(${p})`) })
} else if (cmd === 'add') {
  const d = load(a)
  let bad = 0
  for (const line of read(b).split(/\r?\n/)) {
    const m = /^(\d+)\t(.*)$/.exec(line)
    if (!m) { if (line.trim()) { bad++; console.log(`not read: ${line.slice(0, 80)}`) } continue }
    const key = list[m[1] - 1], text = m[2].replace(/\\n/g, '\n').trimEnd()
    const p = key === undefined ? 'no such number' : problem(key, text)
    if (p) { bad++; console.log(`${m[1]}: ${p}: ${key} -> ${text}`) } else d[key] = text
  }
  const out = Object.fromEntries(list.filter((k) => k in d).map((k) => [k, d[k]]))
  fs.mkdirSync(locales, { recursive: true })
  fs.writeFileSync(path.join(locales, `${a}.json`), `${JSON.stringify(out, null, 1)}\n`)
  console.log(`${a}: ${Object.keys(out).length}/${list.length} translated, ${bad} rejected`)
} else {
  let failed = false
  const langs = [...read(path.join(root, 'lib', 'i18n.ts')).matchAll(/^ {2}(\w\w): \{ name:/gm)].map((m) => m[1]).filter((l) => l !== 'en')
  for (const l of langs) {
    const d = load(l)
    const wrong = list.filter((k) => problem(k, d[k])), old = Object.keys(d).filter((k) => !list.includes(k))
    const left = list.filter((k) => !wrong.includes(k) && english(l, k, d[k]))
    if (wrong.length || old.length || left.length) failed = true
    console.log(`${l}: ${list.length - wrong.length}/${list.length}${old.length ? `, ${old.length} no longer used` : ''}`)
    left.slice(0, 5).forEach((k) => console.log(`   still English: ${k} -> ${d[k]}`))
    wrong.slice(0, 5).forEach((k) => console.log(`   ${problem(k, d[k])}: ${k}`))
  }
  process.exit(failed ? 1 : 0)
}
