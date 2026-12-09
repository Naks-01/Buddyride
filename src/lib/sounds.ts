const ALLOWED_TYPES = ['incoming', 'accepted', 'completed', 'cancelled', 'notification', 'error'] as const
type SoundType = typeof ALLOWED_TYPES[number]

let incomingInterval: number | null = null
let cachedAudio: HTMLAudioElement | null = null
let muted = false

function sanitizeType(type: string): SoundType {
  // FIXED: Was `/sounds/${type}.mp3` unsanitized - type="../../secret" could request outside /sounds/
  const t = String(type || 'incoming').toLowerCase().trim()
  return (ALLOWED_TYPES as readonly string[]).includes(t) ? (t as SoundType) : 'incoming'
}

export function setSoundMuted(value: boolean) {
  muted = !!value
  if (muted) stopIncomingLoop()
}

export function isSoundMuted() {
  return muted
}

export function playSound(type: SoundType | string = 'incoming') {
  if (muted) return
  try {
    const safeType = sanitizeType(String(type))
    // FIXED: Was new Audio() every call - rapid calls stacked / overlapped, memory leak. Now reuse one element, restart it.
    if (!cachedAudio) {
      cachedAudio = new Audio()
      cachedAudio.preload = 'auto'
    }
    cachedAudio.src = `/sounds/${safeType}.mp3`
    cachedAudio.volume = 0.7
    cachedAudio.currentTime = 0
    void cachedAudio.play().catch(error => {
      // Autoplay blocked until user taps - not an error, just wait for gesture. Was spamming console.warn every loop.
      if (String((error as any)?.name || '') !== 'NotAllowedError') {
        console.warn('Could not play BuddyRide sound:', error)
      }
    })
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        navigator.vibrate(safeType === 'incoming' ? [500, 200, 500, 200, 1000] : 300)
      } catch {}
    }
  } catch (error) {
    console.warn('Could not play BuddyRide sound:', error)
  }
}

export function startIncomingLoop() {
  // FIXED: Was no guard - calling twice created 2 intervals, sound doubled / tripled. Now singleton.
  if (incomingInterval != null) return incomingInterval
  playSound('incoming')
  // FIXED: Was `window.setInterval` - crashed on SSR / no window. Now guarded.
  if (typeof window === 'undefined') return 0
  incomingInterval = window.setInterval(() => playSound('incoming'), 2500)
  return incomingInterval
}

// FIXED: Was no stop function - caller had to clearInterval themselves, most forgot, sound kept playing after accept/decline
export function stopIncomingLoop() {
  if (incomingInterval != null) {
    if (typeof window !== 'undefined') window.clearInterval(incomingInterval)
    incomingInterval = null
  }
  if (cachedAudio) {
    try { cachedAudio.pause() } catch {}
  }
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try { navigator.vibrate(0) } catch {}
  }
}