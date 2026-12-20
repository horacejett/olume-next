const PLAYBACK_RATES = [1, 1.25, 1.5, 2] as const

export function formatPlaybackTime(seconds: number): string {
  const safeSeconds = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  const hours = Math.floor(safeSeconds / 3_600)
  const minutes = Math.floor((safeSeconds % 3_600) / 60)
  const remainingSeconds = safeSeconds % 60
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(remainingSeconds).padStart(2, '0')}`
  }
  return `${String(minutes).padStart(2, '0')}:${String(remainingSeconds).padStart(2, '0')}`
}

export function resolveSeekTime(currentTime: number, delta: number, duration: number): number {
  return Math.min(Math.max(currentTime + delta, 0), Math.max(duration, 0))
}

export function getNextPlaybackRate(currentRate: number): number {
  const currentIndex = PLAYBACK_RATES.findIndex((rate) => rate === currentRate)
  return PLAYBACK_RATES[(currentIndex + 1) % PLAYBACK_RATES.length] ?? PLAYBACK_RATES[0]
}
