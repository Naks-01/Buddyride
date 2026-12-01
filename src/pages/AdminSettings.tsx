import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

type FareRule = { id: string, category: string, base_fare: number, per_km: number, per_min: number, min_fare: number, max_fare: number, commission_percent: number, active: boolean, _isNew?: boolean }
type BundlePrice = { category: 'buddy_lite' | 'buddy_plus' | 'buddy_max', trips: number, price: number, valid_days: number, is_active: boolean }

const BUNDLE_LABELS: Record<BundlePrice['category'], string> = {
  buddy_lite: 'Buddy Lite (2 seats)',
  buddy_plus: 'Buddy (4 seats) - POPULAR',
  buddy_max: 'Buddy XL (7 seats)',
}

export function AdminSettings({ onBack }: { onBack: () => void }) {
  const [rules, setRules] = useState<FareRule[]>([])
  const [bundles, setBundles] = useState<BundlePrice[]>([])
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [previewKm, setPreviewKm] = useState(5)
  const [previewMin, setPreviewMin] = useState(10)

  useEffect(() => {
    async function load() {
      const [fareRes, bundleRes] = await Promise.all([
        supabase.from('fare_rules').select('id,category,base_fare,per_km,per_min,min_fare,max_fare,commission_percent,active').order('category'),
        supabase.from('bundle_prices').select('category,trips,price,valid_days,is_active').order('trips'),
      ])
      if (fareRes.error) setMessage(`Could not load fare_rules: ${fareRes.error.message} — Run: UPDATE fare_rules SET commission_percent=0;`)
      else setRules((fareRes.data || []).map((r: any) => ({ id: r.id, category: r.category, base_fare: Number(r.base_fare ?? 0), per_km: Number(r.per_km ?? 0), per_min: Number(r.per_min ?? 0), min_fare: Number(r.min_fare ?? 0), max_fare: Number(r.max_fare ?? 0), commission_percent: 0, active: r.active ?? true })))
      if (bundleRes.error) setMessage((prev) => prev + ` | Bundle prices: ${bundleRes.error.message}`)
      else setBundles((bundleRes.data || []).map((b: any) => ({ category: b.category, trips: Number(b.trips), price: Number(b.price), valid_days: Number(b.valid_days), is_active: Boolean(b.is_active) })))
      setLoading(false)
    }
    void load()
  }, [])

  async function save() {
    setSaving(true); setMessage('')
    const invalid = rules.find(c => [c.base_fare, c.per_km, c.per_min, c.min_fare, c.max_fare].some(v => Number.isNaN(v) || v < 0) || (c.max_fare > 0 && c.min_fare > c.max_fare) || !c.category.trim())
    if (invalid) { setMessage(`Check ${invalid.category || 'a category'}: All fares must be 0 or more, Min cannot be > Max (0 = no cap), name cannot be empty.`); setSaving(false); return }
    const invalidBundle = bundles.find(b => !Number.isInteger(b.trips) || b.trips <= 0 || !Number.isFinite(b.price) || b.price <= 0 || !Number.isInteger(b.valid_days) || b.valid_days <= 0)
    if (invalidBundle) { setMessage(`Check ${BUNDLE_LABELS[invalidBundle.category]}: trips, price and validity must be greater than 0.`); setSaving(false); return }
    try {
      for (const r of rules) {
        const payload = { category: r.category.trim(), base_fare: r.base_fare, per_km: r.per_km, per_min: r.per_min, min_fare: r.min_fare, max_fare: r.max_fare, commission_percent: 0, active: r.active }
        if (r._isNew) { const { error, data } = await supabase.from('fare_rules').insert(payload as any).select('id').single(); if (error) throw error; if (data) r.id = data.id; r._isNew = false }
        else { const { error } = await supabase.from('fare_rules').update(payload as any).eq('id', r.id); if (error) throw error }
      }
      for (const b of bundles) {
        const { error } = await supabase.from('bundle_prices').update({
          trips: b.trips,
          price: b.price,
          valid_days: b.valid_days,
          is_active: b.is_active,
        }).eq('category', b.category)
        if (error) throw error
      }
      setMessage(`✅ Saved. Fare rules and bundle prices saved. Drivers keep 100% of fares.`)
    } catch (error) { setMessage(`Could not save: ${error instanceof Error ? error.message : String(error)}`) } finally { setSaving(false) }
  }

  function updateRule(id: string, field: 'category' | 'active' | 'base_fare' | 'per_km' | 'per_min' | 'min_fare' | 'max_fare', value: string | boolean) {
    setRules(current => current.map(r => {
      if (r.id !== id) return r
      if (field === 'category') return { ...r, category: String(value) }
      if (field === 'active') return { ...r, active: Boolean(value) }
      const num = value === '' ? 0 : Number(value)
      return { ...r, [field]: Number.isNaN(num) ? 0 : num }
    }))
  }
  function updateBundle(category: BundlePrice['category'], field: 'trips' | 'price' | 'valid_days' | 'is_active', value: string | boolean) {
    setBundles(current => current.map(b => {
      if (b.category !== category) return b
      if (field === 'is_active') return { ...b, is_active: Boolean(value) }
      const num = value === '' ? 0 : Number(value)
      return { ...b, [field]: Number.isNaN(num) ? 0 : num }
    }))
  }
  function addRule() {
    setRules(prev => [...prev, { id: `new_${Date.now()}`, category: 'New Category', base_fare: 20, per_km: 8, per_min: 1, min_fare: 30, max_fare: 0, commission_percent: 0, active: true, _isNew: true }])
  }
  async function deleteRule(id: string) {
    const target = rules.find(r => r.id === id)
    if (!target || !confirm(`Delete fare ${target.category}?`)) return
    if (!target._isNew) { const { error } = await supabase.from('fare_rules').delete().eq('id', id); if (error) { setMessage(`Could not delete: ${error.message}`); return } }
    setRules(prev => prev.filter(r => r.id !== id)); setMessage('Fare deleted.')
  }

  const safePreviewKm = Number.isNaN(previewKm) ? 0 : previewKm
  const safePreviewMin = Number.isNaN(previewMin) ? 0 : previewMin
  function calcFare(c: FareRule) { const raw = c.base_fare + (c.per_km * safePreviewKm) + (c.per_min * safePreviewMin); const withMin = Math.max(raw, c.min_fare); return c.max_fare > 0 ? Math.min(withMin, c.max_fare) : withMin }

  return <main style={{ minHeight: '100vh', background: '#0f172a', color: 'white', padding: '16px' }}>
    <button onClick={onBack} style={{ background: '#334155', color: 'white', border: 0, padding: '8px 14px', borderRadius: 999, fontWeight: 700, cursor: 'pointer' }}>← Admin home</button>
    <h1>Fare & Bundle Settings - Bundle Model</h1>
    <p style={{ color: '#86efac', fontSize: 13 }}>Driver keeps 100% of fare • Your profit = Bundle sales only • Drivers receive the full trip fare</p>
    {loading ? <p>Loading fare_rules + bundle_prices…</p> : <>
      <section style={{ maxWidth: '720px', background: '#14532d', padding: '16px', borderRadius: '12px', marginBottom: '12px' }}>
        <h2 style={{ marginTop: 0 }}>Driver Fare Policy</h2>
        <p style={{ fontSize: 28, fontWeight: 800, margin: '4px 0' }}>No fare deductions</p>
        <p style={{ margin: '8px 0 0', fontSize: 13 }}>Driver keeps <strong>100%</strong> • Example: R100 ride = You get R0 from ride, Driver gets R100. You already got paid when driver bought bundle.</p>
      </section>
      <section style={{ maxWidth: '720px', background: '#1e293b', padding: '16px', borderRadius: '12px', marginBottom: '12px' }}>
        <h2 style={{ marginTop: 0 }}>🎫 Supabase Bundle Prices</h2>
        <p style={{ fontSize: 12, color: '#94a3b8', marginTop: 0 }}>Bundle prices and validity are stored in Supabase. Drivers retain 100% of fares; Paystack is used only to buy bundles.</p>
        {bundles.map(b => (
          <div key={b.category} style={{ background: '#0f172a', padding: '12px', borderRadius: '10px', marginBottom: '10px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(120px,1fr))', gap: '10px' }}>
            <strong>{BUNDLE_LABELS[b.category]}</strong>
            <label>Trips<input type="number" min="1" value={b.trips} onChange={e => updateBundle(b.category, 'trips', e.target.value)} style={{ display: 'block', width: '100%', padding: '10px', marginTop: '4px', borderRadius: 8, border: 0 }} /></label>
            <label>Price (R)<input type="number" min="0.01" step="0.01" value={b.price} onChange={e => updateBundle(b.category, 'price', e.target.value)} style={{ display: 'block', width: '100%', padding: '10px', marginTop: '4px', borderRadius: 8, border: 0 }} /></label>
            <label>Valid days<input type="number" min="1" value={b.valid_days} onChange={e => updateBundle(b.category, 'valid_days', e.target.value)} style={{ display: 'block', width: '100%', padding: '10px', marginTop: '4px', borderRadius: 8, border: 0 }} /></label>
            <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', gap: 6 }}>
              <label style={{ fontSize: 12 }}><input type="checkbox" checked={b.is_active} onChange={e => updateBundle(b.category, 'is_active', e.target.checked)} /> Active</label>
            </div>
          </div>
        ))}
        {bundles.length === 0 && <p style={{ color: '#94a3b8' }}>No bundles are configured in Supabase.</p>}
      </section>
      <section style={{ maxWidth: '720px', background: '#1e293b', padding: '16px', borderRadius: '12px', marginBottom: '12px' }}>
        <h2 style={{ marginTop: 0 }}>Fare Preview</h2>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <label>Distance (km)<input type="number" min="0" value={Number.isNaN(previewKm) ? '' : previewKm} onChange={e => setPreviewKm(e.target.value === '' ? 0 : Number(e.target.value))} style={{ display: 'block', width: 100, padding: 8, marginTop: 4, borderRadius: 8, border: 0 }} /></label>
          <label>Time (min)<input type="number" min="0" value={Number.isNaN(previewMin) ? '' : previewMin} onChange={e => setPreviewMin(e.target.value === '' ? 0 : Number(e.target.value))} style={{ display: 'block', width: 100, padding: 8, marginTop: 4, borderRadius: 8, border: 0 }} /></label>
        </div>
        <p style={{ fontSize: 12, color: '#94a3b8' }}>Polokwane example: CBD → Seshego ≈ 5km, 10 min • Set Max Fare to 0 = no cap • Driver keeps 100% of preview fare</p>
      </section>
      {rules.map(category => <section key={category.id} style={{ maxWidth: '720px', background: '#1e293b', padding: '16px', borderRadius: '12px', marginBottom: '12px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={{ marginTop: 0 }}>{category.category}</h2>
          <span style={{ background: '#0f172a', padding: '6px 12px', borderRadius: 20, fontWeight: 800 }}>Preview: R{calcFare(category).toFixed(2)} • Driver gets R{calcFare(category).toFixed(2)}</span>
        </div>
        <label style={{ display: 'block', marginBottom: '12px' }}><input type="checkbox" checked={category.active} onChange={event => updateRule(category.id, 'active', event.target.checked)} />{' '}Available to passengers</label>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(130px,1fr))', gap: '10px' }}>
          {([
            ['category', 'Category name'], ['base_fare', 'Base fare (R)'], ['per_km', 'Per kilometer (R)'], ['per_min', 'Per minute (R)'], ['min_fare', 'Minimum fare (R)'], ['max_fare', 'Maximum fare (R) - 0 = no cap'],
          ] as const).map(([field, label]) => <label key={field} style={{ display: 'block' }}>{label}<input type={field === 'category' ? 'text' : 'number'} min="0" step="0.5" value={category[field]} onChange={event => updateRule(category.id, field, event.target.value)} style={{ display: 'block', width: '100%', boxSizing: 'border-box', padding: '10px', marginTop: '4px', borderRadius: 8, border: 0 }} /></label>)}
        </div>
        <p style={{ fontSize: 12, color: '#94a3b8', margin: '10px 0 0' }}>Formula: R{category.base_fare} + (R{category.per_km} × {safePreviewKm}km) + (R{category.per_min} × {safePreviewMin}min) = R{calcFare(category).toFixed(2)} • Driver gets R{calcFare(category).toFixed(2)} (100%) • You get R0 from ride</p>
        <button onClick={() => void deleteRule(category.id)} style={{ marginTop: 10, padding: '6px 12px', borderRadius: 8, background: '#7f1d1d', color: 'white', border: 0, cursor: 'pointer' }}>Delete category</button>
      </section>)}
      {rules.length === 0 && <p style={{ color: '#94a3b8' }}>No fare rules yet. Add one below.</p>}
      <section style={{ maxWidth: '720px', background: '#1e293b', padding: '16px', borderRadius: '12px' }}>
        <p>Drivers receive 100% of the fare. Platform revenue comes from paid bundle purchases.</p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button onClick={addRule} style={{ marginTop: '14px', padding: '12px 20px', borderRadius: 10, background: '#0ea5e9', color: 'white', fontWeight: 800, border: 0, cursor: 'pointer' }}>+ Add Category</button>
          <button disabled={saving} onClick={() => void save()} style={{ marginTop: '14px', padding: '12px 20px', borderRadius: 10, background: '#22c55e', color: 'black', fontWeight: 800, border: 0, cursor: 'pointer' }}>{saving ? 'Saving…' : 'Save fare + bundle settings'}</button>
        </div>
      </section>
    </>}
    {message && <p role={message.startsWith('Could not') || message.startsWith('Check') ? 'alert' : 'status'} style={{ color: message.startsWith('Could not') ? '#fca5a5' : '#86efac' }}>{message}</p>}
  </main>
}