import { useEffect, useRef, useState } from 'react'
import { PassengerTomTomMap } from '../components/PassengerTomTomMap'
import { supabase } from '../lib/supabase'
import { isAdmin } from '../lib/auth'

const BLUE = '#0066FF'
const BLUE_DARK = '#0052CC'
const GREEN = '#067647'
const GREEN_BG = '#ECFDF3'
const RED = '#B42318'
const RED_BG = '#FEF3F2'
const ORANGE = '#B54708'
const ORANGE_BG = '#FFFAEB'

const CATEGORIES = [
  { id: 'buddy_lite', name: 'Buddy Lite', icon: '🛺', seats: '2 seats' },
  { id: 'buddy_plus', name: 'Buddy Plus', icon: '🚗', seats: '4 seats' },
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
const PENDING_STATUSES = ['pending', 'pending_verification', 'submitted', 'under_review', 'in_review']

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

  const bg = '#F6F7F9'
  const bgCard = '#fff'
  const bg2 = '#F2F4F7'
  const text = '#182230'
  const subText = '#667085'
  const border = '#E9EDF2'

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
        if (error) { setError(`Could not load service areas for the map: ${error.message}`); return }
        const zone = (data || []).find(item => Number.isFinite(Number(item.latitude)) && Number.isFinite(Number(item.longitude)) && Number(item.radius_km) > 0 && !(Number(item.latitude) === 0 && Number(item.longitude) === 0))
        if (zone) setServiceZoneCenter([Number(zone.longitude), Number(zone.latitude)])
      })
    return () => { active = false }
  }, [])

  async function loadBundles() {
    const { data, error } = await supabase.from('bundle_prices').select('id,category,trips,price,valid_days,is_active').order('trips')
    if (error) { setMsg(`Bundle prices could not be loaded: ${error.message}`); return }
    setBundles((data || []).map(bundle => ({ id: Number(bundle.id), category: bundle.category, trips: Number(bundle.trips), price: Number(bundle.price), valid_days: Number(bundle.valid_days), is_active: Boolean(bundle.is_active) })))
  }

  async function fixDriverApproval(driverId: string, name: string) {
    if (!confirm(`FIX APPROVAL for ${name}?\n\nThis will set in Admin (no SQL):\n- profiles.is_verified = true\n- verification_status = verified\n- driver_vehicles.is_approved = true\n\nPending docs are NOT auto-approved.`)) return
    setProcessing(driverId); setMsg('')
    try {
      try { await supabase.rpc('admin_set_driver_verification', { p_driver_id: driverId, p_approve: true, p_rejection_reason: null }) } catch {}
      const now = new Date().toISOString()
      const [p1, p2, p3] = await Promise.all([
        supabase.from('profiles').update({ is_verified: true, verification_status: 'verified', is_approved: true, verified_at: now } as any).eq('id', driverId),
        supabase.from('driver_vehicles').update({ is_approved: true, verification_status: 'verified' } as any).eq('driver_id', driverId),
        supabase.from('driver_documents').update({ status: 'VERIFIED', verification_status: 'VERIFIED' } as any).eq('driver_id', driverId).in('status', ['VERIFIED', 'APPROVED', 'verified', 'approved']),
      ])
      if (p1.error) throw p1.error
      if (p2.error) throw new Error(`Vehicle approval failed: ${p2.error.message}`)
      if (p3.error) throw new Error(`Doc normalize failed: ${p3.error.message}`)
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
        supabase.from('profiles').select('id,full_name,email,phone_number,verification_status,avatar_url,created_at,role,ride_type,is_verified').eq('role', 'driver').in('verification_status', PENDING_STATUSES).order('created_at', { ascending: true }),
        supabase.from('profiles').select('id,full_name,email,phone_number,verification_status,avatar_url,created_at,role,ride_type,is_verified').eq('role', 'driver').order('created_at', { ascending: false }).limit(50),
        supabase.from('profiles').select('id,full_name,email,phone_number,verification_status,avatar_url,created_at,role').eq('role', 'passenger').in('verification_status', PENDING_STATUSES).order('created_at', { ascending: true }),
        supabase.from('profiles').select('id,full_name,email,phone_number,verification_status,avatar_url,created_at,role,ride_type').eq('role', 'driver').eq('verification_status', 'identity_complete').order('created_at', { ascending: true }),
        supabase.from('sos_reports').select('id', { count: 'exact', head: true }).eq('status', 'open'),
        supabase.from('complaints').select('id', { count: 'exact', head: true }),
      ])
      let locs: DriverLocation[] = []
      const { data: statusLocs, error: statusErr } = await supabase.from('driver_status').select('driver_id,lat,lng').eq('is_online', true)
      if (!statusErr && statusLocs) locs = statusLocs.filter((d: any): d is DriverLocation => typeof d.lat === 'number' && typeof d.lng === 'number')
      if (sosResult.count !== null && sosResult.count !== undefined) setSosCount(sosResult.count)
      if (complaintResult.count !== null && complaintResult.count !== undefined) setComplaintCount(complaintResult.count)
      if (statsResult.error || pendingDriverResult.error || pendingPassengerResult.error || identityResult.error) {
        setError(statsResult.error?.message || pendingDriverResult.error?.message || pendingPassengerResult.error?.message || identityResult.error?.message || 'Could not load dashboard data.')
        return
      }
      const row = Array.isArray(statsResult.data) ? statsResult.data[0] : statsResult.data
      if (!row) { setError('The admin dashboard statistics function returned no data. Apply the latest Supabase migration.'); return }
      setStats({ todayRides: Number(row.today_rides || 0), activeDrivers: Number(row.active_drivers || 0), revenue: Number(row.platform_revenue_today || 0), pendingDrivers: Number(row.pending_drivers || 0) })
      setLocations(locs)
      setPendingDrivers((pendingDriverResult.data || []) as PendingUser[])
      setAllDrivers((allDriverResult.data || []) as PendingUser[])
      setPendingPassengers((pendingPassengerResult.data || []) as PendingUser[])
      setIdentityDrivers((identityResult.data || []) as PendingUser[])
      try {
        const today = new Date(); today.setHours(0,0,0,0)
        const { data: todayRides } = await supabase.from('rides').select('ride_category, ride_type').gte('created_at', today.toISOString())
        const byCat: Record<string, number> = { buddy_lite: 0, buddy_plus: 0, buddy_max: 0 }
        for (const r of (todayRides || []) as any[]) { const cat = normalizeCategory(r.ride_category || r.ride_type); byCat[cat] = (byCat[cat] || 0) + 1 }
        setRidesByCat(byCat)
      } catch { setRidesByCat({}) }
    } catch (e: any) { setError(e?.message || String(e)) } finally { loadingRef.current = false }
  }

  useEffect(() => {
    if (authorization !== 'authorized') return
    void load(); void loadBundles()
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
      const { error } = await supabase.rpc('admin_set_passenger_verification', { p_user_id: userId, p_approve: approve, p_rejection_reason: approve ? null : 'Rejected by BuddyRide admin.' })
      if (error) {
        const { error: fallbackError } = await supabase.from('profiles').update({ is_verified: approve, verification_status: approve ? 'verified' : 'rejected' }).eq('id', userId).eq('role', 'passenger')
        if (fallbackError) throw fallbackError
      }
      setMsg(approve ? 'Passenger approved.' : 'Passenger rejected.')
      await load()
    } catch (e: unknown) { setMsg(`Could not ${approve ? 'approve' : 'reject'} passenger: ${e instanceof Error ? e.message : String(e)}`) } finally { setProcessing(null) }
  }

  const goModule = (m: AdminModule) => { if (onAdminModule) onAdminModule(m); else onBack() }

  if (authorization === 'unauthorized') return <main role="alert" style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: bg, color: text }}>Unauthorized</main>
  if (authorization !== 'authorized') return <main role="status" style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: bg, color: subText }}>Verifying admin access…</main>

  const card = { background: bgCard, borderRadius: '20px', padding: '18px', border: `1px solid ${border}`, boxShadow: '0 4px 16px rgba(20,33,50,.06)' }
  const showDrivers = filter === 'all' || filter === 'drivers' || filter === 'with-phone'
  const showPassengers = filter === 'all' || filter === 'passengers' || filter === 'with-phone'
  const filteredDrivers = filter === 'with-phone' ? pendingDrivers.filter(d => Boolean((d.phone_number || '').trim())) : pendingDrivers
  const filteredPassengers = filter === 'with-phone' ? pendingPassengers.filter(d => Boolean((d.phone_number || '').trim())) : pendingPassengers
  const filterBtn = (key: typeof filter, label: string) => (
    <button key={key} onClick={() => setFilter(key)} style={{ padding: '10px 18px', borderRadius: 999, background: filter === key ? BLUE : '#fff', color: filter === key ? 'white' : text, border: `1px solid ${filter === key ? BLUE : border}`, fontWeight: 800, fontSize: 13, cursor: 'pointer', boxShadow: filter === key ? '0 4px 12px rgba(0,102,255,.3)' : 'none' }}>{label}</button>
  )

  const renderRow = (d: PendingUser, isPassenger: boolean) => {
    const cat = categoryFor((d as any).ride_type)
    const isStuck = !isPassenger && (d as any).is_verified !== true && d.verification_status === 'verified'
    return (
    <div key={d.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '14px 0', borderBottom: `1px solid ${border}`, flexWrap: 'wrap' }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
        {d.avatar_url ? <img src={d.avatar_url} alt="avatar" style={{ width: 48, height: 48, borderRadius: '50%', objectFit: 'cover', border: `2px solid ${border}` }} /> : <div style={{ width: 48, height: 48, borderRadius: '50%', background: '#E6F0FF', display: 'grid', placeItems: 'center', fontSize: 20 }}>👤</div>}
        <div>
          <div style={{ fontWeight: 800, color: text, fontSize: 15 }}>{d.full_name || d.email} {isStuck ? <span style={{ background: RED_BG, color: RED, fontSize: 11, padding: '3px 9px', borderRadius: 999, marginLeft: 6 }}>⚠️ STUCK - Fix Approval</span> : ''}</div>
          <div style={{ fontSize: 12, color: subText, marginTop: 2 }}>{d.phone_number || 'No phone'} • {d.email}</div>
          <div style={{ marginTop: 6, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <span style={{ padding: '3px 10px', borderRadius: 999, background: bg2, color: subText, fontSize: 11, fontWeight: 700 }}>{d.verification_status}</span>
            {!isPassenger && <span style={{ padding: '3px 10px', borderRadius: 999, background: BLUE, color: 'white', fontSize: 11, fontWeight: 800 }}>{cat.icon} {cat.name} • {cat.seats}</span>}
          </div>
        </div>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <button onClick={() => onDocs(d.id)} style={{ padding: '10px 14px', borderRadius: 12, background: '#fff', color: text, border: `1px solid ${border}`, cursor: 'pointer', fontWeight: 700, fontSize: 13 }}>📄 Docs</button>
        {isPassenger ? (
          <>
            <button disabled={processing === d.id} onClick={() => approvePassenger(d.id, false, d.full_name || d.email)} style={{ padding: '10px 14px', borderRadius: 12, background: RED_BG, color: RED, border: '1px solid #FECDCA', cursor: 'pointer', fontWeight: 800, fontSize: 13 }}>Reject</button>
            <button disabled={processing === d.id} onClick={() => approvePassenger(d.id, true, d.full_name || d.email)} style={{ padding: '10px 16px', borderRadius: 12, background: GREEN, color: 'white', border: 0, fontWeight: 800, cursor: 'pointer', fontSize: 13 }}>{processing === d.id ? '...' : '✅ Approve'}</button>
          </>
        ) : (
          <>
            <button onClick={() => onDocs(d.id)} style={{ padding: '10px 14px', borderRadius: 12, background: BLUE, color: 'white', border: 0, fontWeight: 800, cursor: 'pointer', fontSize: 13 }}>Check Docs →</button>
            <button disabled={processing === d.id} onClick={() => fixDriverApproval(d.id, d.full_name || d.email)} style={{ padding: '10px 14px', borderRadius: 12, background: '#182230', color: 'white', border: 0, fontWeight: 800, cursor: 'pointer', fontSize: 13 }}>{processing === d.id ? 'Fixing...' : '🔧 FIX'}</button>
          </>
        )}
      </div>
    </div>
    )
  }

  const mapCars = locations.map(l => ({ id: l.driver_id, lat: l.lat, lng: l.lng }))
  void serviceZoneCenter
  // FIXED: No fake pin when 0 drivers
  const mapCenter: [number, number] | null = mapCars.length ? [mapCars[0].lng, mapCars[0].lat] : null

  return <main style={{ minHeight: '100vh', background: bg, color: text, padding: '0 0 40px', fontFamily: 'Inter, system-ui' }}>
    {/* BEAUTIFUL HEADER */}
    <div style={{ background: 'linear-gradient(135deg, #0066FF 0%, #0052CC 60%, #003EA8 100%)', color: 'white', padding: '20px 16px 24px', borderRadius: '0 0 28px 28px', boxShadow: '0 10px 30px rgba(0,102,255,.25)' }}>
      <div style={{ maxWidth: 1100, margin: '0 auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
          <div>
            <div style={{ fontSize: 11, letterSpacing: '0.14em', fontWeight: 800, color: '#B2CCFF' }}>BUDDYRIDE • ADMIN</div>
            <h1 style={{ margin: '6px 0 4px', fontSize: 26, fontWeight: 900, lineHeight: 1.1, color: 'white' }}>Admin Command Center</h1>
            <p style={{ margin: 0, fontSize: 13, color: '#DCE8FF' }}>👑 Welcome back — Driver keeps 100% of fare</p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
            <button onClick={() => void load()} style={{ padding: '9px 14px', borderRadius: 999, background: 'rgba(255,255,255,0.2)', color: 'white', border: '1px solid rgba(255,255,255,0.3)', fontWeight: 800, cursor: 'pointer', fontSize: 13 }}>↻ Refresh</button>
            <button onClick={onBack} style={{ padding: '9px 14px', borderRadius: 999, background: 'white', color: BLUE_DARK, border: 0, fontWeight: 800, cursor: 'pointer', fontSize: 13 }}>← Home</button>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
          <span style={{ padding: '6px 12px', borderRadius: 999, background: locations.length > 0 ? GREEN_BG : 'rgba(255,255,255,0.18)', color: locations.length > 0 ? GREEN : 'white', fontSize: 12, fontWeight: 800 }}>{locations.length > 0 ? `● ${locations.length} DRIVERS LIVE` : '○ NO DRIVERS ONLINE'}</span>
          {sosCount > 0 && <span style={{ padding: '6px 12px', borderRadius: 999, background: '#FEF3F2', color: RED, fontSize: 12, fontWeight: 800 }}>🚨 {sosCount} SOS OPEN</span>}
          {stats.pendingDrivers > 0 && <span style={{ padding: '6px 12px', borderRadius: 999, background: ORANGE_BG, color: ORANGE, fontSize: 12, fontWeight: 800 }}>⏳ {stats.pendingDrivers} WAITING APPROVAL</span>}
        </div>
      </div>
    </div>

    <div style={{ maxWidth: 1100, margin: '0 auto', padding: '16px' }}>
    {error && <p role="alert" style={{ color: RED, background: RED_BG, padding: 12, borderRadius: 14, fontWeight: 600 }}>{error}</p>}
    {msg && <p style={{ background: '#E6F0FF', color: BLUE_DARK, padding: 12, borderRadius: 14, fontWeight: 700, border: `1px solid ${border}` }}>{msg}</p>}

    {(sosCount > 0 || complaintCount > 0) && (
      <div style={{ marginBottom: 14, padding: 14, borderRadius: 16, background: RED_BG, border: '1px solid #FECDCA', display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <strong style={{ color: RED }}>🚨 URGENT:</strong>
        {sosCount > 0 && <button onClick={() => goModule('admin-support')} style={{ background: '#fff', color: RED, border: '1px solid #FECDCA', padding: '9px 14px', borderRadius: 999, fontWeight: 800, cursor: 'pointer' }}>{sosCount} Open SOS →</button>}
        {complaintCount > 0 && <button onClick={() => goModule('admin-support')} style={{ background: '#fff', color: RED, border: '1px solid #FECDCA', padding: '9px 14px', borderRadius: 999, fontWeight: 800, cursor: 'pointer' }}>{complaintCount} Complaints →</button>}
      </div>
    )}

    {/* STATS - Easy to read */}
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: '12px' }}>
      <section style={card}><div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ fontSize: 12, color: subText, fontWeight: 700 }}>TODAY RIDES</span><span style={{ fontSize: 20 }}>🚕</span></div><strong style={{ fontSize: '32px', color: text, lineHeight: 1 }}>{stats.todayRides}</strong><div style={{ fontSize: 11, color: subText, marginTop: 8 }}>{CATEGORIES.map(c => `${c.icon} ${c.name}: ${ridesByCat[c.id] || 0}`).join(' • ')}</div></section>
      <section style={card}><div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ fontSize: 12, color: subText, fontWeight: 700 }}>ACTIVE DRIVERS</span><span style={{ fontSize: 20 }}>🟢</span></div><strong style={{ fontSize: '32px', color: GREEN, lineHeight: 1 }}>{stats.activeDrivers}</strong><div style={{ fontSize: 11, color: subText, marginTop: 8 }}>Online right now</div></section>
      <section style={{ ...card, background: 'linear-gradient(135deg, #0066FF, #0052CC)', border: '1px solid #0066FF' }}><div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ fontSize: 12, color: '#B2CCFF', fontWeight: 700 }}>BUNDLE SALES TODAY</span><span style={{ fontSize: 20 }}>💰</span></div><strong style={{ fontSize: '32px', color: 'white', lineHeight: 1 }}>R{stats.revenue.toFixed(2)}</strong><div style={{ fontSize: 11, color: '#B2CCFF', marginTop: 8 }}>Your profit • Driver keeps 100% fare</div></section>
      <section style={{ ...card, background: stats.pendingDrivers > 0 ? ORANGE_BG : bgCard, border: `1px solid ${stats.pendingDrivers > 0 ? '#FEDF89' : border}` }}><div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ fontSize: 12, color: stats.pendingDrivers > 0 ? ORANGE : subText, fontWeight: 700 }}>PENDING APPROVAL</span><span style={{ fontSize: 20 }}>⏳</span></div><strong style={{ fontSize: '32px', color: stats.pendingDrivers > 0 ? ORANGE : text, lineHeight: 1 }}>{stats.pendingDrivers}</strong><div style={{ fontSize: 11, color: subText, marginTop: 8 }}>{stats.pendingDrivers === 0 ? 'All clear ✅' : 'Needs your action'}</div></section>
    </div>

    {/* FILTERS - Big easy pills */}
    <div style={{ display: 'flex', gap: 8, marginTop: '18px', flexWrap: 'wrap', overflowX: 'auto', paddingBottom: 2 }}>
      {filterBtn('all', `👥 All (${pendingDrivers.length + pendingPassengers.length})`)}
      {filterBtn('drivers', `🚗 Drivers (${pendingDrivers.length})`)}
      {filterBtn('passengers', `🧍 Passengers (${pendingPassengers.length})`)}
      {filterBtn('with-phone', '📞 With Phone')}
    </div>

    {showPassengers && (
      <section style={{ ...card, marginTop: '14px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><h2 style={{ margin: 0, color: text, fontSize: 17 }}>🧍 Pending Passengers</h2><span style={{ padding: '5px 12px', borderRadius: 999, background: bg2, fontSize: 12, fontWeight: 800 }}>{filteredPassengers.length}</span></div>
        {filteredPassengers.length === 0 ? <p style={{ color: subText, marginBottom: 0 }}>No passengers waiting. ✅</p> : filteredPassengers.map(d => renderRow(d, true))}
      </section>
    )}

    {showDrivers && (
      <section style={{ ...card, marginTop: '14px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}><h2 style={{ margin: 0, color: text, fontSize: 17 }}>🚗 Pending Drivers — Full 15 Docs</h2><span style={{ padding: '5px 12px', borderRadius: 999, background: bg2, fontSize: 12, fontWeight: 800 }}>{filteredDrivers.length}</span></div>
        {filteredDrivers.length === 0 ? <p style={{ color: subText, marginBottom: 0 }}>No drivers waiting. ✅</p> : filteredDrivers.map(d => renderRow(d, false))}
        <button onClick={() => void load()} style={{ marginTop: 14, padding: '10px 16px', borderRadius: 999, background: bg2, color: text, border: `1px solid ${border}`, fontWeight: 800, cursor: 'pointer' }}>↻ Refresh list</button>
      </section>
    )}

    <section style={{ ...card, marginTop: '14px', border: '1px solid #ABEFC6' }}>
      <h2 style={{ marginTop: 0, color: GREEN, fontSize: 17 }}>✅ All Drivers — Fix Stuck Approvals ({allDrivers.length})</h2>
      <p style={{ fontSize: 13, color: subText, marginTop: 4 }}>If driver says WAITING APPROVAL but docs are 15/15 VERIFIED, tap 🔧 FIX — Admin only, no SQL.</p>
      {allDrivers.length === 0 ? <p style={{ color: subText, marginBottom: 0 }}>No drivers.</p> : allDrivers.map(d => renderRow(d, false))}
    </section>

    <section style={{ ...card, marginTop: '14px', background: ORANGE_BG, border: '1px solid #FEDF89' }}>
      <h2 style={{ marginTop: 0, color: ORANGE, fontSize: 17 }}>🪪 Identity Done — Finishing 11 Docs ({identityDrivers.length})</h2>
      <p style={{ fontSize: 13, color: subText, marginTop: 4 }}>Do NOT approve yet — they are still inside the app finishing docs.</p>
      {identityDrivers.length === 0 ? <p style={{ color: subText, marginBottom: 0 }}>No identity drivers.</p> : identityDrivers.map(d => {
        const cat = categoryFor((d as any).ride_type)
        return (
        <div key={d.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '12px 0', borderBottom: `1px solid ${border}` }}>
          <div><div style={{ fontWeight: 800, color: text }}>{d.full_name || d.email}</div><div style={{ fontSize: 12, color: subText }}>{d.email} • {d.verification_status} • 4/15</div><div style={{ marginTop: 6, display: 'inline-block', padding: '3px 10px', borderRadius: 999, background: BLUE, color: 'white', fontSize: 11, fontWeight: 800 }}>{cat.icon} {cat.name} • {cat.seats}</div></div>
          <button onClick={() => onDocs(d.id)} style={{ padding: '10px 14px', borderRadius: 12, background: '#fff', border: `1px solid ${border}`, color: text, fontWeight: 800, cursor: 'pointer' }}>View Docs</button>
        </div>
        )
      })}
    </section>

    {/* BEAUTIFUL MAP */}
    <section style={{ ...card, marginTop: '14px', padding: 0, overflow: 'hidden' }}>
      <div style={{ padding: '16px 16px 12px', background: 'linear-gradient(135deg, #0066FF 0%, #0052CC 100%)', color: 'white' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
          <div>
            <div style={{ fontSize: 11, letterSpacing: '0.12em', fontWeight: 800, color: '#B2CCFF' }}>LIVE MAP • POLOKWANE</div>
            <h2 style={{ margin: '4px 0 0', fontSize: 20, fontWeight: 800, color: 'white' }}>Live Ride Monitoring</h2>
            <p style={{ margin: '4px 0 0', fontSize: 12, color: '#DCE8FF' }}>{locations.length === 0 ? 'No drivers online right now — waiting for drivers to go live.' : `${locations.length} driver${locations.length > 1 ? 's' : ''} live on the road now.`}</p>
          </div>
          <span style={{ padding: '6px 12px', borderRadius: 999, fontSize: 12, fontWeight: 800, whiteSpace: 'nowrap', background: locations.length > 0 ? GREEN_BG : 'rgba(255,255,255,0.2)', color: locations.length > 0 ? GREEN : 'white', border: '1px solid rgba(255,255,255,0.3)' }}>{locations.length > 0 ? `● ${locations.length} LIVE` : '○ 0 ONLINE'}</span>
        </div>
      </div>
      <div style={{ position: 'relative', height: '420px', background: '#E8EEF3' }}>
        <PassengerTomTomMap center={mapCenter} availableCars={mapCars} theme="light" />
        {locations.length === 0 && (
          <div style={{ position: 'absolute', left: 12, right: 12, bottom: 12, background: 'rgba(255,255,255,0.95)', backdropFilter: 'blur(6px)', borderRadius: 14, padding: '12px 14px', display: 'flex', gap: 10, alignItems: 'center', boxShadow: '0 8px 20px rgba(0,0,0,0.12)', border: '1px solid #EDF0F3' }}>
            <span style={{ fontSize: 22 }}>🛺</span>
            <div><div style={{ fontWeight: 800, fontSize: 13, color: text }}>No drivers online</div><div style={{ fontSize: 12, color: subText }}>When a driver goes online, they will appear here live with their car pin.</div></div>
          </div>
        )}
      </div>
      <div style={{ padding: '12px 16px', display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center', background: '#fff', borderTop: '1px solid #EDF0F3' }}>
        <span style={{ fontSize: 12, color: text, fontWeight: 700 }}>● <span style={{ color: GREEN }}>Green</span> = Online driver</span>
        <span style={{ fontSize: 12, color: text, fontWeight: 700 }}>● <span style={{ color: BLUE }}>Blue</span> = Service area</span>
        <span style={{ marginLeft: 'auto', fontSize: 12, color: subText }}>{locations.length} online • Updates every 5s</span>
        <button onClick={() => void load()} style={{ padding: '6px 12px', borderRadius: 999, background: bg2, color: text, border: `1px solid ${border}`, fontWeight: 700, cursor: 'pointer', fontSize: 12 }}>↻ Refresh map</button>
      </div>
    </section>

    <section style={{ ...card, marginTop: '14px' }}>
      <h2 style={{ marginTop: 0, color: GREEN, fontSize: 17 }}>💰 Bundle Prices — Locked ({bundles.length})</h2>
      <p style={{ fontSize: 12, color: subText }}>Locked catalog — prices cannot be edited in this app. Updates require a Supabase migration.</p>
      {bundles.length === 0 ? <p style={{ color: subText }}>No bundles found. Check bundle_prices table.</p> : (
        <div style={{ display: 'grid', gap: 8 }}>
          {CATEGORIES.map(cat => (
            <div key={cat.id}>
              <div style={{ fontWeight: 800, margin: '10px 0 6px', color: text }}>{cat.icon} {BUNDLE_LABELS[cat.id]}</div>
              {bundles.filter(b => b.category === cat.id).map(b => (
                <div key={b.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '12px', borderRadius: 12, background: bg2, flexWrap: 'wrap' }}>
                  <div><div style={{ fontWeight: 800 }}>{BUNDLE_LABELS[b.category] || b.category}</div><div style={{ fontSize: 12, color: subText }}>{b.trips} trips • {b.valid_days} days • R{b.price}</div></div>
                  <span style={{ padding: '6px 12px', borderRadius: 999, fontSize: 12, fontWeight: 800, background: b.is_active ? '#E6F0FF' : RED_BG, color: b.is_active ? BLUE_DARK : RED }}>{b.is_active ? 'Locked Active' : 'Locked Off'}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
      <button onClick={() => void loadBundles()} style={{ marginTop: 12, padding: '10px 16px', borderRadius: 999, background: bg2, color: text, border: `1px solid ${border}`, fontWeight: 800, cursor: 'pointer' }}>↻ Refresh Bundles</button>
    </section>

    <section style={{ ...card, marginTop: '14px' }}>
      <h3 style={{ color: text, marginTop: 0, fontSize: 17 }}>🧭 Admin Modules</h3>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 10 }}>
        <button onClick={() => goModule('admin-dashboard')} style={{ padding: '14px', borderRadius: 14, background: BLUE, color: 'white', border: 'none', fontSize: 13, fontWeight: 800, cursor: 'pointer' }}>📊 Dashboard</button>
        <button onClick={() => goModule('admin-docs')} style={{ padding: '14px', borderRadius: 14, background: BLUE_DARK, color: 'white', border: 'none', fontSize: 13, fontWeight: 800, cursor: 'pointer' }}>📄 Documents ({pendingDrivers.length + pendingPassengers.length})</button>
        <button onClick={() => goModule('admin-rides')} style={{ padding: '14px', borderRadius: 14, background: bg2, color: text, border: `1px solid ${border}`, fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>🚕 Rides</button>
        <button onClick={() => goModule('admin-passengers')} style={{ padding: '14px', borderRadius: 14, background: bg2, color: text, border: `1px solid ${border}`, fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>🧍 Passengers</button>
        <button onClick={() => goModule('admin-finance')} style={{ padding: '14px', borderRadius: 14, background: bg2, color: text, border: `1px solid ${border}`, fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>💰 Finance</button>
        <button onClick={() => goModule('admin-support')} style={{ padding: '14px', borderRadius: 14, background: sosCount > 0 ? '#DC2626' : bg2, color: sosCount > 0 ? 'white' : text, border: `1px solid ${border}`, fontSize: 13, cursor: 'pointer', fontWeight: 800 }}>🚨 SOS {sosCount > 0 ? `(${sosCount})` : ''}</button>
        <button onClick={() => goModule('admin-zones')} style={{ padding: '14px', borderRadius: 14, background: bg2, color: text, border: `1px solid ${border}`, fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>📍 Zones</button>
        <button onClick={() => goModule('admin-settings')} style={{ padding: '14px', borderRadius: 14, background: bg2, color: text, border: `1px solid ${border}`, fontSize: 13, fontWeight: 700, cursor: 'pointer' }}>⚙️ Settings</button>
        <button onClick={() => goModule('admin-bundles')} style={{ padding: '14px', borderRadius: 14, background: BLUE, color: 'white', border: 'none', fontSize: 13, fontWeight: 800, cursor: 'pointer' }}>💰 Bundles ({bundles.length})</button>
      </div>
    </section>
    </div>
  </main>
}