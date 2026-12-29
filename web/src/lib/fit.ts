/** Shrinks a centred bar when its texts are wider than the window: some languages need far more
 * room than English. The element keeps its own `translateX(-50%)`; `scale` comes on top of it. */
export function fitWidth(node: HTMLElement, margin = 24) {
  node.style.transformOrigin = 'left center'   // the left edge sits on the window's middle
  const fit = () => {
    const free = window.innerWidth - margin * 2
    node.style.scale = String(Math.min(1, free / node.offsetWidth))
  }
  const sizes = new ResizeObserver(fit)
  sizes.observe(node)
  window.addEventListener('resize', fit)
  fit()
  return { destroy() { sizes.disconnect(); window.removeEventListener('resize', fit) } }
}
