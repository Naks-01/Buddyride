import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { createDriverDocumentSignedUrl } from '../lib/driverDocuments'

const BLUE = '#0066FF'
const BLUE_DARK = '#0052CC'
const BLUE_LIGHT = '#E6F0FF'

type Passenger = { id: string, full_name: string | null, email: string | null, phone: string | null, is_banned?: boolean | null, verification_status?: string | null, is_verified?: boolean | null, id_verified?: boolean | null, created_at?: string, ride_count?: number, selfie_url?: string | null, id_document_url?: string | null, id_number?: string | null, verification_rejection_reason?: string | null, selfie_preview?: string | null, id_preview?: string | null }

function norm(s?: string | null) { return (s || '').toLowerCase().trim() }
// FIXED: Was only pending / pending_verification - submitted / under_review / in_review passengers were invisible
function isPendingStatus(s?: string | null) { const n = norm(s); return n === 'pending' || n === 'pending_verification' || n === 'submitted' || n === 'under_review' || n === 'in_review' }
function isVerifiedPassenger(p: Passenger) { return p.is_verified === true && (norm(p.verification_status) === 'verified' || norm(p.verification_status) === 'approved') }
function isStuckPassenger(p: Passenger) {
  const statusVer = norm(p.verification_status) === 'verified' || norm(p.verification_status) === 'approved'
  return (statusVer && p.is_verified !== true) || (!statusVer && p.is_verified === true)
}
function toWhatsAppNumber(phone: string | null) {
  if (!phone) return ''
  let digits = phone.replace(/\D/g, '')
  if (digits.startsWith('0')) digits = '27' + digits.slice(1)
  if (digits.startsWith('27') && digits.length === 11) return digits
  if (digits.length === 9) return '27' + digits
  return digits
}
function hasAllDocs(p: Passenger) { return !!(p.selfie_url && p.id_document_url && p.id_number?.trim()) }
function missingDocs(p: Passenger) {
  const m: string[] = []
  if (!p.selfie_url) m.push('Selfie')
  if (!p.id_number?.trim()) m.push('ID Number')
  if (!p.id_document_url) m.push('ID Document')
  return m
}

