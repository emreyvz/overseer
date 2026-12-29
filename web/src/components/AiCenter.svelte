<script module lang="ts">
  export { explainBlock }
</script>

<script lang="ts">
  import { tr, locale } from '../lib/i18n'
  import { MODULES, trUpper } from '../lib/lexicon'
  import { trServer } from '../lib/serverText'
  // AI CENTER: three questions, one screen. What do I want to know (ask the record), what happened
  // on this shift (the briefing), and what has the AI been doing by itself (activity and budget).
  // Every number here is counted by the server; only the sentences are written by the model.
  import { onDestroy, onMount } from 'svelte'
  import { activeCam, cameras, flashBanner, investigateCase, mode, operatorOpen, rosterInit, stage } from '../lib/stores'
  import { aiFeed, onAi } from '../lib/aiFeed'
  import { aiOn, aiStatus } from '../lib/ai'
  import {
    analyst, dayTime, failText, hhmm, insightView, snapUrl,
    type Answer, type Briefing, type BrainStatus, type EventRef, type ExplainState, type Fail,
    type Figure, type Insight, type SubjectRef,
  } from '../lib/aiAnalyst'
  import { sendCommand } from '../lib/ws'
  import { SIM } from '../lib/sim'
  import { sfx } from '../lib/audio'

  const MODULE_NAME: Record<string, string> = Object.fromEntries(MODULES.map((m) => [m.key, m.label]))
  const AUTONOMY_NAME: Record<string, string> = { observe: tr('OBSERVE'), assist: tr('ASSIST'), act: tr('ACT') }

  let { onclose }: { onclose: () => void } = $props()

  // ---- ask ----------------------------------------------------------------------------------
  const EXAMPLES = [tr('What happened at night?'), tr('Which camera had the most alerts?'), tr('Did a red vehicle come by today?')]
  let question = $state('')
  let asked = $state('')
  let asking = $state(false)
  let answer = $state<Answer | null>(null)
  let openRef = $state<string | null>(null)
  let input = $state<HTMLInputElement>()

  const refs = $derived<(EventRef | SubjectRef)[]>([...(answer?.events ?? []), ...(answer?.subjects ?? [])])
  const refKey = (r: EventRef | SubjectRef) => `${r.kind}:${r.id}`
  const cutNote = $derived(Object.entries(answer?.cut ?? {}).map(([k, v]) => tr('{sent} OF {matched} {k}', { sent: v.sent, matched: v.matched, k: trServer(k) })).join(' · '))

  async function ask(q = question) {
    q = q.trim()
    if (!q || asking) return
    question = q; asked = q; asking = true; answer = null; openRef = null
    sfx('sonar')
    answer = await analyst.ask(q)
    asking = false
  }

  // ---- briefing -----------------------------------------------------------------------------
  const PERIODS = [1, 8, 24]
  let hours = $state(8)
  let brief = $state<Briefing | null>(null)
  let writing = $state(false)
  let hover = $state<number | null>(null)
  let turn = 0

  async function loadBrief(h: number, force = false) {
    const mine = ++turn
    if (h !== hours) brief = null
    hours = h; writing = true
    const r = await analyst.briefing(h, force)
    if (mine !== turn) return      // another period was picked meanwhile
    // a failed refresh leaves the last good text on screen, with the reason beside it
    brief = r.error && brief?.headline ? { ...brief, error: r.error } : r
    writing = false
  }
  const fig = $derived(brief?.figures)
  const TILES = [['events', tr('EVENTS')], ['alerts', tr('ALERTS')], ['critical', tr('CRITICAL')], ['divergences', tr('SCENE CHANGES')], ['unusual', tr('ODD JOURNEYS')]] as const
  const delta = (f: Figure) =>
    f.change !== null ? `${f.change > 0 ? '+' : ''}${f.change}%` : f.before === null ? '' : tr('{before} THEN', { before: f.before })
  const peak = $derived({
    events: Math.max(1, ...(fig?.bars ?? []).map((b) => b.events)),
    alerts: Math.max(1, ...(fig?.bars ?? []).map((b) => b.alerts)),
  })

  // ---- camera profiles ----------------------------------------------------------------------
  let camId = $state<string | null>(null)
  let profile = $state<(Insight & Fail) | null>(null)
  let profiling = $state(false)
  async function loadProfile(id: string, force = false) {
    if (camId === id && !force) { camId = null; return }
    camId = id; profile = null; profiling = true
    const r = await analyst.insight('camera', id, force)
    if (camId === id) { profile = r; profiling = false }
  }

  // ---- activity -----------------------------------------------------------------------------
  let brain = $state<(BrainStatus & Fail) | null>(null)
  let timer: ReturnType<typeof setInterval> | undefined
  const loadBrain = async () => { const b = await analyst.brain(); if (!b.error) brain = b }

  interface Row { ts: number; kind: string; label: string; cam: string; text: string; tone: string; caseId?: number }
  const LABEL: Record<string, string> = { insight: tr('EXPLAINED'), incident: tr('INCIDENT'), patrol: tr('PATROL'), alert_verdict: tr('CHECKED') }
  const str = (v: unknown) => (typeof v === 'string' ? v : '')
  const activity = $derived.by<Row[]>(() => {
    // actions come from the server's own log, so they survive a reload; the rest is live
    const acts = (brain?.actions ?? []).map((a): Row => (
      { ts: a.ts, kind: 'action', label: tr('ACTED'), cam: '', text: trServer(a.text), tone: 'act', caseId: a.caseId }))
    const live = $aiFeed.filter((m) => m.kind in LABEL).map((m): Row => {
      const v = m.kind === 'alert_verdict' ? str(m.verdict) : ''
      const sev = str(m.severity)
      return {
        ts: m.ts, kind: m.kind, label: v ? `${LABEL[m.kind]} · ${v === 'false' ? tr('LIKELY FALSE') : trUpper(v)}` : LABEL[m.kind],
        cam: str(m.cam) || (Array.isArray(m.cams) ? m.cams.join(', ') : ''),
        text: str(m.text) || str(m.finding) || str(m.title) || str(m.reason),
        tone: v === 'false' ? 'calm' : sev === 'critical' ? 'crit' : sev === 'warning' ? 'warn' : '',
        caseId: typeof m.caseId === 'number' ? m.caseId : undefined,
      }
    })
    return [...acts, ...live].sort((a, b) => b.ts - a.ts).slice(0, 80)
  })
  const meters = $derived(brain ? [
    { name: tr('CALLS'), used: brain.callsHour, max: brain.callsMax },
    { name: tr('PICTURES'), used: brain.imagesHour, max: brain.imagesMax },
  ] : [])

  // ---- going places -------------------------------------------------------------------------
  function goCamera(name: string) {
    const c = $cameras.find((x) => x.name === name)
    if (!c) { flashBanner(tr('CAMERA NOT FOUND'), true, 1200); return }
    stage.set('live'); mode.set('pov'); activeCam.set(c.id)
    if (!SIM) sendCommand(`connect:${c.name}`)
    sfx('glitch'); onclose()
  }
  function goSubject(id: string) { rosterInit.set({ query: id }); stage.set('live'); mode.set('roster'); sfx('whoosh'); onclose() }
  function goCase(id: number) { investigateCase.set(id); stage.set('live'); mode.set('case'); sfx('whoosh'); onclose() }
  function openSettings() { operatorOpen.set(true); onclose() }

  function onkey(e: KeyboardEvent) {
    if (e.key !== 'Escape') return
    e.stopPropagation()
    if (document.activeElement === input) input?.blur()
    else onclose()
  }

  const briefOn = $derived(aiOn($aiStatus, 'briefing'))
  let started = false
  // the provider status can arrive after the screen opens
  $effect(() => { if (briefOn && !started) { started = true; loadBrief(8) } })

  let offAction: (() => void) | undefined
  onMount(() => {
    sfx('sonar'); loadBrain()
    timer = setInterval(loadBrain, 15000)
    offAction = onAi('action', loadBrain)
    window.addEventListener('keydown', onkey, true)
  })
  onDestroy(() => { clearInterval(timer); offAction?.(); window.removeEventListener('keydown', onkey, true) })
