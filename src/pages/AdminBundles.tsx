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

const LABELS: Record<Bundle['category'], string> = {
  buddy_lite: 'Buddy Lite (2 seats)',
  buddy_plus: 'Buddy (4 seats) - POPULAR',
  buddy_max: 'Buddy XL (7 seats)',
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
      setBundles(loaded)
    }
    setLoading(false)
  }

  useEffect(() => { void load() }, [])

  if (loading) return <div className="p-4">Loading bundles...</div>

  return (
    <div className="p-4 bg-zinc-950 text-white min-h-screen">
      <h1 className="text-2xl font-black mb-2">Locked Bundle Catalog</h1>
      <p className="text-gray-400 text-sm mb-4">The 30-day prices and trip tiers are locked and cannot be edited in this app.</p>
      {error && <div role="alert" className="bg-red-900/50 text-red-200 p-3 rounded-xl mb-4 text-sm">{error}</div>}
      {message && <div role="status" className="bg-green-900/50 text-green-200 p-3 rounded-xl mb-4 text-sm">{message}</div>}

      <div className="grid gap-3">
        {bundles.map(bundle => (
          <div key={bundle.id} className="bg-zinc-900 p-3 rounded-xl flex items-center justify-between gap-3 flex-wrap">
            <div>
              <div className="font-bold">{LABELS[bundle.category]}</div>
              <div className="text-xs text-gray-500">{bundle.trips} trips • {bundle.valid_days} days • R{bundle.price}</div>
            </div>
            <span className={bundle.is_active ? 'px-3 py-1 rounded-full text-xs bg-green-600' : 'px-3 py-1 rounded-full text-xs bg-red-600'}>
              {bundle.is_active ? 'Locked Active' : 'Locked Off'}
            </span>
          </div>
        ))}
      </div>

      {bundles.length === 0 && !error && <p className="text-gray-500 text-sm mt-4">No bundles found. Check `bundle_prices` table.</p>}
      <div className="mt-6 text-xs text-gray-500">Catalog updates require a new Supabase migration and are blocked by database trigger.</div>
    </div>
  )
}