export function AdminPassengers({ onBack }: { onBack: () => void }) {
  const [passengers, setPassengers] = useState<Passenger[]>([])
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [msg, setMsg] = useState('')
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<'all' | 'verified' | 'pending' | 'banned' | 'stuck'>('all')
  const [loading, setLoading] = useState(true)
  const [expandedId, setExpandedId] = useState<string | null>(null)

  async function load() {
    setLoading(true); setError('')
    const { data, error: loadError } = await supabase.from('profiles').select('id,full_name,email,phone,phone_number,is_banned,verification_status,is_verified,id_verified,created_at,selfie_url,id_document_url,id_number,verification_rejection_reason').eq('role', 'passenger').order('created_at', { ascending: false })
    if (loadError) { setError(loadError.message); setLoading(false); return }
    const ids = (data || []).map(p => p.id)
    let counts: Record<string, number> = {}
    if (ids.length) {
      const { data: rides } = await supabase.from('rides').select('passenger_id').in('passenger_id', ids)
      rides?.forEach((r: any) => { if (r.passenger_id) counts[r.passenger_id] = (counts[r.passenger_id] || 0) + 1 })
    }
    const withPreviews = await Promise.all((data || []).map(async (p: any) => {
      let selfie_preview = p.selfie_url || null
      let id_preview = p.id_document_url || null
      try { if (p.selfie_url && !p.selfie_url.startsWith('http')) selfie_preview = await createDriverDocumentSignedUrl(p.selfie_url) } catch {}
      try { if (p.id_document_url && !p.id_document_url.startsWith('http')) id_preview = await createDriverDocumentSignedUrl(p.id_document_url) } catch {}
      return { ...p, phone: p.phone || p.phone_number || null, ride_count: counts[p.id] || 0, selfie_preview, id_preview }
    }))
    setPassengers(withPreviews as Passenger[])
    setLoading(false)
  }
  useEffect(() => { void load() }, [])

  async function approvePassenger(passenger: Passenger) {
    if (!hasAllDocs(passenger)) { setError(`Cannot approve ${passenger.full_name || passenger.email} - Missing: ${missingDocs(passenger).join(', ')}. Ask them to re-upload.`); return }
    if (!confirm(`Approve ${passenger.full_name || passenger.email}?\n\nSelfie: ✅\nID Number: ${passenger.id_number}\nID Doc: ✅\n\nThey can request rides.`)) return
    setBusyId(passenger.id); setError(''); setMsg('')
    try {
      try { await supabase.rpc('approve_passenger_safety', { p_passenger_id: passenger.id }) } catch {}
      try { await supabase.rpc('admin_set_passenger_verification', { p_user_id: passenger.id, p_approve: true, p_rejection_reason: null }) } catch {}
      const now = new Date().toISOString()
      const { error: e } = await supabase.from('profiles').update({ verification_status: 'verified', is_verified: true, id_verified: true, verification_rejection_reason: null, verified_at: now } as any).eq('id', passenger.id)
      if (e) throw e
      setMsg(`✅ ${passenger.full_name || passenger.email} approved in Admin - can request rides.`)
      await load()
    } catch (e: any) { setError('Approve failed: ' + (e?.message || String(e))) }
    finally { setBusyId(null) }
  }

  async function fixPassengerApproval(passenger: Passenger) {
    // FIXED: FIX APPROVAL must also require docs - was approving passengers with no selfie / no ID
    if (!hasAllDocs(passenger)) { setError(`Cannot FIX ${passenger.full_name || passenger.email} - Missing: ${missingDocs(passenger).join(', ')}. Ask them to re-upload first.`); return }
    if (!confirm(`FIX APPROVAL for ${passenger.full_name || passenger.email}?\n\nAdmin will set is_verified=true + verification_status=verified + id_verified=true.\nNo SQL.`)) return
    setBusyId(passenger.id); setError(''); setMsg('')
    try {
      const { error: e } = await supabase.from('profiles').update({ verification_status: 'verified', is_verified: true, id_verified: true, verified_at: new Date().toISOString() } as any).eq('id', passenger.id)
      if (e) throw e
      setMsg(`✅ ${passenger.full_name || passenger.email} FIXED in Admin.`)
      await load()
    } catch (e: any) { setError('Fix failed: ' + (e?.message || String(e))) }
    finally { setBusyId(null) }
  }

  async function rejectPassenger(passenger: Passenger) {
    const reason = prompt(`Reject ${passenger.full_name || passenger.email}?\nEnter reason (shown to passenger):`, 'ID photo not clear - please re-upload')
    if (reason === null) return
    if (reason.trim().length < 10) { setError('Enter at least 10 characters for rejection reason.'); return }
    setBusyId(passenger.id); setError('')
    const { error: e } = await supabase.from('profiles').update({ verification_status: 'rejected', is_verified: false, id_verified: false, verification_rejection_reason: reason.trim(), verified_at: null } as any).eq('id', passenger.id)
    if (e) setError('Reject failed: ' + e.message); else await load()
    setBusyId(null)
  }

  async function toggleBan(passenger: Passenger) {
    if (!confirm(passenger.is_banned ? `Unban ${passenger.full_name || passenger.email}?` : `Ban ${passenger.full_name || passenger.email}? They will not be able to request rides.`)) return
    setBusyId(passenger.id); setError('')
    const { error: updateError } = await supabase.from('profiles').update({ is_banned: !passenger.is_banned } as any).eq('id', passenger.id)
    if (updateError) setError('Could not update passenger ban status: ' + updateError.message); else await load()
    setBusyId(null)
  }

  const filtered = passengers.filter(p => {
    const q = search.trim().toLowerCase()
    const matchesSearch = !q || [p.full_name, p.email, p.phone, p.id_number].some(v => v?.toLowerCase().includes(q))
    if (!matchesSearch) return false
    if (filter === 'verified') return isVerifiedPassenger(p)
    if (filter === 'pending') return isPendingStatus(p.verification_status) || isStuckPassenger(p)
    if (filter === 'banned') return !!p.is_banned
    if (filter === 'stuck') return isStuckPassenger(p)
    return true
  })

  const verifiedCount = passengers.filter(p => isVerifiedPassenger(p)).length
  const pendingCount = passengers.filter(p => isPendingStatus(p.verification_status)).length
  const bannedCount = passengers.filter(p => p.is_banned).length
  const stuckCount = passengers.filter(p => isStuckPassenger(p)).length

  return <main style={{ minHeight: '100vh', background: '#F8F9FA', color: '#182230', padding: '16px', fontFamily: 'Inter, system-ui' }}>
    <button onClick={onBack} style={{ background: '#fff', color: '#182230', border: '1px solid #EDF0F3', padding: '8px 14px', borderRadius: 8, cursor: 'pointer' }}>← Admin home</button><h1>Passengers ({passengers.length})</h1>
    {error && <p role="alert" style={{ color: '#B42318', background: '#FEF3F2', padding: 10, borderRadius: 8 }}>{error}</p>}
    {msg && <p style={{ color: '#067647', background: '#ECFDF3', padding: 10, borderRadius: 8, fontWeight: 700 }}>{msg}</p>}
    {stuckCount > 0 && <div style={{ background: '#FEF3F2', padding: 12, borderRadius: 10, margin: '12px 0', border: '1px solid #FECDCA' }}><strong>⚠️ {stuckCount} STUCK passenger(s) - status says verified but is_verified is false (or vice versa). Click 🔧 FIX APPROVAL - Admin only, no SQL.</strong></div>}
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(120px,1fr))', gap: 8, margin: '12px 0' }}>
      <div style={{ background: '#fff', padding: 12, borderRadius: 10, border: '1px solid #EDF0F3' }}><div style={{ fontSize: 11, color: '#667085' }}>Total</div><strong style={{ fontSize: 20 }}>{passengers.length}</strong></div>
      <div style={{ background: '#fff', padding: 12, borderRadius: 10, border: '1px solid #EDF0F3' }}><div style={{ fontSize: 11, color: '#667085' }}>Verified</div><strong style={{ fontSize: 20, color: BLUE_DARK }}>{verifiedCount}</strong></div>
      <div style={{ background: '#fff', padding: 12, borderRadius: 10, border: '1px solid #EDF0F3' }}><div style={{ fontSize: 11, color: '#667085' }}>Pending</div><strong style={{ fontSize: 20, color: '#B54708' }}>{pendingCount}</strong></div>
      <div style={{ background: '#fff', padding: 12, borderRadius: 10, border: '1px solid #EDF0F3' }}><div style={{ fontSize: 11, color: '#667085' }}>Banned</div><strong style={{ fontSize: 20, color: '#B42318' }}>{bannedCount}</strong></div>
      <div style={{ background: '#FEF3F2', padding: 12, borderRadius: 10, border: '1px solid #FECDCA' }}><div style={{ fontSize: 11, color: '#B42318' }}>Stuck</div><strong style={{ fontSize: 20, color: '#B42318' }}>{stuckCount}</strong></div>
    </div>
    <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search name, email, phone, ID number..." style={{ width: '100%', boxSizing: 'border-box', padding: 10, borderRadius: 8, background: '#fff', color: '#182230', border: '1px solid #D0D5DD', marginBottom: 10 }} />
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
      {(['all', 'verified', 'pending', 'banned', 'stuck'] as const).map(f => (
        <button key={f} onClick={() => setFilter(f)} style={{ padding: '6px 14px', borderRadius: 20, border: '1px solid #EDF0F3', background: filter === f ? BLUE : '#fff', color: filter === f ? 'white' : '#344054', fontWeight: 700, textTransform: 'capitalize', cursor: 'pointer' }}>{f}{f === 'stuck' && stuckCount > 0 ? ` (${stuckCount})` : ''}</button>
      ))}
      <button onClick={() => load()} style={{ padding: '6px 14px', borderRadius: 20, border: 0, background: BLUE, color: 'white', fontWeight: 700 }}>↻ Refresh</button>
    </div>
    {loading && <p>Loading passengers...</p>}
    {filtered.map(passenger => {
      const wa = toWhatsAppNumber(passenger.phone)
      const expanded = expandedId === passenger.id
      const selfie = passenger.selfie_preview || passenger.selfie_url
      const idPhoto = passenger.id_preview || passenger.id_document_url
      const docsOk = hasAllDocs(passenger)
      const stuck = isStuckPassenger(passenger)
      return <section key={passenger.id} style={{ background: passenger.is_banned ? '#FEF3F2' : stuck ? '#FEF3F2' : '#fff', padding: '12px', borderRadius: '10px', marginTop: '10px', border: stuck ? '2px solid #FECDCA' : !docsOk && isPendingStatus(passenger.verification_status) ? '2px solid #FECDCA' : '1px solid #EDF0F3' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <div>
            <strong>{passenger.full_name || 'Unnamed passenger'}</strong>
            {stuck && <span style={{ marginLeft: 8, fontSize: 11, padding: '2px 8px', borderRadius: 10, background: '#FECDCA', color: '#B42318' }}>⚠️ STUCK - Fix Approval</span>}
            <span style={{ marginLeft: 8, fontSize: 11, padding: '2px 8px', borderRadius: 10, background: passenger.is_banned ? '#FECDCA' : isVerifiedPassenger(passenger) ? '#ECFDF3' : '#FFFAEB', color: passenger.is_banned ? '#B42318' : isVerifiedPassenger(passenger) ? '#067647' : '#B54708' }}>{passenger.is_banned ? 'BANNED' : isVerifiedPassenger(passenger) ? 'VERIFIED ✓' : (passenger.verification_status || 'pending').replace(/_/g, ' ').toUpperCase()}</span>
            <div style={{ fontSize: 13, color: '#667085' }}>{passenger.email}</div><div style={{ fontSize: 13, color: '#667085' }}>{passenger.phone || 'No phone'}</div>
            <div style={{ fontSize: 13, color: passenger.id_number ? '#067647' : '#B42318' }}>ID Number: {passenger.id_number || '❌ MISSING'}</div>
            <div style={{ fontSize: 12, color: docsOk ? '#067647' : '#B42318' }}>Docs: {docsOk ? '✅ Selfie + ID Number + ID Doc' : `❌ Missing: ${missingDocs(passenger).join(', ')}`}</div>
            <div style={{ fontSize: 12, color: '#667085' }}>{passenger.ride_count} rides • Joined {passenger.created_at ? new Date(passenger.created_at).toLocaleDateString() : '—'}</div>
            {passenger.verification_rejection_reason && <div style={{ fontSize: 12, color: '#B42318' }}>Rejection: {passenger.verification_rejection_reason}</div>}
          </div>
          <div style={{ display: 'flex', gap: 6, flexDirection: 'column' }}>
            <button onClick={() => setExpandedId(expanded ? null : passenger.id)} style={{ padding: '8px 12px', background: '#F2F4F7', color: '#344054', border: '1px solid #EDF0F3', borderRadius: '6px', fontWeight: 700, cursor: 'pointer' }}>{expanded ? 'Hide ID' : 'View Selfie / ID'}</button>
            {stuck && <button disabled={busyId === passenger.id} onClick={() => void fixPassengerApproval(passenger)} style={{ padding: '8px 12px', background: BLUE, color: 'white', border: 0, borderRadius: '6px', fontWeight: 800, cursor: 'pointer' }}>{busyId === passenger.id ? '...' : '🔧 FIX APPROVAL'}</button>}
            {(isPendingStatus(passenger.verification_status) || stuck) && <>
              <button disabled={busyId === passenger.id || !docsOk} title={!docsOk ? `Missing: ${missingDocs(passenger).join(', ')}` : 'Approve'} onClick={() => void approvePassenger(passenger)} style={{ padding: '8px 12px', background: docsOk ? BLUE : '#98A2B3', color: 'white', border: 0, borderRadius: '6px', fontWeight: 800, cursor: docsOk ? 'pointer' : 'not-allowed' }}>{busyId === passenger.id ? '...' : docsOk ? '✅ Approve' : '❌ Missing Docs'}</button>
              <button disabled={busyId === passenger.id} onClick={() => void rejectPassenger(passenger)} style={{ padding: '8px 12px', background: '#DC2626', color: 'white', border: 0, borderRadius: '6px', fontWeight: 700, cursor: 'pointer' }}>{busyId === passenger.id ? '...' : '❌ Reject'}</button>
            </>}
            {isVerifiedPassenger(passenger) && <button disabled={busyId === passenger.id} onClick={() => void rejectPassenger(passenger)} style={{ padding: '8px 12px', background: '#F59E0B', color: 'white', border: 0, borderRadius: '6px', fontWeight: 700, cursor: 'pointer' }}>Revoke</button>}
            <button onClick={() => window.open(`https://wa.me/${wa}`, '_blank')} disabled={!wa} style={{ padding: '8px 12px', background: BLUE, color: 'white', border: 0, borderRadius: '6px', fontWeight: 700, cursor: 'pointer' }}>WhatsApp</button>
            <button disabled={busyId === passenger.id} onClick={() => void toggleBan(passenger)} style={{ padding: '8px 12px', background: passenger.is_banned ? BLUE : '#DC2626', color: 'white', border: 0, borderRadius: '6px', cursor: 'pointer' }}>{busyId === passenger.id ? '...' : passenger.is_banned ? 'Unban' : 'Ban'}</button>
          </div>
        </div>
        {expanded && <div style={{ display: 'flex', gap: 12, marginTop: 12, flexWrap: 'wrap' }}>
          <div><div style={{ fontSize: 12, color: '#667085', marginBottom: 4 }}>Selfie {passenger.selfie_url ? '✅' : '❌'}</div>{selfie ? <img src={selfie} alt="Selfie" style={{ width: 140, height: 140, objectFit: 'cover', borderRadius: 8 }} onError={(e) => { (e.target as HTMLImageElement).style.display = 'none' }} /> : <div style={{ fontSize: 12, color: '#B42318' }}>No selfie uploaded</div>}</div>
          <div><div style={{ fontSize: 12, color: '#667085', marginBottom: 4 }}>SA ID Document {passenger.id_document_url ? '✅' : '❌'}</div>{idPhoto ? <img src={idPhoto} alt="ID" style={{ width: 220, height: 140, objectFit: 'cover', borderRadius: 8 }} onError={(e) => { (e.target as HTMLImageElement).style.display = 'none' }} /> : <div style={{ fontSize: 12, color: '#B42318' }}>No ID document uploaded</div>}</div>
          <div style={{ fontSize: 12, color: '#344054' }}><div>ID Number: <strong>{passenger.id_number || 'MISSING'}</strong></div><div style={{ marginTop: 6 }}>Check: Does ID number match photo?<br />Does selfie face match ID photo face?</div><a href={idPhoto || undefined} target="_blank" rel="noreferrer" style={{ color: BLUE }}>Open ID full size ↗</a></div>
        </div>}
      </section>
    })}
    {!loading && filtered.length === 0 && <p>No passengers found.</p>}
  </main>
}