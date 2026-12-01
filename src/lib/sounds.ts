export function playSound(type = 'incoming') {
  try {
    const audio = new Audio(`/sounds/${type}.mp3`)
    audio.volume = 1
    void audio.play().catch(error => {
      console.warn('Could not play BuddyRide sound:', error)
    })
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate(type === 'incoming' ? [500, 200, 500, 200, 1000] : 300)
    }
  } catch (error) {
    console.warn('Could not play BuddyRide sound:', error)
  }
}

export function startIncomingLoop() {
  playSound('incoming')
  return window.setInterval(() => playSound('incoming'), 2500)
}
