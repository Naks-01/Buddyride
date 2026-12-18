import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

type Bundle = {
  id: number
  category: 'buddy_lite' | 'buddy_plus' | 'buddy_max'
  trips: number
  price: number
  valid_days: number
  is_active: boolean
}

const BLUE = '#0066FF'
const BLUE_LIGHT = '#E6F0FF'

const LABELS: Record<Bundle['category'], string> = {
  buddy_lite: 'Buddy Lite (2 seats)',
  buddy_plus: 'Buddy (4 seats) - POPULAR',
  buddy_max: 'Buddy XL (7 seats)',
}

// FIXED: Same order as DriverBundlePurchase - Lite -> Buddy -> XL inside each trips group
const CATEGORY_ORDER: Record<string, number> = {
  buddy_lite: 0,
  buddy_plus: 1,
  buddy_max: 2,
}

export default function AdminBundles() {
  const [bundles, setBundles] = useState<Bundle[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  async function load() {
    setLoading(true)
    setError('')
    const { data, error: loadError } = await supabase
      .from('bundle_prices')
      .select('id,category,trips,price,valid_days,is_active')
      .order('trips')
    if (loadError) {
      setError(loadError.message)
      setBundles([])
    } else {
      const loaded = (data || []).map(row => ({
        id: Number(row.id),
        category: row.category as Bundle['category'],
        trips: Number(row.trips),
        price: Number(row.price),
        valid_days: Number(row.valid_days),
        is_active: Boolean(row.is_active),
      }))
      .filter(b => Number.isFinite(b.id) && b.trips > 0 && b.price > 0 && b.valid_days > 0)
      // FIXED: Sort trips first, then Lite -> Buddy -> XL - was DB order only, groups looked random
      .sort((a, b) => {
        if (a.trips !== b.trips) return a.trips - b.trips
        return (CATEGORY_ORDER[a.category] ?? 99) - (CATEGORY_ORDER[b.category] ?? 99)
      })
      setBundles(loaded)
    }
    setLoading(false)
  }

  useEffect(() => { void load() }, [])

  if (loading) return <div style={{ padding: 16, background: '#F8F9FA', minHeight: '100dvh', color: '#667085' }}>Loading bundles...</div>

  return (
    <div style={{ padding: 16, background: '#F8F9FA', color: '#182230', minHeight: '100dvh', fontFamily: 'Inter, system-ui' }}>
      <h1 style={{ fontSize: 24, fontWeight: 900, margin: '0 0 8px' }}>Locked Bundle Catalog</h1>
      <p style={{ color: '#667085', fontSize: 14, margin: '0 0 16px' }}>The 30-day prices and trip tiers are locked and cannot be edited in this app.</p>
      {error && <div role="alert" style={{ background: '#FEF3F2', color: '#B42318', padding: 12, borderRadius: 12, marginBottom: 16, fontSize: 14 }}>{error}</div>}
      {message && <div role="status" style={{ background: '#ECFDF3', color: '#067647', padding: 12, borderRadius: 12, marginBottom: 16, fontSize: 14 }}>{message}</div>}

      <div style={{ display: 'grid', gap: 12 }}>
        {bundles.map(bundle => (
          <div key={bundle.id} style={{ background: '#fff', padding: 14, borderRadius: 14, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', border: '1px solid #EDF0F3' }}>
            <div>
              <div style={{ fontWeight: 800 }}>{LABELS[bundle.category] || bundle.category}</div>
              <div style={{ fontSize: 12, color: '#667085' }}>{bundle.trips} trips • {bundle.valid_days} days • R{bundle.price}</div>
            </div>
            <span style={{ padding: '6px 12px', borderRadius: 99, fontSize: 12, fontWeight: 800, background: bundle.is_active ? BLUE_LIGHT : '#FEF3F2', color: bundle.is_active ? BLUE : '#B42318' }}>
              {bundle.is_active ? 'Locked Active' : 'Locked Off'}
            </span>
          </div>
        ))}
      </div>

      {bundles.length === 0 && !error && <p style={{ color: '#667085', fontSize: 14, marginTop: 16 }}>No bundles found. Check `bundle_prices` table.</p>}
      <div style={{ marginTop: 24, fontSize: 12, color: '#98A2B3' }}>Catalog updates require a new Supabase migration and are blocked by database trigger.</div>
    </div>
  )
}