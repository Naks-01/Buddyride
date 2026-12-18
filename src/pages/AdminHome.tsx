import { useEffect, useState } from 'react'
import { supabase, type Profile } from '../lib/supabase'
import { ADMIN_EMAIL } from '../lib/auth'

type AdminModule = 'admin-dashboard' | 'admin-documents' | 'admin-rides' | 'admin-passengers' | 'admin-finance' | 'admin-support' | 'admin-zones' | 'admin-settings'
type Props = { profile: Profile, onDocs: () => void, onAdminModule: (page: AdminModule) => void }

const BLUE = '#0066FF'
const BLUE_DARK = '#0052CC'
const BLUE_LIGHT = '#E6F0FF'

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
function isApprovedStatus(s: string | null | undefined) {
  const v = String(s || '').toLowerCase().trim()
  return v === 'verified' || v === 'approved' || v === 'approved_to_drive' || v === 'verified_approved' || v === 'accepted'
}

export function AdminHome({ profile, onDocs, onAdminModule }: Props) {
  const [stats, setStats] = useState({ rides: 0, drivers: 0, passengers: 0, active: 0, revenue: 0, pendingDrivers: 0, bundleSales: 0, bundleCount: 0 })
  const [pendingDocumentCounts, setPendingDocumentCounts] = useState({ drivers: 0, passengers: 0, total: 0 })
  const [documentCountError, setDocumentCountError] = useState('')
  const [tab, setTab] = useState<'overview' | 'finance' | 'zones'>('overview')
  const [loading, setLoading] = useState(true)
  const [bundleByCat, setBundleByCat] = useState<Record<string, { count: number, revenue: number }>>({})
  const [ridesByCat, setRidesByCat] = useState<Record<string, number>>({})
  const [stuckDrivers, setStuckDrivers] = useState<any[]>([])
  const [fixingId, setFixingId] = useState<string | null>(null)
  const [msg, setMsg] = useState('')

  // FIXED: No hardcoded admin email - use ADMIN_EMAIL from env via auth.ts
  const isAdmin = (profile as any)?.role === 'admin' || (profile as any)?.is_admin === true || (ADMIN_EMAIL !== '' && profile?.email?.toLowerCase().trim() === ADMIN_EMAIL)

  async function fixDriverApproval(id: string, name: string) {
    if (!confirm(`FIX APPROVAL for ${name}?\n\nAdmin will set:\n- profiles.is_verified = true\n- verification_status = verified\n- driver_vehicles.is_approved = true\n\nAlready-verified docs stay verified. Pending docs are NOT auto-approved.`)) return
    setFixingId(id); setMsg('')
    try {
      try { await supabase.rpc('admin_set_driver_verification', { p_driver_id: id, p_approve: true, p_rejection_reason: null }) } catch {}
      const now = new Date().toISOString()
      const [p1, p2, p3] = await Promise.all([
        supabase.from('profiles').update({ is_verified: true, verification_status: 'verified', is_approved: true, verified_at: now } as any).eq('id', id),
        supabase.from('driver_vehicles').update({ is_approved: true, verification_status: 'verified' } as any).eq('driver_id', id),
        supabase.from('driver_documents').update({ status: 'VERIFIED', verification_status: 'VERIFIED' } as any).eq('driver_id', id).in('status', ['VERIFIED', 'APPROVED', 'verified', 'approved']),
      ])
      if (p1.error) throw p1.error
      if (p2.error) throw p2.error
      if (p3.error) throw p3.error
      setMsg(`✅ ${name} FIXED in Admin - can now Go Online.`)
      await load()
    } catch (e: any) { setMsg(`Fix failed: ${e?.message || String(e)}`) }
    finally { setFixingId(null) }
  }

  async function load() {
    if (!isAdmin) { setLoading(false); return }
    setLoading(true); setDocumentCountError('')
    try {
      const [ridesRes, driversRes, passengersRes, pendingDriversRes, pendingPassengersRes, allDriversRes] = await Promise.all([
        supabase.from('rides').select('id', { count: 'exact', head: true }),
        supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'driver'),
        supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'passenger'),
        supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'driver').in('verification_status', ['pending', 'pending_verification']),
        supabase.from('profiles').select('id', { count: 'exact', head: true }).eq('role', 'passenger').in('verification_status', ['pending', 'pending_verification']),
        supabase.from('profiles').select('id,full_name,email,verification_status,is_verified').eq('role', 'driver').order('created_at', { ascending: false }).limit(100),
      ])
      const getCount = (res: any) => (res.error ? 0 : res.count || 0)
      const rides = getCount(ridesRes); const drivers = getCount(driversRes); const passengers = getCount(passengersRes)
      let pendingDrivers = getCount(pendingDriversRes); const pendingPassengers = getCount(pendingPassengersRes)

      let stuck: any[] = []
      try {
        const allDrivers = (allDriversRes.data || []) as any[]
        const ids = allDrivers.map(d => d.id)
        if (ids.length) {
          const { data: docs } = await supabase.from('driver_documents').select('driver_id,doc_type,document_type,status,verification_status').in('driver_id', ids)
          const counts: Record<string, { total: number, verified: number }> = {}
          const seen = new Map<string, Set<string>>()
          for (const d of (docs || []) as any[]) {
            const key = String(d.doc_type || d.document_type || '').toLowerCase().trim()
            if (!key) continue
            const set = seen.get(d.driver_id) || new Set<string>()
            if (!set.has(key)) {
              set.add(key)
              seen.set(d.driver_id, set)
              const c = counts[d.driver_id] || (counts[d.driver_id] = { total: 0, verified: 0 })
              c.total++
              const s = String(d.status || '').toUpperCase(); const vs = String(d.verification_status || '').toUpperCase()
              if (s === 'VERIFIED' || s === 'APPROVED' || vs === 'VERIFIED' || vs === 'APPROVED') c.verified++
            }
          }
          stuck = allDrivers.filter(d => {
            const c = counts[d.id] || { total: 0, verified: 0 }
            const profileApproved = d.is_verified === true && isApprovedStatus(d.verification_status)
            return c.verified >= 15 && !profileApproved
          }).map(d => ({ ...d, verified_docs: counts[d.id]?.verified || 0, total_docs: counts[d.id]?.total || 0 }))
          if (stuck.length > 0) pendingDrivers = Math.max(pendingDrivers, stuck.length)
        }
      } catch {}
      setStuckDrivers(stuck)

      let active = 0
      try {
        const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString()
        // FIXED: Drivers write online status to driver_status (DriverHome), NOT driver_locations. Was always 0.
        const { data: activeRows } = await supabase.from('driver_status').select('driver_id').eq('is_online', true).gte('updated_at', fiveMinAgo)
        active = new Set((activeRows || []).map(r => r.driver_id)).size
      } catch { active = 0 }

      let pendingDocs = 0
      try {
        const { count } = await supabase.from('driver_documents').select('id', { count: 'exact', head: true }).ilike('status', 'pending')
        pendingDocs = count || 0
      } catch { pendingDocs = 0 }

      let revenue = 0; let bundleCount = 0; let bundleSales = 0
      const byCat: Record<string, { count: number, revenue: number }> = { buddy_lite: { count: 0, revenue: 0 }, buddy_plus: { count: 0, revenue: 0 }, buddy_max: { count: 0, revenue: 0 } }
      try {
        const { data: bundleData, error: bundleError } = await supabase.from('bundle_purchases').select('price, category').eq('status', 'paid')
        if (!bundleError && bundleData && bundleData.length > 0) {
          bundleCount = bundleData.length
          bundleSales = bundleData.reduce((s: number, b: any) => s + Number(b.price || 0), 0); revenue = bundleSales
          for (const b of bundleData as any[]) { const cat = normalizeCategory(b.category || 'buddy_plus'); byCat[cat].count += 1; byCat[cat].revenue += Number(b.price || 0) }
        } else {
          const { data: db2, error: e2 } = await supabase.from('driver_bundles').select('amount_paid, category').not('payment_reference', 'like', 'sim_%')
          if (!e2 && db2) {
            bundleCount = db2.length; bundleSales = db2.reduce((s: number, b: any) => s + Number(b.amount_paid || 0), 0); revenue = bundleSales
            for (const b of db2 as any[]) { const cat = normalizeCategory(b.category || 'buddy_plus'); byCat[cat].count += 1; byCat[cat].revenue += Number(b.amount_paid || 0) }
          }
        }
      } catch { revenue = 0 }
      setBundleByCat(byCat)

      try {
        const { data: ridesCat } = await supabase.from('rides').select('ride_category, ride_type').limit(1000)
        const rByCat: Record<string, number> = { buddy_lite: 0, buddy_plus: 0, buddy_max: 0 }
        for (const r of (ridesCat || []) as any[]) { const cat = normalizeCategory(r.ride_category || r.ride_type); rByCat[cat] = (rByCat[cat] || 0) + 1 }
        setRidesByCat(rByCat)
      } catch { setRidesByCat({}) }

      setStats({ rides, drivers, passengers, active, revenue, pendingDrivers, bundleSales, bundleCount })
      setPendingDocumentCounts({ drivers: pendingDocs, passengers: pendingPassengers, total: pendingDocs + pendingPassengers })
    } catch (e: any) { setDocumentCountError(e?.message || 'Unknown error') } finally { setLoading(false) }
  }

  useEffect(() => { void load() }, [isAdmin])

  if (!isAdmin) {
    return (
      <main style={{ minHeight: '100vh', background: '#F8F9FA', color: '#182230', padding: '16px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center' }}>
        <p style={{ fontSize: '50px', margin: 0 }}>🚫</p>
        <h1 style={{ fontSize: '22px' }}>Access Denied</h1>
        <p style={{ color: '#667085', fontSize: '14px', maxWidth: 300 }}>Only admin can access Admin.<br />Logged in as: {profile?.email}</p>
        <button onClick={() => supabase.auth.signOut()} style={{ marginTop: 16, padding: '12px 24px', borderRadius: '999px', background: '#DC2626', color: 'white', border: 'none', fontWeight: 'bold', cursor: 'pointer' }}>Log Out</button>
      </main>
    )
  }

  const card: any = { background: '#fff', borderRadius: '16px', padding: '14px', marginBottom: '12px', color: '#182230', border: '1px solid #EDF0F3', boxShadow: '0 5px 18px rgba(20,33,50,.05)' }
  const grid2: any = { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }
  const btnTab = (active: boolean): any => ({ padding: '8px 14px', borderRadius: '999px', border: '1px solid #EDF0F3', fontSize: '13px', fontWeight: 'bold', cursor: 'pointer', background: active ? BLUE : '#fff', color: active ? 'white' : '#667085' })

  return (
    <main style={{ minHeight: '100vh', background: '#F8F9FA', color: '#182230', padding: '16px', paddingBottom: '100px', fontFamily: 'Inter, system-ui' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
        <div><h1 style={{ fontSize: '22px', fontWeight: 'bold', margin: 0, color: '#182230' }}>Admin Command Center - Bundle Model</h1><p style={{ fontSize: '12px', color: '#667085', margin: 0 }}>Welcome {profile.full_name || profile.email} 👑 Driver keeps 100%</p></div>
        <div style={{ display: 'flex', gap: 8 }}><button onClick={() => load()} style={{ padding: '8px 14px', borderRadius: '999px', background: BLUE, color: 'white', border: 'none', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}>{loading ? '...' : '↻ Refresh'}</button><button onClick={() => supabase.auth.signOut()} style={{ padding: '8px 14px', borderRadius: '999px', background: '#fff', color: '#667085', border: '1px solid #EDF0F3', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}>Log out</button></div>
      </div>
      {msg && <div style={{ background: '#ECFDF3', color: '#067647', padding: 12, borderRadius: 12, marginBottom: 12, fontWeight: 700 }}>{msg}</div>}
      <div style={grid2}>
        <div style={card}><p style={{ fontSize: '10px', color: '#667085', margin: 0 }}>TOTAL RIDES</p><p style={{ fontSize: '22px', fontWeight: 'bold', margin: '4px 0 0' }}>{stats.rides}</p><p style={{ fontSize: '11px', color: '#667085', margin: '4px 0 0' }}>{CATEGORIES.map(c => `${c.icon} ${c.name}: ${ridesByCat[c.id] || 0}`).join(' • ')}</p></div>
        <div style={card}><p style={{ fontSize: '10px', color: '#667085', margin: 0 }}>ACTIVE DRIVERS</p><p style={{ fontSize: '22px', fontWeight: 'bold', margin: '4px 0 0' }}>{stats.active} / {stats.drivers}</p></div>
        <div style={card}><p style={{ fontSize: '10px', color: '#667085', margin: 0 }}>PASSENGERS</p><p style={{ fontSize: '22px', fontWeight: 'bold', margin: '4px 0 0' }}>{stats.passengers}</p></div>
        <div style={{ ...card, background: BLUE, color: 'white' }}><p style={{ fontSize: '10px', margin: 0, color: '#B2CCFF' }}>BUNDLE SALES - PLATFORM REVENUE</p><p style={{ fontSize: '22px', fontWeight: 'bold', margin: '4px 0 0' }}>R {stats.revenue.toFixed(2)}</p><p style={{ fontSize: '11px', margin: '4px 0 0', color: '#B2CCFF' }}>{stats.bundleCount} bundles sold • Driver keeps 100% of fare</p></div>
      </div>

      {stuckDrivers.length > 0 && (
        <div style={{ background: '#FEF3F2', borderRadius: 16, padding: 14, marginBottom: 12, border: '1px solid #FECDCA' }}>
          <p style={{ margin: 0, fontWeight: 'bold', color: '#B42318' }}>⚠️ {stuckDrivers.length} STUCK DRIVER(S) - 15/15 VERIFIED but WAITING APPROVAL</p>
          <p style={{ fontSize: 12, color: '#B42318', margin: '6px 0 0' }}>Docs are VERIFIED but profile was never set. Click FIX - Admin only, no SQL. Pending docs are NOT auto-approved.</p>
          {stuckDrivers.map((d: any) => (
            <div key={d.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, background: '#fff', borderRadius: 10, padding: '10px 12px', marginTop: 10, flexWrap: 'wrap', border: '1px solid #FECDCA' }}>
              <div><div style={{ fontWeight: 700 }}>{d.full_name || d.email}</div><div style={{ fontSize: 12, color: '#667085' }}>{d.email} • {d.verified_docs}/{d.total_docs} VERIFIED • status={d.verification_status} • is_verified={String(d.is_verified)}</div></div>
              <button disabled={fixingId === d.id} onClick={() => fixDriverApproval(d.id, d.full_name || d.email)} style={{ padding: '10px 16px', borderRadius: 8, background: BLUE, color: 'white', border: 0, fontWeight: 800, cursor: 'pointer' }}>{fixingId === d.id ? 'Fixing...' : '🔧 FIX APPROVAL'}</button>
            </div>
          ))}
        </div>
      )}

      <div style={card}>
        <h3 style={{ margin: '0 0 10px', color: '#182230', fontSize: 15 }}>💰 Bundle Sales by Category</h3>
        <div style={{ display: 'grid', gap: 8 }}>
          {CATEGORIES.map(c => {
            const b = bundleByCat[c.id] || { count: 0, revenue: 0 }
            return <div key={c.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#F8F9FA', borderRadius: 10, padding: '10px 12px' }}><span style={{ fontSize: 13 }}>{c.icon} {c.name} • {c.seats}</span><span style={{ fontSize: 13, fontWeight: 700 }}>{b.count} sold • R{b.revenue.toFixed(0)}</span></div>
          })}
        </div>
        <p style={{ fontSize: 11, color: '#667085', margin: '8px 0 0' }}>If a category shows 0, drivers are not buying that category yet.</p>
      </div>
      {stats.pendingDrivers > 0 && (<div style={{ background: BLUE_LIGHT, borderRadius: 16, padding: 14, marginBottom: 12, border: '1px solid #B2CCFF' }}><p style={{ margin: 0, fontWeight: 'bold', color: BLUE_DARK }}>⚠️ {stats.pendingDrivers} driver(s) waiting for approval</p><button onClick={onDocs} style={{ marginTop: 8, width: '100%', padding: 12, borderRadius: 10, background: BLUE, color: 'white', fontWeight: 'bold', border: 'none', cursor: 'pointer' }}>Approve Now →</button></div>)}
      {pendingDocumentCounts.passengers > 0 && (<div style={{ background: '#FFFAEB', borderRadius: 16, padding: 14, marginBottom: 12, border: '1px solid #FEDF89' }}><p style={{ margin: 0, fontWeight: 'bold', color: '#B54708' }}>⚠️ {pendingDocumentCounts.passengers} passenger(s) waiting for ID approval</p><button onClick={() => onAdminModule('admin-passengers')} style={{ marginTop: 8, width: '100%', padding: 12, borderRadius: 10, background: BLUE, color: 'white', fontWeight: 'bold', border: 'none', cursor: 'pointer' }}>Review Passengers →</button></div>)}
      <div style={{ display: 'flex', gap: '8px', marginBottom: '14px', overflowX: 'auto' }}><button onClick={() => setTab('overview')} style={btnTab(tab === 'overview')}>📊 Overview</button><button onClick={() => setTab('finance')} style={btnTab(tab === 'finance')}>💰 Finance</button><button onClick={() => setTab('zones')} style={btnTab(tab === 'zones')}>📍 Zones</button></div>
      {tab === 'overview' && (<>
        <div style={card}><h3 style={{ margin: '0 0 8px', color: '#182230' }}>Live Ride Monitoring</h3><div style={{ background: '#F8F9FA', borderRadius: '12px', height: '100px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '12px', color: BLUE_DARK, border: '1px solid #EDF0F3' }}>Active: {stats.active} drivers online • Bundle: 1 credit/ride, 2 credits for trips of 100km or longer</div></div>
        <div style={card}><p style={{ fontWeight: 'bold', margin: '0 0 6px 0', color: '#182230' }}>👑 Approve Documents {pendingDocumentCounts.drivers}</p><p style={{ fontSize: '12px', color: '#667085', margin: '0 0 10px 0' }}>Driver docs pending: {pendingDocumentCounts.drivers} · Passengers pending: {pendingDocumentCounts.passengers} · Drivers waiting: {stats.pendingDrivers} · Stuck: {stuckDrivers.length}</p>{documentCountError && <p role="alert" style={{ fontSize: '12px', color: '#B42318' }}>Could not load document counts: {documentCountError}</p>}<p style={{ fontSize: '12px', color: '#667085', margin: '0 0 10px 0' }}>Verify driver IDs, licenses, vehicles + passenger IDs + selfies — ONLY ADMIN APPROVES</p><button onClick={onDocs} style={{ width: '100%', padding: '14px', borderRadius: '12px', background: BLUE, color: 'white', fontWeight: 'bold', border: 'none', cursor: 'pointer' }}>Go to Documents ({pendingDocumentCounts.drivers}) →</button></div>
        <div style={card}><h3 style={{ marginTop: 0, color: '#182230' }}>Admin Modules</h3><div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(130px,1fr))', gap: '8px' }}>{([['Dashboard', 'admin-dashboard'], [`Documents: ${pendingDocumentCounts.total} total, ${pendingDocumentCounts.drivers} pending`, 'admin-documents'], ['Rides', 'admin-rides'], ['Passengers', 'admin-passengers'], ['Finance', 'admin-finance'], ['SOS Support', 'admin-support'], ['Zones', 'admin-zones'], ['Settings', 'admin-settings']] as const).map(([label, page]) => <button key={page} onClick={() => onAdminModule(page)} style={{ padding: '10px', borderRadius: '8px', border: page === 'admin-documents' ? `2px solid ${BLUE}` : '1px solid #EDF0F3', background: page === 'admin-documents' ? BLUE_LIGHT : '#F8F9FA', color: page === 'admin-documents' ? BLUE_DARK : '#182230', fontWeight: page === 'admin-documents' ? 'bold' : 'normal', cursor: 'pointer' }}>{label}</button>)}</div></div>
      </>)}
      {tab === 'finance' && (<div style={card}><h3 style={{ color: '#182230' }}>Bundle Finance</h3><p style={{ color: '#667085' }}>Your profit = Bundle Sales only. No fare deductions. Driver keeps 100% of fare — rider pays driver directly in cash or card. Bundle prices are locked; fare rules are managed in Admin Settings.</p><p style={{ color: '#067647', fontWeight: 'bold' }}>Total Bundle Sales: R{stats.bundleSales.toFixed(2)} • {stats.bundleCount} bundles</p><div style={{ marginTop: 10, display: 'grid', gap: 6 }}>{CATEGORIES.map(c => { const b = bundleByCat[c.id] || { count: 0, revenue: 0 }; return <div key={c.id} style={{ fontSize: 13, color: '#182230' }}>{c.icon} {c.name}: {b.count} bundles • R{b.revenue.toFixed(2)}</div> })}</div><button onClick={() => onAdminModule('admin-finance')} style={{ padding: '12px', borderRadius: '10px', background: BLUE, color: 'white', fontWeight: 'bold', border: 'none', cursor: 'pointer', marginRight: 8, marginTop: 12 }}>Open Finance →</button><button onClick={() => onAdminModule('admin-settings')} style={{ padding: '12px', borderRadius: '10px', background: BLUE, color: 'white', fontWeight: 'bold', border: 'none', cursor: 'pointer' }}>Open bundle settings →</button></div>)}
      {tab === 'zones' && (<div style={card}><h3 style={{ color: '#182230' }}>Service zones</h3><p style={{ color: '#667085' }}>Service zones can be edited and saved here. They are currently informational: ride matching does not yet enforce zone boundaries. Trips of 100km or longer use 2 bundle credits.</p><button onClick={() => onAdminModule('admin-zones')} style={{ padding: '12px', borderRadius: '10px', background: BLUE, color: 'white', fontWeight: 'bold', border: 'none', cursor: 'pointer' }}>View service zones →</button></div>)}
    </main>
  )
}