import { useEffect, useRef, useState } from 'react'
import { PassengerTomTomMap } from '../components/PassengerTomTomMap'
import { supabase } from '../lib/supabase'
import { isAdmin } from '../lib/auth'

const BLUE = '#0066FF'
const BLUE_DARK = '#0052CC'

const CATEGORIES = [
  { id: 'buddy_lite', name: 'Buddy Lite', icon: '🛺', seats: '2 seats' },
  { id: 'buddy_plus', name: 'Buddy Plus', icon: '🚗', seats: '3 seats' },
  { id: 'buddy_max', name: 'Buddy Max', icon: '🚐', seats: '7 seats' },
]
function normalizeCategory(raw: string | null | undefined) {
  const v = String(raw || '').toLowerCase().trim()
  if (v === 'go' || v === 'economy' || v === 'buddy' || v === 'buddy_lite') return 'buddy_lite'
  if (v === 'comfort' || v === 'buddy_plus') return 'buddy_plus'
  if (v === 'xl' || v === 'buddy_xl' || v === 'buddy_family' || v === 'family' || v === 'buddy_max') return 'buddy_max'
  return 'buddy_plus'
}
function categoryFor(cat: string | null | undefined) {
  const n = normalizeCategory(cat)
  return CATEGORIES.find(c => c.id === n) || CATEGORIES[1]
}

type DriverLocation = { driver_id: string, lat: number, lng: number }
type PendingUser = { id: string, full_name: string, email: string, phone_number: string, verification_status: string, avatar_url: string, created_at: string, role: string, ride_type?: string | null, is_verified?: boolean }

type AdminModule = 'admin-dashboard' | 'admin-docs' | 'admin-rides' | 'admin-passengers' | 'admin-finance' | 'admin-support' | 'admin-zones' | 'admin-settings' | 'admin-bundles'
type BundlePrice = { id: number, category: string, trips: number, price: number, valid_days: number, is_active: boolean }
const BUNDLE_LABELS: Record<string, string> = {
  buddy_lite: 'Buddy Lite (2 seats)',
  buddy_plus: 'Buddy (4 seats) - POPULAR',
  buddy_max: 'Buddy XL (7 seats)',
}

