<script lang="ts">
  // One choice for the interface, the operator's voice and what the AI writes.
  import { tr, lang, setLanguage, LANGUAGES, type Lang } from '../lib/i18n'
  import { savePrefs } from '../lib/speech'
  import { api } from '../lib/api'

  async function choose(e: Event) {
    const l = (e.currentTarget as HTMLSelectElement).value as Lang
    savePrefs({ lang: l })
    await api.voiceGet(l).catch(() => { /* offline: the first voice command asks again */ })
    setLanguage(l)
  }
</script>

<label class="lp">
  <span class="caps">{tr('LANGUAGE')}</span>
  <select value={lang} onchange={choose}>
    {#each Object.entries(LANGUAGES) as [k, l]}<option value={k} lang={l.bcp}>{l.name}</option>{/each}
  </select>
</label>

<style>
  .lp { display: inline-flex; align-items: center; gap: 8px; font-size: var(--fs-micro); color: var(--ink-dim); }
  select { background: #000; border: 1px solid var(--hairline); color: var(--ink); font: inherit; padding: 5px 8px; cursor: pointer; }
  select:focus-visible { border-color: var(--ink); outline: none; }
</style>
