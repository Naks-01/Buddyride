import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

const BLUE = '#0066FF'
const BLUE_DARK = '#0052CC'

type SosReport = { id: string, created_at?: string, status?: string, message?: string, description?: string, user_id?: string, ride_id?: string, user_name?: string, user_phone?: string, user_role?: string, type?: string, resolved_at?: string | null, admin_note?: string | null, acknowledged_at?: string | null }
type Complaint = { id: string, created_at?: string, status?: string, message?: string, description?: string, complaint?: string, user_id?: string, passenger_id?: string, driver_id?: string, ride_id?: string, user_name?: string, user_phone?: string, user_role?: string, resolved_at?: string | null, admin_note?: string | null, acknowledged_at?: string | null }

function toWhatsAppNumber(phone: string | null | undefined) {
  if (!phone) return ''
  let digits = phone.replace(/\D/g, '')
  if (digits.startsWith('0')) digits = '27' + digits.slice(1)
  if (digits.startsWith('27') && digits.length === 11) return digits
  if (digits.length === 9) return '27' + digits
  return digits
}

function isResolvedStatus(s: string | null | undefined) {
  const v = String(s || '').toLowerCase().trim()
  return v === 'resolved' || v === 'closed'
}

export function AdminSupport({ onBack }: { onBack: () => void }) {
  const [reports, setReports] = useState<SosReport[]>([])
  const [complaints, setComplaints] = useState<Complaint[]>([])
  const [error, setError] = useState('')
  const [msg, setMsg] = useState('')
  const [filter, setFilter] = useState<'all' | 'open' | 'resolved'>('open')
  // FIXED: Complaints tab - was SOS only, complaints were counted on Dashboard but never visible here
  const [tab, setTab] = useState<'sos' | 'complaints'>('sos')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  async function load(silent = false) {
    if (!silent) setLoading(true)
    try {
      const [{ data, error: loadError }, { data: compData, error: compError }] = await Promise.all([
        supabase.from('sos_reports').select('*').order('created_at', { ascending: false }).limit(200),
        supabase.from('complaints').select('*').order('created_at', { ascending: false }).limit(200),
      ])
      if (loadError) throw loadError
      if (compError) console.warn('Could not load complaints:', compError.message)
      const rows = (data || []) as SosReport[]
      const compRows = (compData || []) as Complaint[]
      const ids = [...new Set([...rows.map(r => r.user_id), ...compRows.map(c => c.user_id || (c as any).passenger_id || (c as any).driver_id)].filter(Boolean))] as string[]
      let enriched = rows
      let enrichedComp = compRows
      if (ids.length) {
        const { data: profiles } = await supabase.from('profiles').select('id,full_name,phone,phone_number,role').in('id', ids)
        const map = Object.fromEntries((profiles || []).map((p: any) => [p.id, { ...p, phone: p.phone ?? p.phone_number }]))
        enriched = rows.map(r => {
          const p: any = r.user_id ? map[r.user_id] : null
          return p ? { ...r, user_name: p.full_name, user_phone: p.phone, user_role: p.role } : r
        })
        enrichedComp = compRows.map(c => {
          const uid = c.user_id || (c as any).passenger_id || (c as any).driver_id
          const p: any = uid ? map[uid] : null
          return p ? { ...c, user_id: uid, user_name: p.full_name, user_phone: p.phone, user_role: p.role } : { ...c, user_id: uid }
        })
      }
      setReports(enriched)
      setComplaints(enrichedComp)
      setError('')
    } catch (e: any) { setError('Could not load SOS reports: ' + (e?.message || String(e))) } finally { setLoading(false) }
  }

  useEffect(() => {
    void load()
    const ch = supabase.channel('admin-sos-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sos_reports' }, () => { void load(true) })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'complaints' }, () => { void load(true) })
      .subscribe()
    return () => { void supabase.removeChannel(ch) }
  }, [])

  async function updateStatus(report: SosReport | Complaint, table: 'sos_reports' | 'complaints', status: string, note?: string) {
    setBusyId(report.id)
    setError('')
    setMsg('')
    try {
      const base: Record<string, any> = { status }
      if (status === 'resolved') base.resolved_at = new Date().toISOString()
      if (status === 'acknowledged') base.acknowledged_at = new Date().toISOString()
      if (note !== undefined) base.admin_note = note
      if (status === 'open') {
        base.resolved_at = null
        base.acknowledged_at = null
        // FIXED: Clear old resolved note on reopen - was leaving "confirmed safe" as current note
        base.admin_note = null
      }
      let { error: updateError } = await supabase.from(table).update(base as any).eq('id', report.id)
      if (updateError && /resolved_at|acknowledged_at|admin_note|column/i.test(updateError.message)) {
        const fallback: Record<string, any> = { status }
        const retry = await supabase.from(table).update(fallback as any).eq('id', report.id)
        updateError = retry.error
      }
      if (updateError) throw updateError
      const label = table === 'sos_reports' ? 'SOS' : 'Complaint'
      if (table === 'sos_reports') setReports(prev => prev.map(r => r.id === report.id ? { ...r, status, resolved_at: status === 'resolved' ? new Date().toISOString() : status === 'open' ? null : r.resolved_at, admin_note: status === 'open' ? null : (note ?? r.admin_note) } : r))
      else setComplaints(prev => prev.map(r => r.id === report.id ? { ...r, status, resolved_at: status === 'resolved' ? new Date().toISOString() : status === 'open' ? null : r.resolved_at, admin_note: status === 'open' ? null : (note ?? r.admin_note) } : r))
      setMsg(`✅ ${label} ${report.id.slice(0, 8)} → ${status}`)
    } catch (e: any) { setError(e?.message || String(e)) } finally { setBusyId(null) }
  }

  async function resolve(report: SosReport | Complaint, table: 'sos_reports' | 'complaints') {
    const label = table === 'sos_reports' ? 'SOS' : 'Complaint'
    if (!confirm(`Mark ${label} ${report.id.slice(0, 8)} as resolved?`)) return
    const note = prompt('Admin note (optional - what did you do?):', table === 'sos_reports' ? 'Called user, confirmed safe' : 'Called user, resolved issue')
    await updateStatus(report, table, 'resolved', note ?? undefined)
  }

  async function acknowledge(report: SosReport | Complaint, table: 'sos_reports' | 'complaints') {
    // FIXED: Confirm first - was one misclick = "Admin handling it" with no one handling it
    if (!confirm(`Acknowledge ${table === 'sos_reports' ? 'SOS' : 'Complaint'} ${report.id.slice(0, 8)}? This means you are now handling it.`)) return
    await updateStatus(report, table, 'acknowledged', 'Admin acknowledged - calling user')
  }

  async function reopen(report: SosReport | Complaint, table: 'sos_reports' | 'complaints') {
    if (!confirm(`Reopen ${table === 'sos_reports' ? 'SOS' : 'Complaint'} ${report.id.slice(0, 8)}?`)) return
    await updateStatus(report, table, 'open')
  }

  const filtered = reports.filter(r => {
    if (filter === 'open') return !isResolvedStatus(r.status)
    if (filter === 'resolved') return isResolvedStatus(r.status)
    return true
  })
  const filteredComplaints = complaints.filter(r => {
    if (filter === 'open') return !isResolvedStatus(r.status)
    if (filter === 'resolved') return isResolvedStatus(r.status)
    return true
  })
  const openCount = reports.filter(r => !isResolvedStatus(r.status)).length
  const openComplaints = complaints.filter(r => !isResolvedStatus(r.status)).length

  function renderCard(report: SosReport | Complaint, table: 'sos_reports' | 'complaints') {
    const resolved = isResolvedStatus(report.status)
    const acknowledged = String(report.status || '').toLowerCase() === 'acknowledged'
    const wa = toWhatsAppNumber(report.user_phone)
    const tel = wa ? `+${wa}` : (report.user_phone ?? '')
    const text = (report as any).message ?? (report as any).description ?? (report as any).complaint ?? 'No report details supplied.'
    const label = table === 'sos_reports' ? '🚨 SOS' : '💬 Complaint'
    return (
      <article key={report.id} style={{ background: resolved ? '#fff' : acknowledged ? '#fff' : '#FEF3F2', borderLeft: `4px solid ${resolved ? BLUE : acknowledged ? '#F59E0B' : '#DC2626'}`, padding: '12px', borderRadius: '8px', marginTop: '10px', border: '1px solid #EDF0F3' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <strong>{label} {report.id.slice(0, 8)} {(report as any).type ? `· ${(report as any).type}` : ''}</strong>
          <span style={{ fontSize: 11, padding: '3px 10px', borderRadius: 10, background: resolved ? '#E6F0FF' : acknowledged ? '#FFFAEB' : '#FECDCA', color: resolved ? BLUE_DARK : acknowledged ? '#B54708' : '#B42318', fontWeight: 800 }}>{(report.status ?? 'OPEN').toUpperCase()}</span>
        </div>
        <div style={{ fontSize: 13, marginTop: 6 }}>User: <strong>{report.user_name ?? report.user_id ?? 'Unknown'}</strong> {report.user_role ? `(${report.user_role})` : ''} · Ride: {report.ride_id ? report.ride_id.slice(0, 8) : 'N/A'} · Phone: {report.user_phone ?? 'No phone'}</div>
        <p style={{ margin: '8px 0' }}>{text}</p>
        {report.admin_note && <p style={{ fontSize: 12, color: '#067647' }}>Admin note: {report.admin_note}</p>}
        {report.created_at && <small style={{ color: '#667085' }}>{new Date(report.created_at).toLocaleString()}{report.resolved_at ? ` • Resolved: ${new Date(report.resolved_at).toLocaleString()}` : ''}</small>}
        <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
          {tel && <a href={`tel:${tel}`} style={{ padding: '8px 14px', borderRadius: 8, background: BLUE, color: 'white', fontWeight: 800, textDecoration: 'none' }}>📞 Call {report.user_name ?? 'User'}</a>}
          {wa && <a href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer" style={{ padding: '8px 14px', borderRadius: 8, background: BLUE, color: 'white', fontWeight: 800, textDecoration: 'none' }}>WhatsApp</a>}
          {!resolved && !acknowledged && <button disabled={busyId === report.id} onClick={() => void acknowledge(report, table)} style={{ padding: '8px 14px', borderRadius: 8, background: '#F59E0B', color: 'white', fontWeight: 800, border: 0, cursor: 'pointer' }}>{busyId === report.id ? '...' : '👀 Acknowledge'}</button>}
          {!resolved && <button disabled={busyId === report.id} onClick={() => void resolve(report, table)} style={{ padding: '8px 14px', borderRadius: 8, background: BLUE, color: 'white', fontWeight: 800, border: 0, cursor: 'pointer' }}>{busyId === report.id ? '...' : 'Mark Resolved ✓'}</button>}
          {resolved && <button disabled={busyId === report.id} onClick={() => void reopen(report, table)} style={{ padding: '8px 14px', borderRadius: 8, background: '#F2F4F7', color: '#344054', fontWeight: 800, border: '1px solid #EDF0F3', cursor: 'pointer' }}>{busyId === report.id ? '...' : '↩ Reopen'}</button>}
        </div>
      </article>
    )
  }

  return (
    <main style={{ minHeight: '100vh', background: '#F8F9FA', color: '#182230', padding: '16px', fontFamily: 'Inter, system-ui' }}>
      <button onClick={onBack} style={{ background: '#fff', color: '#182230', border: '1px solid #EDF0F3', padding: '8px 14px', borderRadius: 8, cursor: 'pointer' }}>← Admin home</button>
      <h1>SOS Support Reports</h1>
      {error && <p role="alert" style={{ color: '#B42318' }}>{error}</p>}
      {msg && <p style={{ color: '#067647', background: '#ECFDF3', padding: 10, borderRadius: 8 }}>{msg}</p>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '12px 0' }}>
        <div style={{ background: openCount > 0 ? '#FEF3F2' : '#fff', color: openCount > 0 ? '#B42318' : '#344054', padding: '10px 14px', borderRadius: 10, fontWeight: 800, border: '1px solid #EDF0F3' }}>🚨 {openCount} Open SOS</div>
        <div style={{ background: openComplaints > 0 ? '#FEF3F2' : '#fff', color: openComplaints > 0 ? '#B42318' : '#344054', padding: '10px 14px', borderRadius: 10, fontWeight: 800, border: '1px solid #EDF0F3' }}>💬 {openComplaints} Open Complaints</div>
        <div style={{ background: '#fff', padding: '10px 14px', borderRadius: 10, border: '1px solid #EDF0F3' }}>Total: {reports.length + complaints.length}</div>
        <button onClick={() => load()} style={{ padding: '8px 14px', borderRadius: 20, background: BLUE, color: 'white', border: 0, fontWeight: 700 }}>{loading ? '...' : '↻ Refresh'}</button>
        <a href="tel:10111" style={{ padding: '8px 14px', borderRadius: 20, background: '#DC2626', color: 'white', fontWeight: 800, textDecoration: 'none' }}>🚓 Call SAPS 10111</a>
      </div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
        <button onClick={() => setTab('sos')} style={{ padding: '8px 16px', borderRadius: 20, border: '1px solid #EDF0F3', background: tab === 'sos' ? BLUE : '#fff', color: tab === 'sos' ? 'white' : '#344054', fontWeight: 800, cursor: 'pointer' }}>🚨 SOS ({reports.length})</button>
        <button onClick={() => setTab('complaints')} style={{ padding: '8px 16px', borderRadius: 20, border: '1px solid #EDF0F3', background: tab === 'complaints' ? BLUE : '#fff', color: tab === 'complaints' ? 'white' : '#344054', fontWeight: 800, cursor: 'pointer' }}>💬 Complaints ({complaints.length})</button>
      </div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
        {(['open', 'all', 'resolved'] as const).map(f => (
          <button key={f} onClick={() => setFilter(f)} style={{ padding: '6px 14px', borderRadius: 20, border: '1px solid #EDF0F3', background: filter === f ? BLUE : '#fff', color: filter === f ? 'white' : '#344054', fontWeight: 700, textTransform: 'capitalize', cursor: 'pointer' }}>{f}</button>
        ))}
      </div>
      {loading && <p>Loading SOS reports...</p>}
      {tab === 'sos' && openCount > 0 && filter === 'open' && <p style={{ background: '#FEF3F2', color: '#B42318', padding: 12, borderRadius: 10, fontWeight: 700 }}>⚠️ Action needed: Call the user immediately. If someone is in danger, call SAPS 10111.</p>}
      {tab === 'sos' && filtered.map(report => renderCard(report, 'sos_reports'))}
      {tab === 'complaints' && filteredComplaints.map(report => renderCard(report, 'complaints'))}
      {!loading && tab === 'sos' && filtered.length === 0 && <p>No SOS reports found{filter !== 'all' ? ` in ${filter}` : ''}.</p>}
      {!loading && tab === 'complaints' && filteredComplaints.length === 0 && <p>No complaints found{filter !== 'all' ? ` in ${filter}` : ''}.</p>}
    </main>
  )
}