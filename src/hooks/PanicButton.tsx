import { useState, useRef } from 'react'
import { supabase } from '../lib/supabase'

export function PanicButton({ rideId, lat, lng, userId }: { rideId: string, lat?: number | null, lng?: number | null, userId?: string }) {
  const [sending, setSending] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState('')
  const lastPanicRef = useRef(0)

  function dial10111() {
    // FIXED: Append to DOM - detached <a>.click() doesn't open dialer on some mobiles
    const a = document.createElement('a')
    a.href = 'tel:10111'
    a.style.display = 'none'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
  }

  async function panic() {
    // FIXED: Allow re-press after 10s - was locked forever after 1 press, can't re-call if still in danger
    if (sending) return
    const now = Date.now()
    if (sent && now - lastPanicRef.current < 10000) {
      setError('SOS already sent - wait 10s to send again.')
      return
    }
    lastPanicRef.current = now
    setSending(true)
    setError('')
    try {
      const validLat = typeof lat === 'number' && Number.isFinite(lat) && lat >= -90 && lat <= 90 ? lat : null
      const validLng = typeof lng === 'number' && Number.isFinite(lng) && lng >= -180 && lng <= 180 ? lng : null
      const { data: { user } } = await supabase.auth.getUser()
      const { error: logError } = await supabase.from('emergency_logs').insert({
        ride_id: rideId || null,
        user_id: userId || user?.id || null,
        lat: validLat,
        lng: validLng,
        status: 'triggered',
        created_at: new Date().toISOString(),
        source: 'panic_button',
      } as any)
      if (logError) throw logError
      setSent(true)
      const loc = validLat != null && validLng != null
        ? `https://www.google.com/maps?q=${validLat},${validLng}`
        : 'Location unavailable - open BuddyRide app'
      const msg = `🚨 BUDDYRIDE EMERGENCY! Trip ${rideId || 'unknown'} ${loc} - Please help. I need emergency assistance.`
      dial10111()
      setTimeout(() => window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank', 'noopener'), 800)
    } catch (e: any) {
      setError('Could not log emergency - calling 10111 anyway.')
      dial10111()
    } finally {
      setSending(false)
    }
  }

  return (
    <div>
      <button
        onClick={() => void panic()}
        disabled={sending}
        aria-label="Emergency SOS - call 10111"
        style={{ width: '100%', background: sent ? '#16A34A' : '#DC2626', color: 'white', border: 0, borderRadius: 12, padding: 14, fontWeight: 900, cursor: sending ? 'not-allowed' : 'pointer', opacity: sending ? 0.7 : 1 }}
      >
        {sent ? '✅ SOS SENT - TAP AGAIN IF STILL IN DANGER' : sending ? 'Sending SOS…' : '🆘 EMERGENCY SOS'}
      </button>
      {error && <p role="alert" style={{ color: '#DC2626', fontSize: 12, marginTop: 6, textAlign: 'center' }}>{error}</p>}
      {sent && <p style={{ color: '#067647', fontSize: 12, marginTop: 6, textAlign: 'center' }}>Emergency logged. Dialling 10111 + WhatsApp share opened. Stay safe.</p>}
    </div>
  )
}
export default PanicButton