/** Reads design tokens from CSS custom properties (single source of truth: style.css :root). */
const cache = new Map<string, string>();
export function css(name: string): string {
  let v = cache.get(name);
  if (!v) {
    v = getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#ff00ff';
    cache.set(name, v);
  }
  return v;
}