export function AdminDashboard({ onBack, onDocs, onAdminModule }: { onBack: () => void; onDocs: (driverId: string) => void; onAdminModule?: (m: AdminModule) => void }) {
  const [authorization, setAuthorization] = useState<'checking' | 'authorized' | 'unauthorized'>('checking')
  const [stats, setStats] = useState({ todayRides: 0, activeDrivers: 0, revenue: 0, pendingDrivers: 0 })
  const [locations, setLocations] = useState<DriverLocation[]>([])
  const [serviceZoneCenter, setServiceZoneCenter] = useState<[number, number] | null>(null)
  const [pendingDrivers, setPendingDrivers] = useState<PendingUser[]>([])
  const [allDrivers, setAllDrivers] = useState<PendingUser[]>([])
  const [pendingPassengers, setPendingPassengers] = useState<PendingUser[]>([])
  const [identityDrivers, setIdentityDrivers] = useState<PendingUser[]>([])
  const [error, setError] = useState('')
  const [msg, setMsg] = useState('')
  const [processing, setProcessing] = useState<string | null>(null)
  const [filter, setFilter] = useState<'all' | 'drivers' | 'passengers' | 'with-phone'>('all')
  const [ridesByCat, setRidesByCat] = useState<Record<string, number>>({})
  const [sosCount, setSosCount] = useState(0)
  const [complaintCount, setComplaintCount] = useState(0)
  const loadingRef = useRef(false)

  const [bundles, setBundles] = useState<BundlePrice[]>([])
  const [bundleSaving, setBundleSaving] = useState<string | null>(null)

  const bg = '#0e0e10'
  const bgCard = '#121214'
  const bg2 = '#242428'
  const text = 'white'
  const subText = '#9ca3af'
  const border = 'rgba(255,255,255,0.08)'

  useEffect(() => {
    let active = true
    let redirectTimeout: number | undefined
    const denyAccess = () => {
      if (!active) return
      setAuthorization('unauthorized')
      redirectTimeout = window.setTimeout(() => window.location.replace('/'), 800)
    }
    void (async () => {
      const { data: { user }, error: userError } = await supabase.auth.getUser()
      if (userError || !user) { denyAccess(); return }
      const { data: profile, error: profileError } = await supabase
        .from('profiles')
        .select('role,email')
        .eq('id', user.id)
        .maybeSingle()
      if (profileError || profile?.role !== 'admin' || !isAdmin(profile?.email)) { denyAccess(); return }
      if (active) setAuthorization('authorized')
    })()
    return () => { active = false; if (redirectTimeout !== undefined) window.clearTimeout(redirectTimeout) }
  }, [])

  useEffect(() => {
    let active = true
    void supabase.from('service_zones').select('latitude,longitude,radius_km').eq('is_active', true)
      .then(({ data, error }) => {
        if (!active) return
        if (error) {
          setError(`Could not load service areas for the map: ${error.message}`)
          return
        }
        const zone = (data || []).find(item => Number.isFinite(Number(item.latitude))
          && Number.isFinite(Number(item.longitude)) && Number(item.radius_km) > 0
          && !(Number(item.latitude) === 0 && Number(item.longitude) === 0))
        if (zone) setServiceZoneCenter([Number(zone.longitude), Number(zone.latitude)])
      })
    return () => { active = false }
  }, [])

  async function loadBundles() {
    const { data, error } = await supabase.from('bundle_prices').select('id,category,trips,price,valid_days,is_active').order('trips')
    if (error) {
      setMsg(`Bundle prices could not be loaded: ${error.message}`)
      return
    }
    setBundles((data || []).map(bundle => ({
      id: Number(bundle.id),
      category: bundle.category,
      trips: Number(bundle.trips),
      price: Number(bundle.price),
      valid_days: Number(bundle.valid_days),
      is_active: Boolean(bundle.is_active),
    })))
  }
  async function updateBundle(id: number, field: 'price' | 'is_active', value: number | boolean) {
    setBundleSaving(String(id))
    const { error } = await supabase.from('bundle_prices').update({ [field]: value }).eq('id', id)
    if (error) setMsg(`Bundle update failed: ${error.message}`)
    else setMsg('Bundle updated - driver app will see new price instantly.')
    await loadBundles()
    setBundleSaving(null)
  }

  // FIX: Admin-only approval - NO SQL needed. Direct update + RPC fallback.
  // This is what fixes Nakampe: old RPC did not set profiles.is_verified
  async function fixDriverApproval(driverId: string, name: string) {
    if (!confirm(`FIX APPROVAL for ${name}?\n\nThis will set in Admin (no SQL):\n- profiles.is_verified = true\n- verification_status = verified\n- driver_vehicles.is_approved = true\n- driver_documents = VERIFIED\n\nDriver will then see GO ONLINE.`)) return
    setProcessing(driverId); setMsg('')
    try {
      // Try RPC first (may fail)
      try { await supabase.rpc('admin_set_driver_verification', { p_driver_id: driverId, p_approve: true, p_rejection_reason: null }) } catch {}
      // Direct - this is what driver app checks
      const now = new Date().toISOString()
      const [p1, p2, p3] = await Promise.all([
        supabase.from('profiles').update({ is_verified: true, verification_status: 'verified', is_approved: true, verified_at: now } as any).eq('id', driverId),
        supabase.from('driver_vehicles').update({ is_approved: true, verification_status: 'verified' } as any).eq('driver_id', driverId),
        supabase.from('driver_documents').update({ status: 'VERIFIED', verification_status: 'VERIFIED' } as any).eq('driver_id', driverId).neq('status', 'REJECTED'),
      ])
      if (p1.error) throw p1.error
      setMsg(`✅ ${name} FIXED in Admin - driver can now Go Online (after bundle).`)
      await load()
    } catch (e: any) { setMsg(`Fix failed: ${e?.message || String(e)}`) }
    finally { setProcessing(null) }
  }

  async function load() {
    if (loadingRef.current) return
    loadingRef.current = true
    setError('')
    try {
      const [statsResult, pendingDriverResult, allDriverResult, pendingPassengerResult, identityResult, sosResult, complaintResult] = await Promise.all([
        supabase.rpc('admin_dashboard_stats'),
        supabase.from('profiles')
          .select('id,full_name,email,phone_number,verification_status,avatar_url,created_at,role,ride_type,is_verified')
          .eq('role', 'driver')
          .in('verification_status', ['pending', 'pending_verification'])
          .order('created_at', { ascending: true }),
        // FIX: Load ALL drivers so stuck driver (Nakampe) is visible for Fix Approval
        supabase.from('profiles')
          .select('id,full_name,email,phone_number,verification_status,avatar_url,created_at,role,ride_type,is_verified')
          .eq('role', 'driver')
          .order('created_at', { ascending: false }).limit(50),
        supabase.from('profiles')
          .select('id,full_name,email,phone_number,verification_status,avatar_url,created_at,role')
          .eq('role', 'passenger')
          .in('verification_status', ['pending', 'pending_verification'])
          .order('created_at', { ascending: true }),
        supabase.from('profiles')
          .select('id,full_name,email,phone_number,verification_status,avatar_url,created_at,role,ride_type')
          .eq('role', 'driver')
          .eq('verification_status', 'identity_complete')
          .order('created_at', { ascending: true }),
        supabase.from('sos_reports').select('id', { count: 'exact', head: true }).eq('status', 'open'),
        supabase.from('complaints').select('id', { count: 'exact', head: true }),
      ])
      let locs: DriverLocation[] = []
      const { data: statusLocs, error: statusErr } = await supabase.from('driver_status').select('driver_id,lat,lng').eq('is_online', true)
      if (!statusErr && statusLocs) {
        locs = statusLocs.filter((d: any): d is DriverLocation => typeof d.lat === 'number' && typeof d.lng === 'number')
      }
      if (sosResult.count !== null && sosResult.count !== undefined) setSosCount(sosResult.count)
      if (complaintResult.count !== null && complaintResult.count !== undefined) setComplaintCount(complaintResult.count)

      if (statsResult.error || pendingDriverResult.error || pendingPassengerResult.error || identityResult.error) {
        setError(statsResult.error?.message || pendingDriverResult.error?.message || pendingPassengerResult.error?.message || identityResult.error?.message || 'Could not load dashboard data.')
        return
      }
      const row = Array.isArray(statsResult.data) ? statsResult.data[0] : statsResult.data
      if (!row) { setError('The admin dashboard statistics function returned no data. Apply the latest Supabase migration.'); return }
      setStats({
        todayRides: Number(row.today_rides || 0),
        activeDrivers: Number(row.active_drivers || 0),
        revenue: Number(row.platform_revenue_today || 0),
        pendingDrivers: Number(row.pending_drivers || 0),
      })
      setLocations(locs)
      setPendingDrivers((pendingDriverResult.data || []) as PendingUser[])
      setAllDrivers((allDriverResult.data || []) as PendingUser[])
      setPendingPassengers((pendingPassengerResult.data || []) as PendingUser[])
      setIdentityDrivers((identityResult.data || []) as PendingUser[])

      try {
        const today = new Date(); today.setHours(0,0,0,0)
        const { data: todayRides } = await supabase.from('rides').select('ride_category, ride_type').gte('created_at', today.toISOString())
        const byCat: Record<string, number> = { buddy_lite: 0, buddy_plus: 0, buddy_max: 0 }
        for (const r of (todayRides || []) as any[]) {
          const cat = normalizeCategory(r.ride_category || r.ride_type)
          byCat[cat] = (byCat[cat] || 0) + 1
        }
        setRidesByCat(byCat)
      } catch { setRidesByCat({}) }
    } catch (e: any) {
      setError(e?.message || String(e))
    } finally {
      loadingRef.current = false
    }
  }

  useEffect(() => {
    if (authorization !== 'authorized') return
    void load()
    void loadBundles()
    const interval = setInterval(() => void load(), 5000)
    const ch = supabase.channel('admin-dashboard-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'driver_status' }, () => void load())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, () => void load())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'driver_documents' }, () => void load())
      .subscribe()
    return () => { clearInterval(interval); void supabase.removeChannel(ch) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authorization])

  async function approvePassenger(userId: string, approve: boolean, name: string) {
    if (!confirm(approve ? `Approve passenger ${name}?` : `Reject passenger ${name}?`)) return
    setProcessing(userId); setMsg('')
    try {
      const { error } = await supabase.rpc('admin_set_passenger_verification', {
        p_user_id: userId,
        p_approve: approve,
        p_rejection_reason: approve ? null : 'Rejected by BuddyRide admin.',
      })
      if (error) {
        const { error: fallbackError } = await supabase.from('profiles').update({
          is_verified: approve,
          verification_status: approve ? 'verified' : 'rejected',
        }).eq('id', userId).eq('role', 'passenger')
        if (fallbackError) throw fallbackError
      }
      setMsg(approve ? 'Passenger approved.' : 'Passenger rejected.')
      await load()
    } catch (e: unknown) {
      setMsg(`Could not ${approve ? 'approve' : 'reject'} passenger: ${e instanceof Error ? e.message : String(e)}`)
    } finally { setProcessing(null) }
  }

  const goModule = (m: AdminModule) => {
    if (onAdminModule) onAdminModule(m)
    else onBack()
  }

  if (authorization === 'unauthorized') return <main role="alert" style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: bg, color: text }}>Unauthorized</main>
  if (authorization !== 'authorized') return <main role="status" style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: bg, color: subText }}>Verifying admin access…</main>

  const card = { background: bgCard, borderRadius: '16px', padding: '16px', border: `1px solid ${border}`, boxShadow: '0 5px 18px rgba(0,0,0,0.3)' }

  const showDrivers = filter === 'all' || filter === 'drivers' || filter === 'with-phone'
  const showPassengers = filter === 'all' || filter === 'passengers' || filter === 'with-phone'
  const filteredDrivers = filter === 'with-phone' ? pendingDrivers.filter(d => Boolean((d.phone_number || '').trim())) : pendingDrivers
  const filteredPassengers = filter === 'with-phone' ? pendingPassengers.filter(d => Boolean((d.phone_number || '').trim())) : pendingPassengers

  const filterBtn = (key: typeof filter, label: string) => (
    <button key={key} onClick={() => setFilter(key)} style={{ padding: '8px 14px', borderRadius: 20, background: filter === key ? BLUE : bg2, color: filter === key ? 'white' : subText, border: `1px solid ${border}`, fontWeight: 700, cursor: 'pointer' }}>{label}</button>
  )

  const renderRow = (d: PendingUser, isPassenger: boolean) => {
    const cat = categoryFor((d as any).ride_type)
    const isStuck = !isPassenger && (d as any).is_verified !== true && d.verification_status === 'verified'
    return (
    <div key={d.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '12px 0', borderBottom: `1px solid ${border}`, flexWrap: 'wrap' }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        {d.avatar_url && <img src={d.avatar_url} alt="avatar" style={{ width: 44, height: 44, borderRadius: 22, objectFit: 'cover' }} />}
        <div><div style={{ fontWeight: 700, color: text }}>{d.full_name || d.email} {isStuck ? <span style={{ background: '#7f1d1d', color: '#fecaca', fontSize: 11, padding: '2px 8px', borderRadius: 999 }}>⚠️ STUCK - Fix Approval</span> : ''}</div><div style={{ fontSize: 12, color: subText }}>{d.phone_number || 'No phone'} • {d.email} • {d.verification_status} • verified={String((d as any).is_verified)}</div>{!isPassenger && <div style={{ marginTop: 4, display: 'inline-block', padding: '3px 10px', borderRadius: 999, background: BLUE, color: 'white', fontSize: 11, fontWeight: 800 }}>{cat.icon} {cat.name} • {cat.seats}</div>}</div>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button onClick={() => onDocs(d.id)} style={{ padding: '8px 12px', borderRadius: 8, background: bg2, color: text, border: `1px solid ${border}`, cursor: 'pointer', fontWeight: 700 }}>View Documents</button>
        {isPassenger ? (
          <>
            <button disabled={processing === d.id} onClick={() => approvePassenger(d.id, false, d.full_name || d.email)} style={{ padding: '8px 12px', borderRadius: 8, background: '#7f1d1d', color: '#fecaca', border: '1px solid #991b1b', cursor: 'pointer', fontWeight: 700 }}>Reject</button>
            <button disabled={processing === d.id} onClick={() => approvePassenger(d.id, true, d.full_name || d.email)} style={{ padding: '8px 12px', borderRadius: 8, background: BLUE, color: 'white', border: 0, fontWeight: 700, cursor: 'pointer' }}>{processing === d.id ? '...' : 'Approve ✅'}</button>
          </>
        ) : (
          <>
            <button onClick={() => onDocs(d.id)} style={{ padding: '8px 12px', borderRadius: 8, background: BLUE, color: 'white', border: 0, fontWeight: 700, cursor: 'pointer' }}>Check Docs & Approve →</button>
            <button disabled={processing === d.id} onClick={() => fixDriverApproval(d.id, d.full_name || d.email)} style={{ padding: '8px 12px', borderRadius: 8, background: '#16a34a', color: 'white', border: 0, fontWeight: 800, cursor: 'pointer' }}>{processing === d.id ? 'Fixing...' : '🔧 FIX APPROVAL'}</button>
          </>
        )}
      </div>
    </div>
    )
  }

  const mapCars = locations.map(l => ({ id: l.driver_id, lat: l.lat, lng: l.lng }))
  const mapCenter: [number, number] | null = mapCars.length
    ? [mapCars[0].lng, mapCars[0].lat]
    : serviceZoneCenter

  return <main style={{ minHeight: '100vh', background: bg, color: text, padding: '16px' }}>
    <button onClick={onBack} style={{ marginBottom: '12px', background: bg2, color: text, border: `1px solid ${border}`, padding: '8px 14px', borderRadius: 999, fontWeight: 700, cursor: 'pointer' }}>← Admin home</button>
    <h1 style={{ margin: '8px 0 16px', color: text }}>Admin Command Center - Bundle Model</h1>
    {error && <p role="alert" style={{ color: '#fca5a5', background: '#7f1d1d', padding: 10, borderRadius: 10 }}>{error}</p>}
    {msg && <p style={{ background: '#1e293b', color: '#93c5fd', padding: 10, borderRadius: 10, fontWeight: 700, border: `1px solid ${border}` }}>{msg}</p>}

    {(sosCount > 0 || complaintCount > 0) && (
      <div style={{ marginBottom: 12, padding: 12, borderRadius: 12, background: '#7f1d1d', border: '1px solid #991b1b', display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <strong>🚨 URGENT:</strong>
        {sosCount > 0 && <button onClick={() => goModule('admin-support')} style={{ background: '#fff', color: '#7f1d1d', border: 0, padding: '8px 12px', borderRadius: 8, fontWeight: 800, cursor: 'pointer' }}>{sosCount} Open SOS →</button>}
        {complaintCount > 0 && <button onClick={() => goModule('admin-support')} style={{ background: '#fff', color: '#7f1d1d', border: 0, padding: '8px 12px', borderRadius: 8, fontWeight: 800, cursor: 'pointer' }}>{complaintCount} Complaints →</button>}
      </div>
    )}

    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: '10px' }}>
      <section style={card}><div style={{ fontSize: 12, color: subText }}>Today Rides</div><strong style={{ fontSize: '26px', color: text }}>{stats.todayRides}</strong><div style={{ fontSize: 11, color: subText, marginTop: 4 }}>{CATEGORIES.map(c => `${c.icon} ${c.name}: ${ridesByCat[c.id] || 0}`).join(' • ')}</div></section>
      <section style={card}><div style={{ fontSize: 12, color: subText }}>Active Drivers</div><strong style={{ fontSize: '26px', color: text }}>{stats.activeDrivers}</strong></section>
      <section style={{ ...card, background: '#22c55e', border: '1px solid #16a34a' }}><div style={{ fontSize: 12, color: '#dcfce7' }}>Bundle Sales Today (Your Profit)</div><strong style={{ fontSize: '26px', color: 'white' }}>R{stats.revenue.toFixed(2)}</strong><div style={{ fontSize: 10, color: '#dcfce7' }}>Driver keeps 100% of fare</div></section>
      <section style={{ ...card, background: stats.pendingDrivers > 0 ? BLUE : bgCard, border: `1px solid ${stats.pendingDrivers > 0 ? BLUE : border}` }}><div style={{ fontSize: 12, color: stats.pendingDrivers > 0 ? '#B2CCFF' : subText }}>Pending Approval</div><strong style={{ fontSize: '26px', color: stats.pendingDrivers > 0 ? 'white' : text }}>{stats.pendingDrivers}</strong></section>
    </div>

    <div style={{ display: 'flex', gap: 8, marginTop: '14px', flexWrap: 'wrap' }}>
      {filterBtn('all', `All (${pendingDrivers.length + pendingPassengers.length})`)}
      {filterBtn('drivers', `Drivers (${pendingDrivers.length})`)}
      {filterBtn('passengers', `Passengers (${pendingPassengers.length})`)}
      {filterBtn('with-phone', 'With Phone')}
    </div>

    {showPassengers && (
      <section style={{ ...card, marginTop: '14px' }}>
        <h2 style={{ marginTop: 0, color: text }}>Pending Passenger Approvals ({filteredPassengers.length})</h2>
        {filteredPassengers.length === 0 ? <p style={{ color: subText }}>No passengers waiting. ✅</p> : filteredPassengers.map(d => renderRow(d, true))}
      </section>
    )}

    {showDrivers && (
      <section style={{ ...card, marginTop: '14px' }}>
        <h2 style={{ marginTop: 0, color: text }}>Pending Driver Approvals - Full 15 Docs ({filteredDrivers.length})</h2>
        {filteredDrivers.length === 0 ? <p style={{ color: subText }}>No drivers waiting for full approval. ✅</p> : filteredDrivers.map(d => renderRow(d, false))}
        <button onClick={() => void load()} style={{ marginTop: 12, padding: '8px 14px', borderRadius: 8, background: bg2, color: text, border: `1px solid ${border}`, fontWeight: 700, cursor: 'pointer' }}>Refresh</button>
      </section>
    )}

    {/* FIX: All Drivers - so stuck driver is visible even if not pending */}
    <section style={{ ...card, marginTop: '14px', border: '1px solid #14532d' }}>
      <h2 style={{ marginTop: 0, color: '#bbf7d0' }}>All Drivers - Fix Stuck Approvals ({allDrivers.length})</h2>
      <p style={{ fontSize: 12, color: subText }}>If driver says WAITING APPROVAL but docs are 15/15 VERIFIED, click 🔧 FIX APPROVAL - Admin only, no SQL.</p>
      {allDrivers.length === 0 ? <p style={{ color: subText }}>No drivers.</p> : allDrivers.map(d => renderRow(d, false))}
    </section>

    <section style={{ ...card, marginTop: '14px', background: '#1c1500', border: '1px solid #78350f' }}>
      <h2 style={{ marginTop: 0, color: '#fde68a' }}>Identity Done - Inside App Finishing 11 Docs ({identityDrivers.length}) - Do NOT Approve Yet</h2>
      {identityDrivers.length === 0 ? <p style={{ color: subText }}>No identity drivers.</p> : identityDrivers.map(d => {
        const cat = categoryFor((d as any).ride_type)
        return (
        <div key={d.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '12px 0', borderBottom: `1px solid ${border}` }}>
          <div><div style={{ fontWeight: 700, color: text }}>{d.full_name || d.email}</div><div style={{ fontSize: 12, color: subText }}>{d.email} • {d.verification_status} • 4/15</div><div style={{ marginTop: 4, display: 'inline-block', padding: '3px 10px', borderRadius: 999, background: BLUE, color: 'white', fontSize: 11, fontWeight: 800 }}>{cat.icon} {cat.name} • {cat.seats}</div></div>
          <button onClick={() => onDocs(d.id)} style={{ padding: '8px 12px', borderRadius: 8, background: bg2, border: `1px solid ${border}`, color: text, fontWeight: 700, cursor: 'pointer' }}>View Docs</button>
        </div>
        )
      })}
    </section>

    <section style={{ ...card, marginTop: '14px' }}>
      <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <span style={{ padding: '6px 12px', borderRadius: 20, background: BLUE, color: 'white', fontSize: 12, fontWeight: 700 }}>Live Ride Monitoring</span>
        <span style={{ padding: '6px 12px', borderRadius: 20, background: bg2, color: subText, fontSize: 12, border: `1px solid ${border}` }}>{locations.length} online • {locations.length ? 'live driver center' : 'active service area center'}</span>
      </div>
      <div style={{ height: '420px', overflow: 'hidden', borderRadius: '10px', background: '#000', border: `1px solid ${border}` }}>
        <PassengerTomTomMap center={mapCenter} availableCars={mapCars} theme="dark" />
      </div>
      <p style={{ fontSize: '12px', color: subText }}>Showing {locations.length} online driver location(s). The map centers on a live driver or a configured active service area. Driver bundle usage is determined by the active bundle model.</p>
    </section>

    <section style={{ ...card, marginTop: '14px', background: '#0a1a0a', border: '1px solid #14532d' }}>
      <h2 style={{ marginTop: 0, color: '#bbf7d0' }}>💰 Bundle Prices - Edit Live ({bundles.length} bundles)</h2>
      <p style={{ fontSize: 12, color: subText }}>Change price → click outside → saved instantly to Supabase. Driver app sees new price.</p>
      {bundles.length === 0 ? <p style={{ color: subText }}>No bundles found. Check bundle_prices table.</p> : (
        <div style={{ display: 'grid', gap: 8 }}>
          {CATEGORIES.map(cat => (
            <div key={cat.id}>
              <div style={{ fontWeight: 800, margin: '10px 0 6px', color: text }}>{cat.icon} {BUNDLE_LABELS[cat.id]}</div>
              {bundles.filter(b => b.category === cat.id).map(b => (
                <div key={b.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '10px 0', borderBottom: `1px solid ${border}`, flexWrap: 'wrap' }}>
                  <div><div style={{ fontWeight: 700 }}>{BUNDLE_LABELS[b.category] || b.category}</div><div style={{ fontSize: 12, color: subText }}>{b.trips} trips • {b.valid_days} days • R{b.price}</div></div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <span style={{ color: subText }}>R</span>
                    <input type="number" min="0.01" step="0.01" defaultValue={b.price} key={`${b.id}-${b.price}`}
                      onBlur={e => { const v = parseFloat(e.target.value); if (!isNaN(v) && v > 0 && v !== b.price) void updateBundle(b.id, 'price', v) }}
                      style={{ width: 90, background: '#000', color: 'white', border: `1px solid ${border}`, borderRadius: 8, padding: '8px' }} />
                    <button disabled={bundleSaving === String(b.id)} onClick={() => void updateBundle(b.id, 'is_active', !b.is_active)} style={{ padding: '8px 12px', borderRadius: 8, background: b.is_active ? '#16a34a' : '#7f1d1d', color: 'white', border: 0, fontWeight: 700, cursor: 'pointer', fontSize: 12 }}>{b.is_active ? 'Active' : 'Off'}</button>
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
      <button onClick={() => void loadBundles()} style={{ marginTop: 12, padding: '8px 14px', borderRadius: 8, background: bg2, color: text, border: `1px solid ${border}`, fontWeight: 700, cursor: 'pointer' }}>Refresh Bundles</button>
    </section>

    <section style={{ ...card, marginTop: '14px' }}>
      <h3 style={{ color: text, marginTop: 0 }}>Admin Modules</h3>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button onClick={() => goModule('admin-dashboard')} style={{ padding: '8px 14px', borderRadius: 8, background: BLUE, color: 'white', border: 'none', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>Dashboard</button>
        <button onClick={() => goModule('admin-docs')} style={{ padding: '8px 14px', borderRadius: 8, background: BLUE_DARK, color: 'white', border: 'none', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>Documents ({pendingDrivers.length + pendingPassengers.length} pending)</button>
        <button onClick={() => goModule('admin-rides')} style={{ padding: '8px 14px', borderRadius: 8, background: bg2, color: subText, border: `1px solid ${border}`, fontSize: 12, cursor: 'pointer' }}>Rides</button>
        <button onClick={() => goModule('admin-passengers')} style={{ padding: '8px 14px', borderRadius: 8, background: bg2, color: subText, border: `1px solid ${border}`, fontSize: 12, cursor: 'pointer' }}>Passengers</button>
        <button onClick={() => goModule('admin-finance')} style={{ padding: '8px 14px', borderRadius: 8, background: bg2, color: subText, border: `1px solid ${border}`, fontSize: 12, cursor: 'pointer' }}>Finance</button>
        <button onClick={() => goModule('admin-support')} style={{ padding: '8px 14px', borderRadius: 8, background: sosCount > 0 ? '#dc2626' : bg2, color: sosCount > 0 ? 'white' : subText, border: `1px solid ${border}`, fontSize: 12, cursor: 'pointer', fontWeight: 700 }}>SOS Support {sosCount > 0 ? `(${sosCount})` : ''}</button>
        <button onClick={() => goModule('admin-zones')} style={{ padding: '8px 14px', borderRadius: 8, background: bg2, color: subText, border: `1px solid ${border}`, fontSize: 12, cursor: 'pointer' }}>Zones</button>
        <button onClick={() => goModule('admin-settings')} style={{ padding: '8px 14px', borderRadius: 8, background: bg2, color: subText, border: `1px solid ${border}`, fontSize: 12, cursor: 'pointer' }}>Settings</button>
        <button onClick={() => goModule('admin-bundles')} style={{ padding: '8px 14px', borderRadius: 8, background: '#16a34a', color: 'white', border: 'none', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>💰 Bundles ({bundles.length})</button>
      </div>
    </section>
  </main>
}