import olumeSymbol from '../../renderer/assets/olume-symbol.png?inline';
import wordmarkDark from '../../renderer/assets/splash/wordmark.png?inline';
import wordmarkLight from '../../renderer/assets/splash/wordmark-light.png?inline';
import type { AwayGuardAppearance } from '../../shared/awayGuard';

export const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!,
  );

export const PRIVACY_SCREEN_BRIGHT_MS = 10_000;
export const PRIVACY_SCREEN_DRIFT_INTERVAL_MS = 90_000;
export const PRIVACY_SCREEN_DRIFT_POSITIONS: ReadonlyArray<readonly [number, number]> = [
  [0, 0],
  [6, -4],
  [-5, 5],
  [4, 6],
  [-6, -3],
  [3, -6],
  [-3, 3],
  [6, 2],
];

export function privacyScreenDriftCss(step: number): string {
  const count = PRIVACY_SCREEN_DRIFT_POSITIONS.length;
  const [x, y] = PRIVACY_SCREEN_DRIFT_POSITIONS[((step % count) + count) % count]!;
  return `.drift{--drift-x:${x}vw;--drift-y:${y}vh}`;
}

export function awayGuardScreenHtml(
  status: string,
  hint: string,
  appearance: AwayGuardAppearance = 'default',
): string {
  if (appearance === 'black') {
    return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#000}
body{cursor:none}
</style></head><body></body></html>`;
  }
  const brightS = PRIVACY_SCREEN_BRIGHT_MS / 1000;
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#000;color:#e5e5e5}
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;user-select:none;cursor:none;display:grid;place-items:center;padding:40px}
.dim{animation:dim 1500ms ease-in-out ${brightS}s forwards}
.drift{transform:translate(var(--drift-x,0vw),var(--drift-y,0vh));transition:transform 2s ease-in-out}
main{width:min(1000px,80vw);display:flex;align-items:center;justify-content:center;gap:clamp(24px,4vw,72px)}
.hero{width:min(17vw,24vh,188px);height:auto;flex-shrink:0}
.copy{max-width:420px}
.wordmark{display:block;width:clamp(140px,15vw,200px);height:auto;margin-bottom:28px}
h1{font-size:clamp(20px,2vw,28px);font-weight:500;line-height:1.5;letter-spacing:-.02em;margin:0;text-wrap:balance}
p{font-size:14px;line-height:1.8;color:#a3a3a3;margin:16px 0 0;text-wrap:balance}
@keyframes dim{to{opacity:.3}}
@media(prefers-reduced-motion:reduce){.drift{transition:none}}
@media(max-aspect-ratio:1/1){main{flex-direction:column;gap:16px;text-align:center}.hero{width:min(26vw,20vh,160px)}.wordmark{margin:0 auto 20px}.copy{max-width:80vw}h1{font-size:20px}}
</style></head><body><div class="dim"><div class="drift"><main>
<img class="hero" src="${olumeSymbol}" alt="">
<section class="copy"><img class="wordmark" src="${wordmarkDark}" alt="OLUME">
<h1>${escapeHtml(status)}</h1><p>${escapeHtml(hint)}</p></section>
</main></div></div></body></html>`;
}

/** Bundled artwork only: the privacy partition never needs file or network access. */
export function privacyScreenHtml(status: string, hint: string): string {
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<style>
/* Isolated surface: mirrors the built-in surface/text semantic tokens. */
:root{color-scheme:light dark;--surface:#f8f8f6;--text-primary:#262626;--text-secondary:#737373}
@media(prefers-color-scheme:dark){:root{--surface:#1f1f1e;--text-primary:#d4d4d4;--text-secondary:#a3a3a3}}
*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;overflow:hidden;background:var(--surface);color:var(--text-primary)}
body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;user-select:none;display:grid;place-items:center;padding:40px}
main{width:min(1100px,92vw);display:flex;align-items:center;justify-content:center;gap:clamp(24px,4vw,72px)}
.hero{width:min(17vw,24vh,188px);height:auto;flex-shrink:0;animation:arrive 650ms ease-out both}
.copy{max-width:460px;animation:arrive 650ms 100ms ease-out both}
.wordmark{display:block;width:clamp(160px,18vw,230px);height:auto;margin-bottom:32px}
h1{font-size:clamp(21px,2.2vw,32px);font-weight:500;line-height:1.5;letter-spacing:-.02em;margin:0;text-wrap:balance}
p{font-size:14px;line-height:1.8;color:var(--text-secondary);margin:20px 0 0;text-wrap:balance}
@keyframes arrive{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}
@media(prefers-reduced-motion:reduce){.hero,.copy{animation:none}}
@media(max-aspect-ratio:1/1){main{flex-direction:column;gap:16px;text-align:center}.hero{width:min(26vw,20vh,160px)}.wordmark{margin:0 auto 20px}.copy{max-width:85vw}h1{font-size:22px}}
</style></head><body><main>
<img class="hero" src="${olumeSymbol}" alt="">
<section class="copy"><picture><source media="(prefers-color-scheme:dark)" srcset="${wordmarkDark}"><img class="wordmark" src="${wordmarkLight}" alt="OLUME"></picture>
<h1>${escapeHtml(status)}</h1><p>${escapeHtml(hint)}</p></section>
</main></body></html>`;
}
