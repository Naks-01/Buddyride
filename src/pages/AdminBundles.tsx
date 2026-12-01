import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

type Bundle = {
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
  const [savedBundles, setSavedBundles] = useState<Bundle[]>([])
  const [loading, setLoading] = useState(true)
  const [savingCategory, setSavingCategory] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  async function load() {
    setLoading(true)
    setError('')
    const { data, error: loadError } = await supabase
      .from('bundle_prices')
      .select('category,trips,price,valid_days,is_active')
      .order('trips')
    if (loadError) {
      setError(loadError.message)
      setBundles([])
    } else {
      const loaded = (data || []).map(row => ({
        category: row.category as Bundle['category'],
        trips: Number(row.trips),
        price: Number(row.price),
        valid_days: Number(row.valid_days),
        is_active: Boolean(row.is_active),
      }))
      setBundles(loaded)
      setSavedBundles(loaded)
    }
    setLoading(false)
  }

  useEffect(() => { void load() }, [])

  async function saveBundle(category: Bundle['category'], field: 'trips' | 'price' | 'valid_days' | 'is_active', value: number | boolean) {
    const saved = savedBundles.find(item => item.category === category)
    if (saved && value === saved[field]) return
    if (field !== 'is_active') {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || (field !== 'price' && !Number.isInteger(value))) {
        setError(field === 'price' ? 'Enter a price greater than 0.' : 'Trips and validity must be positive whole numbers.')
        if (saved) setBundles(current => current.map(item => item.category === category ? { ...item, [field]: saved[field] } : item))
        return
      }
    }
    setSavingCategory(category)
    setError('')
    setMessage('')
    const { error: updateError } = await supabase
      .from('bundle_prices')
      .update({ [field]: value })
      .eq('category', category)
    setSavingCategory(null)
    if (updateError) {
      setError(updateError.message)
      if (saved) setBundles(current => current.map(item => item.category === category ? { ...item, [field]: saved[field] } : item))
      setSavingCategory(null)
      return
    } else {
      setMessage('Bundle saved.')
    }
    await load()
  }

  if (loading) return <div className="p-4">Loading bundles...</div>

  return (
    <div className="p-4 bg-zinc-950 text-white min-h-screen">
      <h1 className="text-2xl font-black mb-2">Bundle Prices - Edit Live</h1>
      <p className="text-gray-400 text-sm mb-4">Prices, trips, validity, and availability come from Supabase.</p>
      {error && <div role="alert" className="bg-red-900/50 text-red-200 p-3 rounded-xl mb-4 text-sm">{error}</div>}
      {message && <div role="status" className="bg-green-900/50 text-green-200 p-3 rounded-xl mb-4 text-sm">{message}</div>}

      <div className="grid gap-3">
        {bundles.map(bundle => (
          <div key={bundle.category} className="bg-zinc-900 p-3 rounded-xl flex items-center justify-between gap-3 flex-wrap">
            <div>
              <div className="font-bold">{LABELS[bundle.category]}</div>
              <div className="text-xs text-gray-500">{bundle.trips} trips • {bundle.valid_days} days • R{bundle.price}</div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <label className="text-xs text-gray-500">Trips</label>
              <input
                type="number"
                min={1}
                step={1}
                value={bundle.trips}
                onChange={event => setBundles(current => current.map(item => item.category === bundle.category ? { ...item, trips: Number(event.target.value) } : item))}
                onBlur={event => void saveBundle(bundle.category, 'trips', Number(event.target.value))}
                onKeyDown={event => { if (event.key === 'Enter') (event.target as HTMLInputElement).blur() }}
                disabled={savingCategory === bundle.category}
                className="w-16 bg-black border border-zinc-700 rounded-lg px-2 py-1 text-white"
              />
              <span className="text-gray-500">R</span>
              <input
                type="number"
                min={0.01}
                step="0.01"
                value={bundle.price}
                onChange={event => setBundles(current => current.map(item => item.category === bundle.category ? { ...item, price: Number(event.target.value) } : item))}
                onBlur={event => void saveBundle(bundle.category, 'price', Number(event.target.value))}
                onKeyDown={event => { if (event.key === 'Enter') (event.target as HTMLInputElement).blur() }}
                disabled={savingCategory === bundle.category}
                className="w-20 bg-black border border-zinc-700 rounded-lg px-2 py-1 text-white"
              />
              <label className="text-xs text-gray-500">Valid days</label>
              <input
                type="number"
                min={1}
                step={1}
                value={bundle.valid_days}
                onChange={event => setBundles(current => current.map(item => item.category === bundle.category ? { ...item, valid_days: Number(event.target.value) } : item))}
                onBlur={event => void saveBundle(bundle.category, 'valid_days', Number(event.target.value))}
                onKeyDown={event => { if (event.key === 'Enter') (event.target as HTMLInputElement).blur() }}
                disabled={savingCategory === bundle.category}
                className="w-16 bg-black border border-zinc-700 rounded-lg px-2 py-1 text-white"
              />
              <button
                onClick={() => void saveBundle(bundle.category, 'is_active', !bundle.is_active)}
                disabled={savingCategory === bundle.category}
                className={`px-3 py-1 rounded-full text-xs disabled:opacity-50 ${bundle.is_active ? 'bg-green-600' : 'bg-red-600'}`}
              >
                {savingCategory === bundle.category ? 'Saving...' : bundle.is_active ? 'Active' : 'Off'}
              </button>
            </div>
          </div>
        ))}
      </div>

      {bundles.length === 0 && !error && <p className="text-gray-500 text-sm mt-4">No bundles found. Check `bundle_prices` table.</p>}
      <div className="mt-6 text-xs text-gray-500">Edit a value and leave the field to save it to Supabase.</div>
    </div>
  )
}
