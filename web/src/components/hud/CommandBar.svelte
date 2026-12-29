<script lang="ts">
  import { LANGUAGES, lang, tr } from '../../lib/i18n'
  import { commandOpen, mode, stage, pickerView, zoneEditor, alertRules, objectRegister, storageScreen, watchlistOpen, operatorOpen, suggestionsOpen, shuttingDown, flashBanner, triggerGlitch, type Mode } from '../../lib/stores'
  import { sfx, keyTick } from '../../lib/audio'
  import { sendCommand } from '../../lib/ws'
  import { LEX } from '../../lib/lexicon'

  let value = $state('')
  let el = $state<HTMLInputElement | null>(null)
  let sel = $state(0)

  $effect(() => { if ($commandOpen) { value = ''; sel = 0; queueMicrotask(() => el?.focus()) } })

  const MODE_WORDS: Record<string, Mode> = {
    forensic: 'forensic', archive: 'archive', pov: 'pov', roster: 'roster', case: 'case', cases: 'case',
  }

  // `v` is the command itself; `n` is what the operator sees and may type instead.
  interface Sug { v: string; n: string; d: string }
  const BASE: Sug[] = [
    { v: 'sources', n: tr('SOURCES'), d: tr('SOURCE PICKER') },
    { v: 'map', n: tr('MAP'), d: tr('CAMERA MAP') },
    { v: 'cases', n: tr('CASES'), d: tr('INVESTIGATION CASES') },
    { v: 'forensic', n: tr('FORENSIC'), d: tr('FORENSIC SEARCH') },
    { v: 'watchlist', n: tr('WATCHLIST'), d: tr('WATCHLIST · TARGETS') },
    { v: 'roster', n: tr('ROSTER'), d: tr('ROSTER · PEOPLE & VEHICLES') },
    { v: 'operator', n: tr('OPERATOR'), d: tr('AI OPERATOR · VOICE / COMMAND') },
    { v: 'suggestions', n: tr('SUGGEST'), d: tr('SMART SUGGESTIONS · RECOMMENDATIONS') },
    { v: 'archive', n: tr('ARCHIVE'), d: tr('ARCHIVE') },
    { v: 'zones', n: tr('ZONES'), d: tr('DRAW ZONE / LINE') },
    { v: 'object', n: tr('OBJECT'), d: tr('TRACK UNKNOWN OBJECT') },
    { v: 'alerts', n: tr('ALERTS'), d: tr('ALERT RULES') },
    { v: 'storage', n: tr('STORAGE'), d: tr('STORAGE / RECORDINGS') },
    { v: 'shutdown', n: tr('SHUT DOWN'), d: tr('SHUT DOWN SYSTEM') },
  ]

  const low = (t: string) => t.toLocaleLowerCase(LANGUAGES[lang].bcp)

  let suggestions = $derived.by<Sug[]>(() => {
    const lc = value.toLowerCase().trim()
    if (lc === '') return BASE
    return BASE.filter((s) => s.v.startsWith(lc) || low(s.n).startsWith(low(value.trim())))
  })
  $effect(() => { if (sel >= suggestions.length) sel = 0 })

  function close() { commandOpen.set(false) }
  function complete(s: Sug) { value = s.n; sel = 0; el?.focus() }

  function run(override?: string) {
    const typed = (override ?? value).trim()
    const raw = BASE.find((s) => low(s.n) === low(typed))?.v ?? typed
    if (!raw) { close(); return }
    const cmd = raw.toLowerCase()
    const head = cmd.split(/\s+/)[0]

    if (head in MODE_WORDS) { triggerGlitch(160); sfx('whoosh'); stage.set('live'); mode.set(MODE_WORDS[head]); close(); return }
    if (head === 'sources' || head === 'cameras') { sfx('whoosh'); triggerGlitch(180); pickerView.set('grid'); stage.set('select'); close(); return }
    if (head === 'map') { sfx('whoosh'); triggerGlitch(180); pickerView.set('map'); stage.set('select'); close(); return }
    if (head === 'zones' || head === 'zone' || head === 'line') { sfx('click'); mode.set('pov'); zoneEditor.set(true); close(); return }
    if (head === 'object' || head === 'ooi') { sfx('click'); mode.set('pov'); objectRegister.set(true); close(); return }
    if (head === 'alerts' || head === 'alert') { sfx('click'); alertRules.set(true); close(); return }
    if (head === 'watchlist' || head === 'watch') { sfx('click'); watchlistOpen.set(true); close(); return }
    if (head === 'operator' || head === 'operatör' || head === 'ai' || head === 'assistant' || head === 'asistan') { sfx('click'); operatorOpen.set(true); close(); return }
    if (head === 'suggestions' || head === 'suggest' || head === 'tips') { sfx('click'); suggestionsOpen.set(true); close(); return }
    if (head === 'storage') { sfx('click'); storageScreen.set(true); close(); return }
    if (head === 'shutdown' || head === 'exit' || head === 'quit') { close(); shuttingDown.set(true); return }

    sfx('sonar'); flashBanner(LEX.scanning, false, 1400); stage.set('live'); mode.set('forensic'); sendCommand(`search:${raw}`); close()
  }

  function onKey(e: KeyboardEvent) {
    e.stopPropagation()
    if (e.key === 'Escape') { sfx('click'); close(); return }
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = suggestions.length ? (sel + 1) % suggestions.length : 0; return }
    if (e.key === 'ArrowUp') { e.preventDefault(); sel = suggestions.length ? (sel - 1 + suggestions.length) % suggestions.length : 0; return }
    if (e.key === 'Tab') { e.preventDefault(); if (suggestions[sel]) complete(suggestions[sel]); return }
    // Enter runs the highlighted suggestion (or the raw text when none matches)
    if (e.key === 'Enter') { run(suggestions[sel]?.v); return }
    if (e.key.length === 1) keyTick()
  }
