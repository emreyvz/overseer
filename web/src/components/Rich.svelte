<script lang="ts">
  // Our own sentence with <b> parts, so a translation can move the emphasis with the words.
  // Never parses HTML: anything but <b> is shown as text.
  let { text }: { text: string } = $props()
  const parts = $derived(text.split(/<b>(.*?)<\/b>/))
</script>

{#each parts as p, i}{#if i % 2}<b>{p}</b>{:else}{p}{/if}{/each}
