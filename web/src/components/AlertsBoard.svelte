<!-- Cross-camera alerts board: every alert from every camera in one place, independent of which
     feed is open. Filter by severity, search, and act on each one (jump to its camera, open a
     case). The DominantRail only ever features the single top incident on POV; this is the full
     ledger. -->
<script lang="ts">
  import { tr, locale } from '../lib/i18n'
  import { trUpper } from '../lib/lexicon'
  import { trServer } from '../lib/serverText'
  import { onMount } from 'svelte'
  import { alerts, cameras, activeCam, mode, stage, investigateCase, flashBanner, incidents, hydrateIncidents } from '../lib/stores'
  import { sendCommand } from '../lib/ws'
  import { SIM } from '../lib/sim'
  import { api } from '../lib/api'
  import { sfx } from '../lib/audio'
  import { aiStatus, aiOn } from '../lib/ai'
  import { aiView, likelyFalse, severityNote, verdictLabel } from '../lib/aiSentinel'
  import { recordFeedback, type Verdict } from '../lib/feedback'

  let { onclose }: { onclose: () => void } = $props()

  let sev = $state<'all' | 'critical' | 'warning' | 'info'>('all')
  let q = $state('')
  let busy = $state(false)
  let aiReal = $state(false)          // only alerts the AI confirmed
  let marks = $state<Record<string, Verdict>>({})

  const triageOn = $derived(aiOn($aiStatus, 'triage'))
  const shown = $derived(aiView($alerts, triageOn))
  const INCIDENT_SHOW_MS = 12 * 3600_000
  const strip = $derived(aiOn($aiStatus, 'incidents')
    ? $incidents.filter((i) => Date.now() - i.ts < INCIDENT_SHOW_MS).slice(0, 8) : [])
  onMount(() => { if (!SIM) hydrateIncidents() })

  const keyOf = (a: (typeof rows)[number]) => a.ts + a.type + a.cam
  function mark(a: (typeof rows)[number], v: Verdict) {
    sfx('click')
    recordFeedback(a.type, a.cam, v, a.uid)
    marks[keyOf(a)] = v
    flashBanner(tr('MARKED {v} · LEARNING', { v }), false, 1300)
  }
  function showCase(id: number) {
    investigateCase.set(id); stage.set('live'); mode.set('case'); onclose()
  }

  const rows = $derived(
    shown
      .filter((a) => !(aiReal && triageOn) || a.ai?.verdict === 'real')
      .filter((a) => sev === 'all' || a.severity === sev)
      .filter((a) => {
        const s = q.trim().toLowerCase()
        return !s || `${a.type} ${a.cam} ${a.summary} ${trServer(a.type)} ${trServer(a.summary)}`.toLowerCase().includes(s)
      }),
  )
  const counts = $derived({
    all: shown.length,
    critical: shown.filter((a) => a.severity === 'critical').length,
    warning: shown.filter((a) => a.severity === 'warning').length,
    info: shown.filter((a) => a.severity === 'info').length,
    aiReal: shown.filter((a) => a.ai?.verdict === 'real').length,
  })

  const clock = (ts: number) => new Date(ts).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' })

  function goToCamera(name: string) {
    const cam = $cameras.find((c) => c.name === name) ?? $cameras.find((c) => c.name.toLowerCase() === name.toLowerCase())
    if (!cam) { flashBanner(tr('camera not found'), true, 1200); return }
    stage.set('live'); mode.set('pov')
    activeCam.set(cam.id)
    if (!SIM) sendCommand(`connect:${cam.name}`)
    sfx('glitch')
    onclose()
  }

  async function openCase(a: (typeof rows)[number]) {
    if (busy) return
    busy = true
    try {
      const c = await api.caseFromAlert({ ts: String(a.ts), severity: a.severity, type: a.type, cam: a.cam, summary: a.summary })
      if (c?.id != null) { investigateCase.set(c.id); stage.set('live'); mode.set('case'); onclose() }
    } catch { flashBanner(tr('could not open case'), true, 1200) } finally { busy = false }
  }
</script>

