import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

// FIXED: Must match DriverHome - was 5, DriverHome is 50. Mismatch silently clamped 50 -> 5.
const MIN_KM = 2
const MAX_KM = 50
const BLUE = '#0066FF'

export function DriverPickupDistance({ driverId }: { driverId: string }) {
  const [distance, setDistance] = useState(2)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  useEffect(() => {
    async function load() {
      const { data } = await supabase.from('profiles').select('search_radius_km').eq('id', driverId).maybeSingle()
      if (data) {
        const v = Number((data as any).search_radius_km ?? 2)
        if (v >= MIN_KM && v <= MAX_KM) setDistance(v)
      }
    }
    if (driverId) void load()
  }, [driverId])

  async function save(newDist: number) {
    setSaving(true)
    setSaveError('')
    const clamped = Math.min(MAX_KM, Math.max(MIN_KM, newDist))
    const { error } = await supabase.from('profiles').update({
      search_radius_km: clamped,
    } as any).eq('id', driverId)
    setSaving(false)
    if (error) {
      setSaveError('Could not save pickup distance. Try again.')
      return
    }
    setDistance(clamped)
  }

  const pct = ((distance - MIN_KM) / (MAX_KM - MIN_KM)) * 100

  return (
    <div style={{ background: '#ffffff', borderRadius: 24, padding: 20, color: '#111827', maxWidth: 380, border: '1px solid #E4E7EC' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontWeight: 700, fontSize: 20 }}>Maximum pickup distance</span>
      </div>

      <div style={{ color: '#6b7280', fontSize: 14, marginTop: 12, lineHeight: 1.4 }}>
        Requests in range appear for manual Accept or Decline.
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 32, marginTop: 28 }}>
        <button
          onClick={() => distance > MIN_KM && void save(distance - 1)}
          disabled={distance <= MIN_KM}
          style={{ width: 64, height: 64, borderRadius: '50%', border: 0, background: '#F0F0F5', color: '#111827', fontSize: 32, cursor: 'pointer', opacity: distance <= MIN_KM ? 0.4 : 1 }}
        >
          —
        </button>
        <div style={{ textAlign: 'center', minWidth: 80 }}>
          <div style={{ fontSize: 56, fontWeight: 800 }}>{distance}</div>
          <div style={{ color: '#6b7280', fontSize: 18, marginTop: -4 }}>km</div>
        </div>
        <button
          onClick={() => distance < MAX_KM && void save(distance + 1)}
          disabled={distance >= MAX_KM}
          style={{ width: 64, height: 64, borderRadius: '50%', border: 0, background: '#F0F0F5', color: '#111827', fontSize: 32, cursor: 'pointer', opacity: distance >= MAX_KM ? 0.4 : 1 }}
        >
          +
        </button>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 28, padding: '0 8px' }}>
        <div style={{ color: BLUE, fontWeight: 700, display: 'flex', flexDirection: 'column', alignItems: 'center', lineHeight: 1 }}>
          <span style={{ fontSize: 20 }}>{MIN_KM}</span><span style={{ fontSize: 18, marginTop: 4 }}>min</span>
        </div>

        <div style={{ flex: 1, margin: '0 16px', position: 'relative', height: 40, display: 'flex', alignItems: 'center' }}>
          <div style={{ width: '100%', height: 6, background: '#E4E7EC', borderRadius: 999, position: 'relative' }}>
            <div style={{ width: `${pct}%`, height: 6, background: BLUE, borderRadius: 999 }} />
          </div>
          <div style={{
            position: 'absolute',
            left: `calc(${pct}% - 3px)`,
            top: 4,
            width: 6, height: 24, background: BLUE, borderRadius: 999
          }} />
          <div style={{
            position: 'absolute',
            left: `calc(${pct}% - 10px)`,
            bottom: -2,
            width: 0, height: 0,
            borderLeft: '10px solid transparent',
            borderRight: '10px solid transparent',
            borderBottom: `12px solid ${BLUE}`,
            transform: 'rotate(180deg)'
          }} />
        </div>

        <div style={{ color: '#6b7280', fontWeight: 700, display: 'flex', flexDirection: 'column', alignItems: 'center', lineHeight: 1 }}>
          <span style={{ fontSize: 20 }}>{MAX_KM}</span><span style={{ fontSize: 18, marginTop: 4 }}>max</span>
        </div>
      </div>

      {saving && <div style={{ fontSize: 11, color: BLUE, marginTop: 12, textAlign: 'center' }}>Saving...</div>}
      {saveError && <div role="alert" style={{ fontSize: 12, color: '#B42318', marginTop: 8, textAlign: 'center', fontWeight: 700 }}>{saveError}</div>}
    </div>
  )
}