</script>

{#if $commandOpen}
  <button class="scrim" aria-label={tr('close')} onpointerdown={close}></button>
  <div class="wrap">
    {#if suggestions.length}
      <ul class="sugs caps">
        {#each suggestions as s, i}
          <li>
            <button class="sug" class:on={i === sel} onpointerdown={() => { complete(s); run() }} onmouseenter={() => (sel = i)}>
              <span class="sv">{s.n}</span><span class="sd">{s.d}</span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
    <div class="bar">
      <span class="lead caps">{LEX.cmd}</span>
      <input bind:this={el} bind:value class="type" onkeydown={onKey}
        placeholder={tr('ENTER TARGET_ · ↑↓ NAV · TAB COMPLETE')} spellcheck="false" autocomplete="off" />
      <span class="hint caps">{tr('ENTER · RUN')}</span>
    </div>
  </div>
{/if}

<style>
  .scrim { position: fixed; inset: 0; z-index: var(--z-cmd); background: rgba(0,0,0,0.4); }
  .wrap { position: fixed; left: 50%; bottom: 22vh; transform: translateX(-50%); z-index: calc(var(--z-cmd) + 1); width: min(680px, 82vw); }
  .sugs { margin: 0 0 6px; background: #000; border: 1px solid var(--hairline); max-height: 40vh; overflow-y: auto; }
  .sug { display: flex; justify-content: space-between; align-items: center; width: 100%; padding: 7px 14px;
    font-size: var(--fs-label); letter-spacing: var(--tracking); color: var(--ink-dim); border-left: 2px solid transparent; }
  .sug.on { color: var(--ink); background: #14161a; border-left-color: var(--scarlet); }
  .sv { color: inherit; } .sd { font-size: var(--fs-micro); color: var(--ink-ghost); }
  .bar { display: flex; align-items: center; gap: 12px; background: #000; border: 1px solid var(--ink); padding: 12px 16px; box-shadow: 0 0 24px rgba(0,0,0,0.8); animation: rise 120ms var(--ease); }
  .lead { color: var(--scarlet); font-size: var(--fs-label); }
  input { flex: 1; background: transparent; border: none; outline: none; color: var(--ink);
    font-family: var(--font-type); font-size: var(--fs-banner); letter-spacing: var(--tracking); text-transform: uppercase; caret-color: var(--scarlet); }
  input::placeholder { color: var(--ink-ghost); letter-spacing: 0.08em; }
  .hint { font-size: var(--fs-micro); color: var(--ink-ghost); white-space: nowrap; }
  @keyframes rise { from { opacity: 0; transform: translateY(8px); } }
</style>