</script>

<!-- The EXPLAIN block of the engine screens. It lives here so all of them read the same. -->
{#snippet explainBlock(s: ExplainState, run: (force: boolean) => void, about: string)}
  <section class="xp" aria-live="polite">
    <div class="xh caps">
      <span class="xe">{tr('◇ AI READING')}</span>
      {#if s.data}
        <span class="xt">{dayTime(s.data.ts)}</span>
        <button class="xr caps" onclick={() => run(true)} disabled={s.busy}>{tr('↻ REFRESH')}</button>
      {/if}
    </div>
    {#if s.busy}
      <p class="xw caps">{tr('READING THE EVIDENCE_')}</p>
    {:else if s.data}
      {@const v = insightView(s.data)}
      {#if v.tag}<span class="xtag caps b-{s.data.benign ?? 'unsure'}">{v.tag}</span>{/if}
      <p class="xl">{v.lead}</p>
      {#if v.items.length}
        <div class="xk caps">{v.title}</div>
        <ul class="xi">
          {#each v.items as it}
            <li>
              {it.text}{#if it.level}<span class="xlv caps">{trUpper(it.level)}</span>{/if}
              {#if it.sub}<span class="xs">{it.sub}</span>{/if}
            </li>
          {/each}
        </ul>
      {/if}
      {#if v.check}<div class="xk caps">{tr('CHECK')}</div><p class="xc">{v.check}</p>{/if}
    {:else}
      <button class="xgo caps" onclick={() => run(false)} disabled={s.ref === null}>{tr('◇ EXPLAIN {about}', { about })}</button>
    {/if}
    {#if s.note}<p class="xn caps">{s.note}</p>{/if}
  </section>
{/snippet}

<div class="ac" role="dialog" aria-label={tr('AI center')}>
  <header class="top caps">
    <span class="eyebrow">{tr('◈ AI CENTER')}</span>
    {#if $aiStatus.enabled}<span class="cnt">{$aiStatus.model}</span>{/if}
    {#if brain?.coolingDown}<span class="warnchip">{tr('PROVIDER FAILING · BACKGROUND WORK PAUSED')}</span>{/if}
    <span class="spacer"></span>
    <button class="x caps" onclick={onclose}>{tr('✕ CLOSE')}</button>
  </header>

  {#if !$aiStatus.enabled}
    <div class="off">
      <div class="offring">◇</div>
      <h1 class="display">{tr('NO AI PROVIDER CONNECTED')}</h1>
      <p>{tr('Connect a provider to ask questions over the record, get shift briefings, and have alerts checked. Detection and alarms work the same without one.')}</p>
      <button class="go caps" onclick={openSettings}>{tr('⚙ OPEN OPERATOR SETTINGS')}</button>
      <span class="offhint caps">{tr('THE GEAR IN THE OPERATOR CONSOLE HOLDS THE PROVIDER AND KEY')}</span>
    </div>
  {:else}
    <div class="body">
      <!-- ASK -->
      <aside class="col ask">
        <div class="ck caps">{tr('ASK THE RECORD')}</div>
        {#if aiOn($aiStatus, 'semantic')}
          <form class="askbar" onsubmit={(e) => { e.preventDefault(); ask() }}>
            <input bind:this={input} bind:value={question} placeholder={tr('What do you want to know?')}
              maxlength="500" spellcheck="false" autocomplete="off" aria-label={tr('Ask the record')} />
            <button class="caps" type="submit" disabled={asking || !question.trim()}>{tr('ASK')}</button>
          </form>
          {#if asking}
            <p class="wait caps">{tr('SEARCHING THE RECORD_')}</p>
          {:else if answer}
            <p class="qecho">{asked}</p>
            {#if answer.empty}
              <p class="ans">{tr('Nothing in the record matches.')}</p>
            {:else if answer.answer}
              <p class="ans">{answer.answer}</p>
            {:else}
              <p class="note caps">{failText(answer)}</p>
            {/if}
            {#if answer.plan}
              <p class="scope caps">
                {tr('{from} TO {to}', { from: dayTime(answer.plan.from), to: dayTime(answer.plan.to) })}
                {#if answer.plan.cameras.length}· {answer.plan.cameras.join(', ')}{/if}
                {#if answer.plan.event_types.length}· {answer.plan.event_types.map(trUpper).join(', ')}{/if}
                {#if cutNote}<br />{tr('LIST CUT: THE AI READ {cutNote}. COUNTS COVER ALL.', { cutNote })}{/if}
              </p>
            {/if}
            {#if refs.length}
              <div class="ck caps">{tr('BASED ON')}</div>
              {#each refs as r (refKey(r))}
                <button class="ref" class:on={openRef === refKey(r)} onclick={() => (openRef = openRef === refKey(r) ? null : refKey(r))}>
                  <span class="rt">{dayTime(r.kind === 'subject' ? r.last : r.ts)}</span>
                  <span class="rm">
                    <span class="rn caps">{r.kind === 'subject' ? r.id : trServer(r.type)}</span>
                    <span class="rs">{r.kind === 'subject' ? r.cameras.join(', ') : r.cam}</span>
                  </span>
                </button>
                {#if openRef === refKey(r)}
                  <div class="refbox">
                    {#if r.snapshot}<img src={snapUrl(r.snapshot)} alt="" />{/if}
                    {#if r.kind !== 'subject' && r.label}<p>{trServer(r.label)}</p>{/if}
                    {#if r.kind === 'subject'}
                      <button class="mini caps" onclick={() => goSubject(r.id)}>{tr('OPEN IN ROSTER ▸')}</button>
                    {:else}
                      <button class="mini caps" onclick={() => goCamera(r.cam)}>{tr('GO TO CAMERA ▸')}</button>
                    {/if}
                  </div>
                {/if}
              {/each}
            {/if}
          {:else}
            <p class="hintp">{tr('Ask in your own words. Events, alerts and everyone in the roster are searched.')}</p>
            {#each EXAMPLES as ex}<button class="ex" onclick={() => ask(ex)}>{ex}</button>{/each}
          {/if}
        {:else}
          <p class="hintp">{tr('Semantic event search is switched off in the operator settings.')}</p>
        {/if}
      </aside>

      <!-- BRIEFING -->
      <main class="col brief">
        <div class="bh caps">
          <span class="ck">{tr('BRIEFING')}</span>
          <div class="seg">
            {#each PERIODS as p}<button class:on={hours === p} onclick={() => loadBrief(p)} disabled={!briefOn}>{p}H</button>{/each}
          </div>
          {#if brief?.ts}<span class="made">{tr('WRITTEN {ts}', { ts: hhmm(brief.ts) })}</span>{/if}
          <span class="spacer"></span>
          <button class="mini caps" onclick={() => loadBrief(hours, true)} disabled={writing || !briefOn}>{tr('↻ REFRESH')}</button>
        </div>

        {#if !briefOn}
          <p class="hintp">{tr('Shift briefings are switched off in the operator settings.')}</p>
        {:else if writing && !brief}
          <p class="wait caps">{tr('WRITING THE BRIEFING_')}</p>
        {:else if brief}
          <div class="btext" class:stale={writing}>
            {#if brief.headline}
              <h1 class="display">{brief.headline}</h1>
              <p class="sum">{brief.summary}</p>
            {:else if brief.empty}
              <h1 class="display">{tr('NOTHING RECORDED')}</h1>
              <p class="sum">{tr('No events, alerts or open cases in this period.')}</p>
            {/if}
            {#if failText(brief)}<p class="note caps">{failText(brief)}</p>{/if}
          </div>

          {#if fig}
            <div class="tiles">
              {#each TILES as [k, label]}
                <div class="tile">
                  <span class="tv">{fig[k].now.toLocaleString(locale)}</span>
                  <span class="tl caps">{label}</span>
                  <span class="td caps">{delta(fig[k])}</span>
                </div>
              {/each}
            </div>
            <p class="cmp caps">
              {fig.yesterday === 'full' ? tr('CHANGE IS AGAINST THE SAME HOURS YESTERDAY')
                : fig.yesterday === 'partial' ? tr('YESTERDAY WAS ONLY PARTLY RECORDED') : tr('NO RECORD OF YESTERDAY TO COMPARE WITH')}
            </p>

            <!-- the shift itself, left to right; two rows because the two counts share no scale -->
            <div class="shift" role="img" onpointerleave={() => (hover = null)}
              aria-label={tr('Activity: at most {events} events and {alerts} alerts per bar', { events: peak.events, alerts: peak.alerts })}>
              <div class="bars">
                {#each fig.bars as b, i}
                  <span class="slot" class:hot={hover === i} role="presentation" onpointerenter={() => (hover = i)}>
                    <span class="be" style={`height:${b.events ? Math.max(4, (b.events / peak.events) * 100) : 0}%`}></span>
                  </span>
                {/each}
              </div>
              <div class="bars al">
                {#each fig.bars as b, i}
                  <span class="slot" class:hot={hover === i} role="presentation" onpointerenter={() => (hover = i)}>
                    <span class="ba" style={`height:${b.alerts ? Math.max(20, (b.alerts / peak.alerts) * 100) : 0}%`}></span>
                  </span>
                {/each}
              </div>
              <div class="axis caps">
                <span>{hhmm(fig.from)}</span>
                <span class="read">
                  {#if hover !== null && fig.bars[hover]}
                    {tr('{t} · {events} EVENTS · {alerts} ALERTS', { t: hhmm(fig.bars[hover].t), events: fig.bars[hover].events, alerts: fig.bars[hover].alerts })}
                  {:else}
                    <i class="sw e"></i>{tr('EVENTS')} <i class="sw a"></i>{tr('ALERTS')}
                  {/if}
                </span>
                <span>{hhmm(fig.to)}</span>
              </div>
            </div>
          {/if}

          {#if brief.notable?.length}
            <div class="ck caps">{tr('WORTH KNOWING')}</div>
            <ul class="notable">
              {#each brief.notable as n}
                <li class="n-{n.severity}">
                  <span class="nt">{n.text}</span>
                  {#if n.cam}<button class="nc" onclick={() => goCamera(n.cam!)} title={tr('Go to this camera')}>{n.cam}</button>{/if}
                </li>
              {/each}
            </ul>
          {/if}
          {#if brief.headline}
            <div class="two">
              {#if brief.watch_next?.length}
                <div>
                  <div class="ck caps">{tr('WATCH NEXT')}</div>
                  <ul class="plain">{#each brief.watch_next as w}<li>{w}</li>{/each}</ul>
                </div>
              {/if}
              {#if brief.quiet}<div><div class="ck caps">{tr('QUIET')}</div><p class="plainp">{brief.quiet}</p></div>{/if}
            </div>
          {/if}
        {/if}

        {#if aiOn($aiStatus, 'insights') && $cameras.length}
          <div class="ck caps prof">{tr('CAMERA PROFILES')}</div>
          <div class="cams">
            {#each $cameras as c (c.id)}
              <button class="cam" class:on={camId === c.id} onclick={() => loadProfile(c.id)}>{c.name}</button>
            {/each}
          </div>
          {#if camId}
            <div class="pbox">
              {#if profiling}
                <p class="wait caps">{tr('READING THIS CAMERA_')}</p>
              {:else if profile?.character}
                <p class="plainp">{profile.character}</p>
                {#each profile.modules ?? [] as m}<p class="prow"><b class="caps">{tr('MODULE {key}', { key: MODULE_NAME[m.key] ?? m.key })}</b>{m.why}</p>{/each}
                {#each profile.rules ?? [] as r}<p class="prow"><b class="caps">{tr('RULE {event}', { event: trServer(r.event) })}</b>{r.why}</p>{/each}
                <button class="mini caps" onclick={() => loadProfile(camId!, true)}>{tr('↻ REFRESH')}</button>
              {:else if profile}
                <p class="note caps">{failText(profile)}</p>
              {/if}
            </div>
          {/if}
        {/if}
      </main>

      <!-- ACTIVITY -->
      <aside class="col act">
        <div class="ck caps">{tr('WHAT THE AI DID BY ITSELF')}</div>
        {#if brain}
          <div class="budget">
            {#each meters as m}
              {@const share = m.max ? Math.min(1, m.used / m.max) : 1}
              <div class="meter">
                <span class="mk caps">{m.name}</span>
                <span class="mb" role="meter" aria-label={tr('{name} this hour', { name: m.name })} aria-valuemin="0" aria-valuemax={m.max} aria-valuenow={m.used}>
                  <span class="mf" class:full={share >= 0.8} style={`width:${share * 100}%`}></span>
                </span>
                <span class="mv">{m.used} / {m.max}</span>
              </div>
            {/each}
            <p class="mnote caps">{tr('THIS HOUR\'S BACKGROUND BUDGET · AUTHORITY: {autonomy}', { autonomy: AUTONOMY_NAME[brain.autonomy] ?? brain.autonomy })}</p>
          </div>
        {/if}
        <div class="feed">
          {#each activity as r}
            <div class="arow t-{r.tone}">
              <span class="at">{dayTime(r.ts)}</span>
              <span class="am">
                <span class="al2 caps">{r.label}{#if r.cam}<span class="acam">{r.cam}</span>{/if}</span>
                <span class="ax">{r.text}</span>
                {#if r.caseId}<button class="mini caps" onclick={() => goCase(r.caseId!)}>{tr('OPEN CASE ▸')}</button>{/if}
              </span>
            </div>
          {:else}
            <p class="hintp">{tr('Nothing yet. Checked alerts, incidents, explanations and actions appear here as they happen.')}</p>
          {/each}
        </div>
      </aside>
    </div>
  {/if}
</div>

<style>
  .ac { position: fixed; inset: 0; z-index: 260; display: flex; flex-direction: column; overflow: hidden;
    background: radial-gradient(120% 80% at 50% 0%, #0a1016 0%, #05070a 72%); color: var(--ink);
    animation: acin 300ms cubic-bezier(0.16, 1, 0.3, 1) both; }
  @keyframes acin { from { opacity: 0; } }
  .top { display: flex; align-items: center; gap: 12px; padding: 11px 22px; border-bottom: 1px solid var(--hairline);
    background: #04070a; font-size: var(--fs-label); letter-spacing: var(--tracking); }
  .eyebrow { color: var(--scarlet); } .cnt { color: var(--ink-dim); text-transform: none; letter-spacing: 0.04em; }
  .spacer { flex: 1; }
  .warnchip { padding: 3px 8px; border: 1px solid color-mix(in srgb, var(--amber) 45%, transparent); color: var(--amber); }
  .x { padding: 6px 12px; border: 1px solid var(--ink-dim); color: var(--ink-dim); font-size: 11px; }
  .x:hover { border-color: var(--scarlet); color: var(--scarlet); }

  .off { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 16px;
    padding: 0 40px; text-align: center; }
  .off h1 { margin: 0; font-size: 26px; font-weight: 500; letter-spacing: 0.08em; }
  .off p { margin: 0; max-width: 520px; font-size: 13px; line-height: 1.7; color: var(--ink-dim); }
  .offring { width: 54px; height: 54px; border: 1px solid var(--ink-dim); border-radius: 50%; display: grid;
    place-items: center; font-size: 22px; color: var(--ink-dim); }
  .offhint { font-size: 10px; color: var(--ink-dim); }
  .go { padding: 11px 22px; border: 1px solid var(--cyan); color: var(--cyan); font-size: 11px; }
  .go:hover { background: var(--cyan); color: #04070a; }

  .body { flex: 1; min-height: 0; display: grid; grid-template-columns: 310px minmax(0, 1fr) 300px; }
  .col { min-height: 0; overflow-y: auto; padding: 16px 16px 40px; }
  .ask { border-right: 1px solid var(--hairline); background: rgba(4,7,10,0.4); }
  .act { border-left: 1px solid var(--hairline); background: rgba(4,7,10,0.4); padding-bottom: 76px; }
  .brief { padding: 16px 32px 48px; }
  .brief > * { max-width: 900px; }
  .ck { font-size: 11px; color: var(--ink-dim); letter-spacing: 0.18em; margin: 0 0 10px; }
  .hintp, .plainp { margin: 0 0 12px; font-size: 12px; line-height: 1.65; color: var(--ink-dim); }
  .plainp { color: var(--ink); }
  .note { margin: 8px 0; font-size: 11px; line-height: 1.6; color: var(--amber); }
  .wait { font-size: 11px; color: var(--ink-dim); animation: pl 1.2s ease-in-out infinite; }
  @keyframes pl { 50% { opacity: 0.4; } }
  .mini { padding: 5px 10px; border: 1px solid var(--ink-dim); color: var(--ink-dim); font-size: 10px; }
  .mini:hover:not(:disabled) { border-color: var(--cyan); color: var(--cyan); }
  button:disabled { opacity: 0.4; }

  /* ask */
  .askbar { display: flex; border: 1px solid var(--ink-dim); background: #05070a; margin-bottom: 14px; }
  .askbar:focus-within { border-color: var(--cyan); }
  .askbar input { flex: 1; min-width: 0; padding: 10px; background: none; border: 0; outline: none; color: var(--ink);
    font-family: var(--font-mono); font-size: 12px; }
  .askbar input::placeholder { color: var(--ink-dim); opacity: 0.7; }
  .askbar button { padding: 0 14px; border-left: 1px solid var(--hairline); color: var(--cyan); font-size: 11px; }
  .ex { display: block; width: 100%; text-align: left; padding: 8px 10px; margin-bottom: 4px; font-size: 12px;
    color: var(--ink-dim); border-left: 2px solid var(--hairline); }
  .ex:hover { color: var(--ink); border-left-color: var(--cyan); }
  .qecho { margin: 0 0 8px; font-size: 12px; line-height: 1.5; color: var(--ink-dim); overflow-wrap: anywhere; }
  .ans { margin: 0 0 12px; font-size: 14px; line-height: 1.6; }
  .scope { margin: 0 0 18px; font-size: 10px; line-height: 1.7; letter-spacing: 0.08em; color: var(--ink-dim); }
  .ref { display: flex; gap: 10px; width: 100%; padding: 8px 8px; text-align: left; border-left: 2px solid transparent; }
  .ref:hover { background: rgba(56,208,227,0.05); }
  .ref.on { background: rgba(56,208,227,0.09); border-left-color: var(--cyan); }
  .rt, .at { flex: 0 0 auto; font-size: 11px; color: var(--ink-dim); font-variant-numeric: tabular-nums; }
  .rt { width: 74px; }
  .rm { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .rn { font-size: 11px; letter-spacing: 0.08em; }
  .rs { font-size: 11px; color: var(--ink-dim); }
  .refbox { display: flex; flex-direction: column; align-items: flex-start; gap: 8px; padding: 8px 8px 14px; }
  .refbox img { width: 100%; max-height: 220px; object-fit: contain; background: #000; border: 1px solid var(--hairline); }
  .refbox p { margin: 0; font-size: 11px; color: var(--ink-dim); }

  /* briefing */
  .bh { display: flex; align-items: center; gap: 14px; margin-bottom: 18px; }
  .bh .ck { margin: 0; }
  .seg { display: flex; border: 1px solid var(--hairline); }
  .seg button { padding: 5px 12px; font-size: 11px; color: var(--ink-dim); }
  .seg button.on { background: rgba(56,208,227,0.12); color: var(--cyan); }
  .made { font-size: 10px; color: var(--ink-dim); }
  .btext { transition: opacity 200ms; } .btext.stale { opacity: 0.45; }
  .btext h1 { margin: 0 0 10px; font-size: clamp(24px, 2.3vw, 36px); font-weight: 500; line-height: 1.15; text-wrap: balance; }
  .sum { margin: 0 0 20px; max-width: 70ch; font-size: 14px; line-height: 1.7; color: var(--ink); }
  .tiles { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); border-top: 1px solid var(--hairline); }
  .tile { display: grid; grid-template-columns: auto 1fr; align-items: baseline; column-gap: 8px; padding: 10px 8px 4px 0; }
  .tv { font-family: var(--font-display); font-size: 22px; }
  .td { font-size: 10px; letter-spacing: 0.04em; color: var(--ink-dim); white-space: nowrap; }
  .tl { order: 3; grid-column: 1 / -1; font-size: 10px; letter-spacing: 0.1em; color: var(--ink-dim); }
  .cmp { margin: 4px 0 14px; font-size: 10px; letter-spacing: 0.1em; color: var(--ink-dim); }

  .shift { margin-bottom: 24px; }
  .bars { display: flex; gap: 2px; height: 56px; border-bottom: 1px solid var(--hairline); }
  .bars.al { height: 18px; }
  .slot { flex: 1; display: flex; align-items: flex-end; justify-content: center; }
  .slot.hot { background: rgba(236,236,236,0.07); }
  .be, .ba { width: 100%; max-width: 24px; }
  .be { background: var(--ink-dim); } .ba { background: var(--amber); }
  .axis { display: flex; justify-content: space-between; padding-top: 6px; font-size: 10px; letter-spacing: 0.08em; color: var(--ink-dim); }
  .read { color: var(--ink); }
  .sw { display: inline-block; width: 8px; height: 8px; margin: 0 5px 0 8px; }
  .sw.e { background: var(--ink-dim); } .sw.a { background: var(--amber); }

  .notable, .plain, .xi { list-style: none; margin: 0; padding: 0; }
  .notable { margin-bottom: 22px; }
  .notable li { display: flex; align-items: baseline; gap: 14px; padding: 9px 0 9px 12px; border-left: 2px solid var(--ink-dim);
    margin-bottom: 4px; font-size: 13px; line-height: 1.55; }
  .notable .n-warning { border-left-color: var(--amber); }
  .notable .n-critical { border-left-color: var(--scarlet); background: rgba(225,6,0,0.06); }
  .nt { flex: 1; } .nc { flex: 0 0 auto; padding-right: 8px; font-size: 11px; color: var(--cyan); }
  .nc:hover { text-decoration: underline; }
  .two { display: grid; grid-template-columns: 1.4fr 1fr; gap: 28px; margin-bottom: 22px; }
  .plain li { font-size: 13px; line-height: 1.55; padding: 0 0 7px 14px; position: relative; }
  .plain li::before { content: ''; position: absolute; left: 0; top: 0.65em; width: 5px; height: 5px; border: 1px solid var(--cyan); }
  .prof { border-top: 1px solid var(--hairline); padding-top: 16px; }
  .cams { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
  .cam { padding: 5px 10px; border: 1px solid var(--hairline); color: var(--ink-dim); font-size: 11px; }
  .cam:hover { color: var(--ink); } .cam.on { border-color: var(--cyan); color: var(--cyan); }
  .prow { margin: 0 0 8px; font-size: 12px; line-height: 1.55; color: var(--ink-dim); }
  .prow b { margin-right: 10px; font-size: 10px; font-weight: 500; color: var(--ink); }

  /* activity */
  .budget { margin-bottom: 14px; padding-bottom: 12px; border-bottom: 1px solid var(--hairline); }
  .meter { display: grid; grid-template-columns: 74px 1fr 62px; align-items: center; gap: 8px; margin-bottom: 7px; }
  .mk, .mv { font-size: 10px; color: var(--ink-dim); } .mk { letter-spacing: 0.1em; }
  .mv { text-align: right; font-variant-numeric: tabular-nums; color: var(--ink); }
  .mb { height: 4px; background: var(--hairline); }
  .mf { display: block; height: 100%; background: var(--jade); } .mf.full { background: var(--amber); }
  .mnote { margin: 8px 0 0; font-size: 10px; line-height: 1.6; letter-spacing: 0.08em; color: var(--ink-dim); }
  .arow { display: flex; gap: 10px; padding: 9px 0 9px 9px; border-left: 2px solid var(--hairline); margin-bottom: 3px; }
  .arow.t-act { border-left-color: var(--cyan); } .arow.t-warn { border-left-color: var(--amber); }
  .arow.t-crit { border-left-color: var(--scarlet); } .arow.t-calm { border-left-color: var(--jade); }
  .am { display: flex; flex-direction: column; align-items: flex-start; gap: 3px; min-width: 0; }
  .al2 { font-size: 10px; letter-spacing: 0.08em; } .acam { margin-left: 8px; color: var(--ink-dim); }
  .ax { font-size: 12px; line-height: 1.5; color: var(--ink-dim); overflow-wrap: anywhere; }

  /* EXPLAIN block, drawn inside the engine screens */
  .xp { display: flex; flex-direction: column; gap: 7px; padding: 10px 11px; border: 1px solid var(--hairline);
    background: #070b0f; }
  .xh { display: flex; align-items: center; gap: 8px; font-size: 10px; color: var(--ink-dim); }
  .xe { color: var(--cyan); } .xt { margin-left: auto; letter-spacing: 0.04em; }
  .xr { font-size: 10px; color: var(--ink-dim); } .xr:hover { color: var(--cyan); }
  .xw { margin: 0; font-size: 11px; color: var(--ink-dim); animation: pl 1.2s ease-in-out infinite; }
  .xtag { align-self: flex-start; padding: 2px 7px; border: 1px solid currentColor; font-size: 10px; color: var(--ink-dim); }
  .xtag.b-yes { color: var(--jade); } .xtag.b-no { color: var(--amber); }
  .xl { margin: 0; font-size: 12px; line-height: 1.55; color: var(--ink); }
  .xk { font-size: 10px; letter-spacing: 0.12em; color: var(--ink-dim); margin-top: 2px; }
  .xi li { padding: 0 0 6px 9px; border-left: 1px solid var(--hairline); font-size: 11px; line-height: 1.55; color: var(--ink-dim); }
  .xlv { margin-left: 6px; font-size: 10px; letter-spacing: 0.06em; color: var(--ink); }
  .xs { display: block; opacity: 0.8; }
  .xc { margin: 0; font-size: 11px; line-height: 1.55; color: var(--ink); }
  .xgo { padding: 8px 0; border: 1px solid var(--ink-dim); color: var(--ink-dim); font-size: 11px; }
  .xgo:hover:not(:disabled) { border-color: var(--cyan); color: var(--cyan); }
  .xn { margin: 0; font-size: 10px; line-height: 1.6; letter-spacing: 0.08em; color: var(--amber); }

  @media (min-width: 1700px) { .body { grid-template-columns: 380px minmax(0, 1fr) 370px; } }
  @media (max-width: 1000px) {
    .body { display: block; overflow-y: auto; }
    .col { overflow: visible; }
    .tiles { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  }
  @media (prefers-reduced-motion: reduce) { .ac, .wait, .xw { animation: none; } }
</style>
