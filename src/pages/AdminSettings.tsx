import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

const BLUE = '#0066FF'
const BLUE_DARK = '#0052CC'
const BLUE_LIGHT = '#E6F0FF'

type FareRule = { id: string, category: string, base_fare: number, per_km: number, per_min: number, min_fare: number, max_fare: number, commission_percent: number, active: boolean, _isNew?: boolean }
type BundlePrice = { id: number, category: 'buddy_lite' | 'buddy_plus' | 'buddy_max', trips: number, price: number, valid_days: number, is_active: boolean }

const BUNDLE_LABELS: Record<BundlePrice['category'], string> = {
  buddy_lite: 'Buddy Lite (2 seats)',
  // FIXED: Was 4 seats - Buddy Plus = 3 seats
  buddy_plus: 'Buddy (3 seats) - POPULAR',
  buddy_max: 'Buddy XL (7 seats)',
}

// FIXED: Only these 3 categories exist in passenger/driver apps - free-text created dead fares
const ALLOWED_CATEGORIES = ['buddy_lite', 'buddy_plus', 'buddy_max'] as const
const CATEGORY_NAMES: Record<string, string> = {
  buddy_lite: 'Buddy Lite (2 seats)',
  buddy_plus: 'Buddy Plus (3 seats)',
  buddy_max: 'Buddy Max (7 seats)',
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
        supabase.from('bundle_prices').select('id,category,trips,price,valid_days,is_active').order('trips'),
      ])
      if (fareRes.error) setMessage(`Could not load fare_rules: ${fareRes.error.message} — Run: UPDATE fare_rules SET commission_percent=0;`)
      else setRules((fareRes.data || []).map((r: any) => ({ id: r.id, category: r.category, base_fare: Number(r.base_fare ?? 0), per_km: Number(r.per_km ?? 0), per_min: Number(r.per_min ?? 0), min_fare: Number(r.min_fare ?? 0), max_fare: Number(r.max_fare ?? 0), commission_percent: 0, active: r.active ?? true })))
      if (bundleRes.error) setMessage((prev) => prev + ` | Bundle prices: ${bundleRes.error.message}`)
      else setBundles((bundleRes.data || []).map((b: any) => ({ id: Number(b.id), category: b.category, trips: Number(b.trips), price: Number(b.price), valid_days: Number(b.valid_days), is_active: Boolean(b.is_active) })))
      setLoading(false)
    }
    void load()
  }, [])

  async function save() {
    setSaving(true); setMessage('')
    const invalid = rules.find(c => [c.base_fare, c.per_km, c.per_min, c.min_fare, c.max_fare].some(v => Number.isNaN(v) || v < 0) || (c.max_fare > 0 && c.min_fare > c.max_fare) || !c.category.trim())
    if (invalid) { setMessage(`Check ${invalid.category || 'a category'}: All fares must be 0 or more, Min cannot be > Max (0 = no cap), name cannot be empty.`); setSaving(false); return }
    // FIXED: Block duplicate / unknown categories - they would never match in passenger app
    const seen = new Set<string>()
    const dup = rules.find(r => { const k = r.category.trim().toLowerCase(); if (seen.has(k)) return true; seen.add(k); return false })
    if (dup) { setMessage(`Duplicate category: ${CATEGORY_NAMES[dup.category] || dup.category}. Each category can only have one fare rule.`); setSaving(false); return }
    const unknown = rules.find(r => !(ALLOWED_CATEGORIES as readonly string[]).includes(r.category.trim().toLowerCase()))
    if (unknown) { setMessage(`Unknown category: ${unknown.category}. Only Buddy Lite / Buddy Plus / Buddy Max are allowed.`); setSaving(false); return }
    try {
      for (const r of rules) {
        const payload = { category: r.category.trim(), base_fare: r.base_fare, per_km: r.per_km, per_min: r.per_min, min_fare: r.min_fare, max_fare: r.max_fare, commission_percent: 0, active: r.active }
        if (r._isNew) { const { error, data } = await supabase.from('fare_rules').insert(payload as any).select('id').single(); if (error) throw error; if (data) r.id = data.id; r._isNew = false }
        else { const { error } = await supabase.from('fare_rules').update(payload as any).eq('id', r.id); if (error) throw error }
      }
      setMessage(`✅ Saved fare rules. Bundle prices are locked. Drivers keep 100% of fares.`)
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
  function addRule() {
    // FIXED: Don't allow a 4th rule - only 3 real categories exist
    const used = new Set(rules.map(r => r.category.trim().toLowerCase()))
    const next = (ALLOWED_CATEGORIES as readonly string[]).find(c => !used.has(c))
    if (!next) { setMessage('All 3 categories already have fare rules. Edit them instead of adding.'); return }
    setRules(prev => [...prev, { id: `new_${Date.now()}`, category: next, base_fare: 20, per_km: 8, per_min: 1, min_fare: 30, max_fare: 0, commission_percent: 0, active: true, _isNew: true }])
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

  return <main style={{ minHeight: '100vh', background: '#F8F9FA', color: '#182230', padding: '16px', fontFamily: 'Inter, system-ui' }}>
    <button onClick={onBack} style={{ background: '#fff', color: '#182230', border: '1px solid #EDF0F3', padding: '8px 14px', borderRadius: 999, fontWeight: 700, cursor: 'pointer' }}>← Admin home</button>
    <h1>Fare & Bundle Settings - Bundle Model</h1>
    <p style={{ color: '#067647', fontSize: 13 }}>Driver keeps 100% of fare • Your profit = Bundle sales only • Drivers receive the full trip fare</p>
    {loading ? <p>Loading fare_rules + bundle_prices…</p> : <>
      <section style={{ maxWidth: '720px', background: BLUE, padding: '16px', borderRadius: '12px', marginBottom: '12px', color: 'white' }}>
        <h2 style={{ marginTop: 0 }}>Driver Fare Policy</h2>
        <p style={{ fontSize: 28, fontWeight: 800, margin: '4px 0' }}>No fare deductions</p>
        <p style={{ margin: '8px 0 0', fontSize: 13 }}>Trip fares are paid directly to drivers. BuddyRide revenue comes from driver bundle purchases.</p>
      </section>
      <section style={{ maxWidth: '720px', background: '#fff', padding: '16px', borderRadius: '12px', marginBottom: '12px', border: '1px solid #EDF0F3' }}>
        <h2 style={{ marginTop: 0 }}>🎫 Locked 30-Day Bundle Prices</h2>
        <p style={{ fontSize: 12, color: '#667085', marginTop: 0 }}>These BuddyRide prices are locked. They cannot be changed in Admin Settings.</p>
        {bundles.map(b => (
          <div key={b.id} style={{ background: '#F8F9FA', padding: '12px', borderRadius: '10px', marginBottom: '10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap', border: '1px solid #EDF0F3' }}>
            <strong>{BUNDLE_LABELS[b.category] || b.category}</strong>
            <span>{b.trips} trips • R{b.price} • {b.valid_days} days</span>
            <span style={{ color: b.is_active ? BLUE_DARK : '#B42318', fontWeight: 700 }}>{b.is_active ? 'Locked Active' : 'Locked Off'}</span>
          </div>
        ))}
        {bundles.length === 0 && <p style={{ color: '#667085' }}>No bundles are configured in Supabase.</p>}
      </section>
      <section style={{ maxWidth: '720px', background: '#fff', padding: '16px', borderRadius: '12px', marginBottom: '12px', border: '1px solid #EDF0F3' }}>
        <h2 style={{ marginTop: 0 }}>Fare Preview</h2>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <label>Distance (km)<input type="number" min="0" value={Number.isNaN(previewKm) ? '' : previewKm} onChange={e => setPreviewKm(e.target.value === '' ? 0 : Number(e.target.value))} style={{ display: 'block', width: 100, padding: 8, marginTop: 4, borderRadius: 8, border: '1px solid #D0D5DD' }} /></label>
          <label>Time (min)<input type="number" min="0" value={Number.isNaN(previewMin) ? '' : previewMin} onChange={e => setPreviewMin(e.target.value === '' ? 0 : Number(e.target.value))} style={{ display: 'block', width: 100, padding: 8, marginTop: 4, borderRadius: 8, border: '1px solid #D0D5DD' }} /></label>
        </div>
        <p style={{ fontSize: 12, color: '#667085' }}>Set Max Fare to 0 for no cap. Drivers keep the full fare for cash trips.</p>
      </section>
      {rules.map(category => <section key={category.id} style={{ maxWidth: '720px', background: '#fff', padding: '16px', borderRadius: '12px', marginBottom: '12px', border: '1px solid #EDF0F3' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={{ marginTop: 0 }}>{CATEGORY_NAMES[category.category] || category.category}</h2>
          <span style={{ background: BLUE_LIGHT, color: BLUE_DARK, padding: '6px 12px', borderRadius: 20, fontWeight: 800 }}>Preview: R{calcFare(category).toFixed(2)} • Driver gets R{calcFare(category).toFixed(2)}</span>
        </div>
        <label style={{ display: 'block', marginBottom: '12px' }}><input type="checkbox" checked={category.active} onChange={event => updateRule(category.id, 'active', event.target.checked)} />{' '}Available to passengers</label>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(130px,1fr))', gap: '10px' }}>
          <label style={{ display: 'block' }}>Category
            <select value={category.category} onChange={event => updateRule(category.id, 'category', event.target.value)} style={{ display: 'block', width: '100%', boxSizing: 'border-box', padding: '10px', marginTop: '4px', borderRadius: 8, border: '1px solid #D0D5DD', background: '#fff' }}>
              {ALLOWED_CATEGORIES.map(c => <option key={c} value={c}>{CATEGORY_NAMES[c]}</option>)}
            </select>
          </label>
          {([
            ['base_fare', 'Base fare (R)'], ['per_km', 'Per kilometer (R)'], ['per_min', 'Per minute (R)'], ['min_fare', 'Minimum fare (R)'], ['max_fare', 'Maximum fare (R) - 0 = no cap'],
          ] as const).map(([field, label]) => <label key={field} style={{ display: 'block' }}>{label}<input type="number" min="0" step="0.5" value={category[field]} onChange={event => updateRule(category.id, field, event.target.value)} style={{ display: 'block', width: '100%', boxSizing: 'border-box', padding: '10px', marginTop: '4px', borderRadius: 8, border: '1px solid #D0D5DD' }} /></label>)}
        </div>
        <p style={{ fontSize: 12, color: '#667085', margin: '10px 0 0' }}>Formula: R{category.base_fare} + (R{category.per_km} × {safePreviewKm}km) + (R{category.per_min} × {safePreviewMin}min) = R{calcFare(category).toFixed(2)} • Driver keeps the full fare.</p>
        <button onClick={() => void deleteRule(category.id)} style={{ marginTop: 10, padding: '6px 12px', borderRadius: 8, background: '#DC2626', color: 'white', border: 0, cursor: 'pointer' }}>Delete category</button>
      </section>)}
      {rules.length === 0 && <p style={{ color: '#667085' }}>No fare rules yet. Add one below.</p>}
      <section style={{ maxWidth: '720px', background: '#fff', padding: '16px', borderRadius: '12px', border: '1px solid #EDF0F3' }}>
        <p>Drivers receive 100% of the fare. Platform revenue comes from paid bundle purchases.</p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button onClick={addRule} style={{ marginTop: '14px', padding: '12px 20px', borderRadius: 10, background: BLUE, color: 'white', fontWeight: 800, border: 0, cursor: 'pointer' }}>+ Add Category</button>
          <button disabled={saving} onClick={() => void save()} style={{ marginTop: '14px', padding: '12px 20px', borderRadius: 10, background: BLUE, color: 'white', fontWeight: 800, border: 0, cursor: 'pointer' }}>{saving ? 'Saving…' : 'Save fare settings'}</button>
        </div>
      </section>
    </>}
    {message && <p role={message.startsWith('Could not') || message.startsWith('Check') ? 'alert' : 'status'} style={{ color: message.startsWith('Could not') ? '#B42318' : '#067647' }}>{message}</p>}
  </main>
}