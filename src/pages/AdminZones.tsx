import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

const BLUE = '#0066FF'

type Zone = { id: string, name: string, latitude: number, longitude: number, radius_km: number, is_active: boolean, _isNew?: boolean }

function slugify(name: string) {
  return name.toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `zone_${Date.now()}`
}

// FIXED: Limpopo bounds - was allowing any lat/lng on Earth, typo 23.9 vs -23.9 saved a zone in North Africa
const LIMPOPO = { latMin: -25.5, latMax: -22.0, lngMin: 27.0, lngMax: 32.5 }
function isInLimpopo(lat: number, lng: number) {
  return lat >= LIMPOPO.latMin && lat <= LIMPOPO.latMax && lng >= LIMPOPO.lngMin && lng <= LIMPOPO.lngMax
}

export function AdminZones({ onBack }: { onBack: () => void }) {
  const [zones, setZones] = useState<Zone[]>([])
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [deletedIds, setDeletedIds] = useState<string[]>([])
  const [loadedFromDb, setLoadedFromDb] = useState(false)
  const hasActiveCoverage = zones.some(zone => zone.is_active
    && Number.isFinite(zone.latitude) && Number.isFinite(zone.longitude)
    && Number.isFinite(zone.radius_km) && zone.radius_km > 0)

  useEffect(() => {
    async function load() {
      const { data, error } = await supabase.from('service_zones').select('*').order('name')
      if (error) {
        setMessage(`Could not load service zones: ${error.message}`)
      } else {
        const mapped = (data || []).map((z: any) => ({
          id: String(z.id),
          name: z.name,
          latitude: z.latitude == null ? Number.NaN : Number(z.latitude),
          longitude: z.longitude == null ? Number.NaN : Number(z.longitude),
          radius_km: (z.radius_km ?? (z as any).radius) == null ? Number.NaN : Number(z.radius_km ?? (z as any).radius),
          is_active: z.is_active !== undefined ? Boolean(z.is_active) : ((z.active ?? true) as boolean),
        }))
        setZones(mapped)
        setLoadedFromDb(true)
      }
      setLoading(false)
    }
    void load()
  }, [])

  function update(id: string, field: keyof Zone, value: string | boolean | number) {
    setZones(prev => prev.map(z => z.id === id ? { ...z, [field]: field === 'name' ? String(value) : field === 'is_active' ? Boolean(value) : (value === '' ? Number.NaN : Number(value)) } : z))
  }
  function addZone() {
    setZones(prev => [...prev, { id: `new_${Date.now()}`, name: '', latitude: Number.NaN, longitude: Number.NaN, radius_km: Number.NaN, is_active: false, _isNew: true }])
  }
  function removeZone(id: string) {
    if (!confirm('Delete this zone? This will remove it after you press Save Zones. Drivers using this zone must be moved first - Save will block if anyone still uses it.')) return
    const target = zones.find(z => z.id === id)
    setZones(prev => prev.filter(z => z.id !== id))
    if (target && !target._isNew) setDeletedIds(prev => prev.includes(id) ? prev : [...prev, id])
  }

  async function saveOne(z: Zone) {
    const base: any = { name: z.name.trim(), latitude: z.latitude, longitude: z.longitude, radius_km: z.radius_km, is_active: z.is_active, city: 'Limpopo', active: z.is_active }
    if (!z._isNew) {
      const { error } = await supabase.from('service_zones').update(base).eq('id', z.id)
      if (error) throw error
      return z.id
    }
    const slug = slugify(z.name)
    const duplicate = zones.filter(x => x.id !== z.id && slugify(x.name) === slug).length > 0
    const trySlug = duplicate ? `${slug}_${Date.now().toString().slice(-4)}` : slug
    let { error, data } = await supabase.from('service_zones').insert({ ...base, id: trySlug } as any).select('id').single()
    if (error && /invalid.*uuid|invalid input syntax|uuid/i.test(error.message)) {
      const retry = await supabase.from('service_zones').insert(base as any).select('id').single()
      error = retry.error
      data = retry.data
    }
    if (error) {
      if (/duplicate|already exists|unique/i.test(error.message)) {
        const { error: upErr, data: upData } = await supabase.from('service_zones').update(base).eq('id', trySlug).select('id').single()
        if (upErr) throw upErr
        return String(upData?.id || trySlug)
      }
      throw error
    }
    return String(data?.id || trySlug)
  }

  async function save() {
    setSaving(true)
    setMessage('')
    const invalid = zones.find(z => !z.name.trim() || [z.latitude, z.longitude, z.radius_km].some(v => !Number.isFinite(v)) || (z.latitude === 0 && z.longitude === 0) || z.latitude < -90 || z.latitude > 90 || z.longitude < -180 || z.longitude > 180 || z.radius_km <= 0 || z.radius_km > 100)
    if (invalid) { setMessage(`Check ${invalid.name || 'a zone'}: Name required, lat -90 to 90, lng -180 to 180, radius 0-100km.`); setSaving(false); return }
    // FIXED: Block zones outside Limpopo - typo lat 23.9 vs -23.9 used to save
    const outside = zones.find(z => !isInLimpopo(z.latitude, z.longitude))
    if (outside) { setMessage(`Check ${outside.name}: ${outside.latitude}, ${outside.longitude} is outside Limpopo (lat -25.5 to -22.0, lng 27.0 to 32.5). Did you miss the minus on latitude? Polokwane is -23.9, 29.45.`); setSaving(false); return }
    const names = zones.map(z => z.name.trim().toLowerCase())
    if (new Set(names).size !== names.length) { setMessage('Check: Two zones have the same name. Rename one.'); setSaving(false); return }
    try {
      // FIXED: Block delete if drivers still use the zone - was stranding drivers with dead zone IDs
      if (deletedIds.length) {
        const [profRes, vehRes] = await Promise.all([
          supabase.from('profiles').select('id,service_zones').in('service_zones', deletedIds as any),
          supabase.from('driver_vehicles').select('driver_id,service_zones').in('service_zones', deletedIds as any),
        ])
        // service_zones is an array column - .in() may not match array contents, so also check client-side via overlap query fallback
        let inUseCount = (profRes.data?.length || 0) + (vehRes.data?.length || 0)
        if (inUseCount === 0) {
          // Fallback: fetch all service_zones arrays and check overlap in JS (array-contains via Supabase varies by setup)
          const [allProf, allVeh] = await Promise.all([
            supabase.from('profiles').select('service_zones').not('service_zones', 'is', null).limit(1000),
            supabase.from('driver_vehicles').select('service_zones').not('service_zones', 'is', null).limit(1000),
          ])
          const all = [...(allProf.data || []), ...(allVeh.data || [])]
          inUseCount = all.filter((r: any) => Array.isArray(r.service_zones) && r.service_zones.some((z: string) => deletedIds.includes(String(z)))).length
        }
        if (inUseCount > 0) { setMessage(`Cannot delete zone(s) - ${inUseCount} driver(s)/profile(s) still use them. Move those drivers to another zone first, then delete.`); setSaving(false); return }
      }
      const updated: Zone[] = []
      for (const z of zones) {
        const newId = await saveOne(z)
        updated.push({ ...z, id: newId, _isNew: false })
      }
      setZones(updated)
      if (deletedIds.length) {
        const { error: deleteError } = await supabase.from('service_zones').delete().in('id', deletedIds)
        if (deleteError) throw new Error('Zones saved, but deleted zones could not be removed: ' + deleteError.message)
        setDeletedIds([])
      }
      setLoadedFromDb(true)
      setMessage('Zones saved ✓ - Covered areas updated. Ride matching does not yet enforce zone boundaries.')
    } catch (e: any) { setMessage('Could not save zones: ' + (e?.message || String(e))) } finally { setSaving(false) }
  }

  return (
    <main style={{ minHeight: '100vh', background: '#F8F9FA', color: '#182230', padding: '16px', fontFamily: 'Inter, system-ui' }}>
      <button onClick={onBack} style={{ background: '#fff', color: '#182230', border: '1px solid #EDF0F3', padding: '8px 14px', borderRadius: 8, cursor: 'pointer' }}>← Admin home</button>
      <h1>Service Zones ({zones.filter(z => z.is_active).length} active)</h1>
      {hasActiveCoverage ? <p style={{ fontSize: 13, color: '#067647', background: '#ECFDF3', padding: 10, borderRadius: 8 }}>Active service areas are loaded from the database.</p> : <p style={{ fontSize: 13, color: '#B54708' }}>No active service areas are configured. Add verified zone coordinates before enabling bookings.</p>}
      <p style={{ fontSize: 12, color: '#667085' }}>Fare prices are managed in Fare Categories. Service zones define covered areas only — matching does not yet enforce boundaries. All zones must be inside Limpopo (lat -25.5 to -22.0, lng 27.0 to 32.5).</p>
      {loadedFromDb && zones.length === 0 && <p style={{ fontSize: 12, color: '#667085' }}>No service zones exist in the database yet.</p>}
      {!loadedFromDb && !loading && !message && <p style={{ fontSize: 12, color: '#B54708' }}>Service-zone data has not been loaded from the database.</p>}
      {message && <p role={message.startsWith('Could not') || message.startsWith('Check') ? 'alert' : 'status'} style={{ color: (message.startsWith('Could not') || message.startsWith('Check') || message.startsWith('Cannot')) ? '#B42318' : '#067647' }}>{message}</p>}
      {loading ? <p>Loading zones...</p> : zones.map(zone => (
        <section key={zone.id} style={{ background: '#fff', border: zone.is_active ? '1px solid #EDF0F3' : '1px dashed #D0D5DD', padding: '16px', borderRadius: '12px', marginTop: '12px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <input value={zone.name} onChange={e => update(zone.id, 'name', e.target.value)} style={{ background: 'transparent', color: '#182230', border: 0, borderBottom: '1px solid #D0D5DD', fontSize: 18, fontWeight: 800, width: '70%' }} />
            <label style={{ fontSize: 13 }}><input type="checkbox" checked={zone.is_active} onChange={e => update(zone.id, 'is_active', e.target.checked)} /> Active</label>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(130px,1fr))', gap: 10, marginTop: 12 }}>
            <label style={{ fontSize: 12, color: '#667085' }}>Latitude
              <input type="number" step="0.0001" value={Number.isNaN(zone.latitude) ? '' : zone.latitude} onChange={e => update(zone.id, 'latitude', e.target.value)} style={{ display: 'block', width: '100%', boxSizing: 'border-box', padding: 10, marginTop: 4, borderRadius: 8, border: '1px solid #D0D5DD', background: '#fff', color: '#182230' }} />
            </label>
            <label style={{ fontSize: 12, color: '#667085' }}>Longitude
              <input type="number" step="0.0001" value={Number.isNaN(zone.longitude) ? '' : zone.longitude} onChange={e => update(zone.id, 'longitude', e.target.value)} style={{ display: 'block', width: '100%', boxSizing: 'border-box', padding: 10, marginTop: 4, borderRadius: 8, border: '1px solid #D0D5DD', background: '#fff', color: '#182230' }} />
            </label>
            <label style={{ fontSize: 12, color: '#667085' }}>Radius (km)
              <input type="number" step="0.1" value={Number.isNaN(zone.radius_km) ? '' : zone.radius_km} onChange={e => update(zone.id, 'radius_km', e.target.value)} style={{ display: 'block', width: '100%', boxSizing: 'border-box', padding: 10, marginTop: 4, borderRadius: 8, border: '1px solid #D0D5DD', background: '#fff', color: '#182230' }} />
            </label>
          </div>
          <p style={{ fontSize: 12, color: '#667085' }}>Covers ~{Math.round(Math.PI * zone.radius_km * zone.radius_km)} km² • ID: {zone.id}</p>
          {!isInLimpopo(zone.latitude, zone.longitude) && Number.isFinite(zone.latitude) && Number.isFinite(zone.longitude) && <p style={{ fontSize: 12, color: '#B42318', fontWeight: 700 }}>⚠️ Outside Limpopo - check latitude has minus (Polokwane -23.9, 29.45).</p>}
          <button onClick={() => removeZone(zone.id)} style={{ padding: '6px 12px', borderRadius: 8, background: '#DC2626', color: 'white', border: 0, cursor: 'pointer' }}>Delete Zone</button>
        </section>
      ))}
      <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
        <button onClick={addZone} style={{ padding: '12px 18px', borderRadius: 10, background: BLUE, color: 'white', fontWeight: 800, border: 0, cursor: 'pointer' }}>+ Add Zone</button>
        <button disabled={saving} onClick={() => void save()} style={{ padding: '12px 18px', borderRadius: 10, background: BLUE, color: 'white', fontWeight: 800, border: 0, cursor: 'pointer' }}>{saving ? 'Saving...' : 'Save Zones'}</button>
      </div>
    </main>
  )
}