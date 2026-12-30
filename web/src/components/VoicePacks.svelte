<script lang="ts">
  // The voice packs for speech recognition: the language in use has one, the others are optional.
  import { onMount, onDestroy } from 'svelte'
  import { tr, LANGUAGES, type Lang } from '../lib/i18n'
  import { api, type VoiceStatus } from '../lib/api'
  import { sfx } from '../lib/audio'

  let { lang }: { lang: Lang } = $props()
  let voice = $state<VoiceStatus | null>(null)
  let timer: ReturnType<typeof setTimeout> | undefined
  let closed = false

  const missing = $derived(voice?.packs.filter((p) => !p.installed && p.progress === null) ?? [])
  const names = (langs: Lang[]) => langs.map((l) => LANGUAGES[l].name).join(', ')

  async function refresh() {
    clearTimeout(timer)
    try { voice = await api.voice() } catch { return }
    if (!closed && voice.packs.some((p) => p.progress !== null)) timer = setTimeout(refresh, 700)
  }
  async function act(work: Promise<unknown>[]) {
    sfx('click', { volume: 0.25 })
    await Promise.allSettled(work)
    refresh()
  }
  $effect(() => { void lang; refresh() })   // choosing a language may have started its download
  onMount(refresh)
  onDestroy(() => { closed = true; clearTimeout(timer) })
</script>

{#if voice && !voice.supported}
  <div class="note">{tr('Voice commands are not available on this computer.')}</div>
{:else if voice}
  <div class="head"><span class="caps">{tr('VOICE PACKS')}</span>
    {#if missing.length > 1}
      <button class="caps" onclick={() => act(missing.map((p) => api.voiceGet(p.id)))}>{tr('DOWNLOAD ALL ({mb} MB)', { mb: missing.reduce((n, p) => n + p.mb, 0) })}</button>
    {/if}
  </div>
  <div class="note">{tr('Speech is recognised on this computer. The pack of your language is downloaded by itself; the others are optional.')}</div>
  <ul>
    {#each voice.packs as p (p.id)}
      <li class:on={p.langs.includes(lang)}>
        <span class="nm">{names(p.langs)}</span>
        {#if p.failed && p.progress === null}<span class="bad caps">{tr('DOWNLOAD FAILED')}</span>{/if}
        <span class="mb">{p.mb} MB</span>
        {#if p.progress !== null}<span class="pc">{Math.round(p.progress * 100)}%</span>
        {:else if p.installed}<button class="caps" onclick={() => act([api.voiceRemove(p.id)])}>{tr('REMOVE PACK')}</button>
        {:else}<button class="caps go" onclick={() => act([api.voiceGet(p.id)])}>{tr('DOWNLOAD PACK')}</button>{/if}
      </li>
    {/each}
    {#if voice.old_mb}
      <li><span class="nm">{tr('Old voice model, no longer used')}</span><span class="mb">{voice.old_mb} MB</span>
        <button class="caps" onclick={() => act([api.voiceRemove('old')])}>{tr('REMOVE PACK')}</button></li>
    {/if}
  </ul>
{/if}

<style>
  .head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .note { font-size: 10px; line-height: 1.4; opacity: 0.75; }
  ul { margin: 0; padding: 0; list-style: none; border: 1px solid rgba(255,255,255,0.1); }
  li { display: flex; align-items: center; gap: 10px; padding: 5px 8px; }
  li + li { border-top: 1px solid rgba(255,255,255,0.06); }
  .nm { flex: 1; min-width: 0; }
  li.on .nm { color: var(--ink); }
  li.on .nm::before { content: ''; display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: #2fa971; margin-inline-end: 7px; vertical-align: middle; }
  .mb { font-size: 10px; opacity: 0.7; white-space: nowrap; }
  .pc { min-width: 74px; text-align: center; color: #e0a02e; }
  .bad { font-size: 9px; color: var(--scarlet); }
  button { background: none; border: 1px solid rgba(255,255,255,0.16); color: var(--ink-dim); font: inherit; font-size: 9px; letter-spacing: 0.1em; padding: 4px 8px; min-width: 74px; cursor: pointer; }
  button.go { color: var(--ink); border-color: var(--ink-dim); }
  button:hover { color: var(--ink); border-color: var(--ink); }
</style>
