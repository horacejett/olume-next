export const LIGHTBOX_LAYER_SELECTOR =
  '[data-lightbox-layer], [data-text-lightbox-card], [data-mermaid-lightbox-overlay], [data-tool-payload-lightbox-overlay]';

/** True when any full-screen preview lightbox is mounted (optionally excluding one that contains a given node). */
export function hasOpenLightboxLayer(excludeContaining?: Node | null): boolean {
  const layers = document.querySelectorAll<HTMLElement>(LIGHTBOX_LAYER_SELECTOR);
  const foreground = layers.item(layers.length - 1);
  if (!foreground) return false;
  return !(excludeContaining && foreground.contains(excludeContaining));
}
