<script lang="ts">
  import { tr } from '../../lib/i18n'
  // Left-edge "system alive" decor telemetry (brief §4.4). Ghost text.
  const ROWS = [
    '+0.0/VCM', '+0.1/VCM', '', ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => tr('INPUT_{n}', { n })), tr('INPUT_FEED'), '',
    ...[1, 2].map((n) => tr('DO{n} CTRL', { n })), tr('ADMIN_CTRL'), tr('[LOCKED]'), '', tr('CTL'), tr('SYS'), tr('SNS'),
  ]
</script>
<div class="tel caps" aria-hidden="true">
  {#each ROWS as r}<div class="row">{r}</div>{/each}
</div>
<style>
  .tel { position: absolute; left: 26px; top: 20%; z-index: var(--z-overlay);
    font-size: var(--fs-micro); letter-spacing: 0.1em; color: var(--ink-ghost); line-height: 1.65; pointer-events: none; }
  .row { height: 12px; }
</style>