<div class="board" role="dialog" aria-label={tr('All alerts')}>
  <header>
    <div class="ttl caps">{tr('ALERTS')} <span class="all">{tr('· ALL CAMERAS')}</span></div>
    <div class="filters caps">
      {#each (['all', 'critical', 'warning', 'info'] as const) as k}
        <button class="chip {sev === k ? 'on' : ''} {k}" onclick={() => (sev = k)}>{k === 'all' ? tr('ALL') : trUpper(k)}<span class="n">{counts[k]}</span></button>
      {/each}
      {#if triageOn}
        <button class="chip" class:on={aiReal} aria-pressed={aiReal} onclick={() => (aiReal = !aiReal)}>{tr('AI REAL')}<span class="n">{counts.aiReal}</span></button>
      {/if}
    </div>
    <input class="search" placeholder={tr('filter alerts…')} bind:value={q} />
    <button class="x" onclick={onclose} aria-label={tr('Close')}>ESC</button>
  </header>

  {#if strip.length}
    <section class="incs" aria-label={tr('Incidents')}>
      <div class="ihead caps">{tr('INCIDENTS')} <span class="all">· {strip.length}</span></div>
      {#each strip as i (i.id)}
        <article class="inc {i.severity}">
          <div class="it">
            <span class="dot"></span>
            <span class="time">{clock(i.ts)}</span>
            <span class="ititle caps">{i.title}</span>
            {#if i.caseId != null}<button class="icase" onclick={() => showCase(i.caseId!)}>{tr('CASE #{caseId}', { caseId: i.caseId })}</button>{/if}
          </div>
          <div class="ia">{i.assessment}</div>
          {#if i.nextStep}<div class="in">▸ {i.nextStep}</div>{/if}
          <div class="im">
            {#each i.alerts as m (m.uid)}
              <button class="mem caps {m.severity}" onclick={() => goToCamera(m.cam)} title={tr('Go to this camera')}>{clock(m.ts)} {trServer(m.type)} · {m.cam}</button>
            {/each}
          </div>
        </article>
      {/each}
    </section>
  {/if}

  <div class="list">
    {#if rows.length === 0}
      <div class="empty caps">{q || sev !== 'all' || (aiReal && triageOn) ? tr('NO ALERTS MATCH THIS FILTER') : tr('NO ALERTS YET')}</div>
    {:else}
      {#each rows as a (a.threat)}
        <div class="row {a.severity}" class:lfalse={likelyFalse(a)}>
          <span class="dot"></span>
          <span class="time">{clock(a.ts)}</span>
          <span class="type caps">{trServer(a.type)}</span>
          <button class="cam" onclick={() => goToCamera(a.cam)} title={tr('Go to this camera')}>{a.cam}</button>
          {#if (a.hits ?? 1) > 1}<span class="hits">×{a.hits}</span>{/if}
          {#if a.ai}
            <span class="aiv caps {a.ai.verdict}">{verdictLabel(a.ai)}</span>
            {#if severityNote(a)}<span class="was caps">{severityNote(a)}</span>{/if}
          {/if}
          <span class="summary">{trServer(a.summary)}{#if a.ai}<span class="why" title={a.ai.action ? `${a.ai.reason} ▸ ${a.ai.action}` : a.ai.reason}>{a.ai.reason}</span>{/if}</span>
          {#if a.threat}<span class="thr">{a.threat}</span>{/if}
          <span class="acts">
            {#if triageOn}
              <button class:on={marks[keyOf(a)] === 'real'} onclick={() => mark(a, 'real')} title={tr('Mark as a real alert')}>{tr('REAL')}</button>
              <button class:on={marks[keyOf(a)] === 'false'} onclick={() => mark(a, 'false')} title={tr('Mark as a false alarm')}>{tr('FALSE')}</button>
            {/if}
            <button onclick={() => goToCamera(a.cam)}>{tr('GO')}</button>
            <button onclick={() => openCase(a)} disabled={busy}>{tr('CASE')}</button>
          </span>
        </div>
      {/each}
    {/if}
  </div>
</div>

<style>
  .board { position: fixed; inset: 0; z-index: 260; background: rgba(6, 8, 10, 0.94);
    backdrop-filter: blur(3px); display: flex; flex-direction: column; color: var(--ink); }
  header { display: flex; align-items: center; gap: 18px; padding: 16px 22px; border-bottom: 1px solid rgba(255,255,255,0.08); }
  .ttl { font-size: 15px; letter-spacing: 0.22em; }
  .ttl .all { color: var(--ink-dim); }
  .filters { display: flex; gap: 8px; }
  .chip { background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.12); color: var(--ink-dim);
    padding: 4px 10px; font: inherit; font-size: 11px; letter-spacing: 0.16em; cursor: pointer; display: inline-flex; gap: 7px; }
  .chip .n { color: var(--ink); opacity: 0.7; }
  .chip:hover { color: var(--ink); }
  .chip.on { color: var(--ink); border-color: var(--ink); }
  .chip.on.critical { color: var(--scarlet); border-color: var(--scarlet); }
  .chip.on.warning { color: #e0a02e; border-color: #e0a02e; }
  .search { margin-left: auto; background: rgba(0,0,0,0.4); border: 1px solid rgba(255,255,255,0.14);
    color: var(--ink); padding: 6px 12px; font: inherit; font-size: 12px; width: 220px; }
  .x { background: none; border: 1px solid var(--ink-dim); color: var(--ink-dim); padding: 5px 10px;
    font: inherit; font-size: 11px; letter-spacing: 0.12em; cursor: pointer; }
  .x:hover { color: var(--scarlet); border-color: var(--scarlet); }

  .incs { flex: 0 0 auto; max-height: 36vh; overflow-y: auto; padding: 10px 22px 12px; border-bottom: 1px solid rgba(255,255,255,0.08);
    display: flex; flex-direction: column; gap: 10px; }
  .ihead { font-size: 11px; letter-spacing: 0.2em; }
  .ihead .all { color: var(--ink-dim); }
  .inc { border-left: 2px solid var(--ink-dim); padding: 2px 0 2px 12px; font-size: 13px; display: flex; flex-direction: column; gap: 4px; }
  .inc.critical { border-left-color: var(--scarlet); }
  .inc.warning { border-left-color: #e0a02e; }
  .it { display: flex; align-items: center; gap: 12px; }
  .inc.critical .dot { background: var(--scarlet); box-shadow: 0 0 8px var(--scarlet); }
  .inc.warning .dot { background: #e0a02e; }
  .ititle { letter-spacing: 0.1em; }
  .ia { color: var(--ink-dim); line-height: 1.4; }
  .in { line-height: 1.4; }
  .im { display: flex; flex-wrap: wrap; gap: 6px; }
  .mem, .icase { background: none; border: 1px solid rgba(255,255,255,0.16); color: var(--ink-dim); font: inherit;
    font-size: 10px; letter-spacing: 0.08em; padding: 2px 7px; cursor: pointer; }
  .mem:hover, .icase:hover { color: var(--ink); border-color: var(--ink); }
  .mem.critical { border-color: var(--scarlet); }

  .list { flex: 1; overflow-y: auto; padding: 8px 0; }
  .row { display: flex; align-items: center; gap: 14px; padding: 10px 22px; border-bottom: 1px solid rgba(255,255,255,0.05); font-size: 13px; }
  .row:hover { background: rgba(255,255,255,0.03); }
  .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--ink-dim); flex: 0 0 auto; }
  .row.critical .dot { background: var(--scarlet); box-shadow: 0 0 8px var(--scarlet); }
  .row.warning .dot { background: #e0a02e; }
  .row.info .dot { background: var(--cyan); }
  .time { color: var(--ink-dim); font-variant-numeric: tabular-nums; flex: 0 0 auto; }
  .type { flex: 0 0 auto; min-width: 150px; letter-spacing: 0.12em; }
  .row.critical .type { color: var(--scarlet); }
  .cam { background: none; border: none; color: var(--cyan); font: inherit; cursor: pointer; padding: 0; flex: 0 0 auto; }
  .cam:hover { text-decoration: underline; }
  .hits { color: #e0a02e; font-size: 11px; flex: 0 0 auto; }
  .summary { color: var(--ink-dim); flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .aiv { flex: 0 0 auto; border: 1px solid currentColor; padding: 1px 6px; font-size: 10px; letter-spacing: 0.1em; color: var(--ink-dim); }
  .aiv.real { color: var(--ink); }
  .aiv.doubtful, .was { color: #e0a02e; }
  .was { flex: 0 0 auto; font-size: 10px; letter-spacing: 0.1em; }
  .why { display: block; font-size: 12px; opacity: 0.8; overflow: hidden; text-overflow: ellipsis; }
  .row.lfalse > :not(.acts, .aiv) { opacity: 0.45; }
  .thr { color: var(--ink-dim); font-size: 11px; opacity: 0.6; flex: 0 0 auto; }
  .acts { display: flex; gap: 6px; flex: 0 0 auto; }
  .acts button { background: none; border: 1px solid rgba(255,255,255,0.16); color: var(--ink-dim);
    font: inherit; font-size: 10px; letter-spacing: 0.1em; padding: 3px 8px; cursor: pointer; }
  .acts button:hover:not(:disabled) { color: var(--ink); border-color: var(--ink); }
  .acts button.on { color: var(--ink); border-color: var(--ink); }
  .acts button:disabled { opacity: 0.4; cursor: default; }
  .empty { color: var(--ink-dim); text-align: center; padding: 60px; letter-spacing: 0.2em; font-size: 12px; }
</style>
