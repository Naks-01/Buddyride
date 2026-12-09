import { supabase } from '../lib/supabase'
import type { Profile } from '../lib/supabase'

type Props = {
  profile: Profile
  isDark: boolean
  theme: any
  THEME_BG: string
  THEME_BORDER: string
  THEME_TEXT: string
  THEME_SUB: string
  showMenu: boolean
  setShowMenu: (v: boolean) => void
  showDocs: boolean
  setShowDocs: (v: boolean) => void
  showFix: boolean
  setShowFix: (v: boolean) => void
  avatarUrl: string | null
  showAvatar: boolean
  avatarError: boolean
  setAvatarError: (v: boolean) => void
  initials: string
  uploadingPhoto: boolean
  fileRef: any
  vMake: string
  vModel: string
  vReg: string
  setTheme: (t: any) => void
  go: (path: string) => void
  bundleCredits: number | null
  IDENTITY_DOCS: any[]
  REST_DOCS: any[]
  getDocStatus: (id: string) => string
  getDocIcon: (id: string) => string
  uploadingDoc: string | null
  docInputRefs: any
  uploadDoc: (id: string, f: File) => void
  identityDoneCount: number
  restDoneCount: number
  totalVerified: number
  totalCount: number
  allZones: { id: string, name: string }[]
  selectedZones: string[]
  setSelectedZones: (fn: any) => void
  CATEGORIES: any[]
  selectedRideType: string
  setSelectedRideType: (v: string) => void
  vColour: string
  setVColour: (v: string) => void
  vYear: string
  setVYear: (v: string) => void
  setVMake: (v: string) => void
  setVModel: (v: string) => void
  setVReg: (v: string) => void
  savingFix: boolean
  saveFix: () => void
  PickupDistanceCard: React.ReactNode
}

const BLUE = '#0066FF'

function docLabel(status: string) {
  if (status === 'verified') return '✓ Verified'
  if (status === 'pending') return '⏳ Pending'
  if (status === 'rejected') return '✕ Rejected — re-upload'
  return '✕ Missing'
}
function docColor(status: string) {
  if (status === 'verified') return '#12B76A'
  if (status === 'pending') return '#F79009'
  return '#EF4444'
}

export function DriverMenu(p: Props) {
  const { isDark, THEME_BG, THEME_BORDER, THEME_TEXT, THEME_SUB } = p
  return (
    <>
      {p.showMenu && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 7000, display: 'flex' }}>
          <div style={{ width: '88%', maxWidth: 360, height: '100%', background: isDark ? '#0f172a' : '#F0F6FF', overflowY: 'auto', boxShadow: '8px 0 30px rgba(0,0,0,0.3)' }}>
            <div style={{ background: isDark ? '#1e293b' : '#fff', padding: '16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: `1px solid ${THEME_BORDER}`, position: 'sticky', top: 0, zIndex: 2 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span style={{ width: 32, height: 32, background: BLUE, color: '#fff', borderRadius: 8, display: 'grid', placeItems: 'center', fontWeight: 800 }}>B</span><span style={{ fontWeight: 800, color: THEME_TEXT }}>BuddyRide Driver</span></div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <button onClick={() => p.setTheme(isDark ? 'light' : 'dark')} style={{ width: 36, height: 36, borderRadius: '50%', border: `1px solid ${THEME_BORDER}`, background: isDark ? '#334155' : '#F2F4F7', color: THEME_TEXT, cursor: 'pointer', display: 'grid', placeItems: 'center', fontSize: 16 }}>{isDark ? '☀️' : '🌙'}</button>
                <button onClick={() => p.setShowMenu(false)} style={{ width: 36, height: 36, borderRadius: '50%', border: 0, background: isDark ? '#334155' : '#F2F4F7', color: THEME_TEXT, fontWeight: 800, cursor: 'pointer' }}>✕</button>
              </div>
            </div>
            <div style={{ margin: 14, background: isDark ? '#1e293b' : '#fff', borderRadius: 20, padding: 16, border: `1px solid ${THEME_BORDER}` }}>
              <div style={{ display: 'flex', gap: 12 }}>
                <div style={{ width: 60, height: 60, borderRadius: '50%', background: '#DBEAFE', border: `2px solid ${BLUE}`, display: 'grid', placeItems: 'center', fontSize: 20, fontWeight: 800, color: BLUE, overflow: 'hidden', flexShrink: 0 }}>
                  {p.showAvatar ? (<img src={p.avatarUrl!} alt="profile" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} onError={() => p.setAvatarError(true)} />) : (<span>{p.initials}</span>)}
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 800, color: THEME_TEXT, fontSize: 15, lineHeight: 1.2 }}>{p.profile.full_name || 'Driver'}</div>
                  <span style={{ fontSize: 10, background: '#EFF6FF', color: BLUE, padding: '2px 8px', borderRadius: 999, fontWeight: 800, border: `1px solid ${BLUE}33` }}>🛡️ Inside App</span>
                  <button onClick={() => p.fileRef.current?.click()} style={{ display: 'block', fontSize: 12, color: BLUE, fontWeight: 700, marginTop: 4, border: 0, background: 'transparent', cursor: 'pointer', padding: 0 }}>{p.uploadingPhoto ? 'Uploading...' : 'Change profile photo'}</button>
                </div>
              </div>
              <div style={{ fontSize: 12, color: THEME_SUB, marginTop: 10, fontWeight: 600 }}>{(p.profile as any).phone || ''} • {p.vMake} {p.vModel} {p.vReg ? `• ${p.vReg}` : ''}</div>
            </div>
            <div style={{ padding: '0 14px 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div style={{ fontSize: 10, fontWeight: 800, color: THEME_SUB, textTransform: 'uppercase', letterSpacing: 1, marginTop: 4, padding: '0 4px' }}>Quick Actions</div>
              {[
                { label: 'My Documents', sub: 'Manage your documents', icon: '📄', action: () => { p.setShowMenu(false); setTimeout(() => p.setShowDocs(true), 100) } },
                { label: 'My Profile', sub: 'Vehicle, zones', icon: '👤', action: () => { p.setShowMenu(false); p.setShowFix(true) } },
                { label: 'Earnings', sub: 'Your payouts', icon: '💳', action: () => p.go('/driver/earnings') },
                { label: 'My Trips', sub: 'History', icon: '🚕', action: () => p.go('/driver/trips') },
                { label: 'My Bundles', sub: `${p.bundleCredits ?? 0} trips left`, icon: '📦', action: () => p.go('/driver/bundle') },
              ].map(m => (
                <button key={m.label} onClick={m.action} style={{ width: '100%', background: isDark ? '#1e293b' : '#fff', borderRadius: 16, padding: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', border: `1px solid ${THEME_BORDER}`, cursor: 'pointer', textAlign: 'left' }}>
                  <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}><span style={{ width: 36, height: 36, background: '#DBEAFE', borderRadius: '50%', display: 'grid', placeItems: 'center', fontSize: 16 }}>{m.icon}</span><span><div style={{ fontWeight: 700, color: THEME_TEXT, fontSize: 13 }}>{m.label}</div><div style={{ fontSize: 10, color: THEME_SUB }}>{m.sub}</div></span></span>
                  <span style={{ color: BLUE, fontWeight: 800 }}>›</span>
                </button>
              ))}
              {p.PickupDistanceCard}
              <button onClick={() => p.setTheme(isDark ? 'light' : 'dark')} style={{ width: '100%', background: isDark ? '#1e293b' : '#fff', borderRadius: 16, padding: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', border: `1px solid ${THEME_BORDER}`, cursor: 'pointer' }}>
                <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}><span style={{ width: 36, height: 36, background: '#FEF3C7', borderRadius: '50%', display: 'grid', placeItems: 'center', fontSize: 16 }}>{isDark ? '☀️' : '🌙'}</span><span style={{ textAlign: 'left' }}><div style={{ fontWeight: 700, color: THEME_TEXT, fontSize: 13 }}>{isDark ? 'Day Mode' : 'Night Mode'}</div><div style={{ fontSize: 10, color: THEME_SUB }}>{isDark ? 'Switch to light' : 'Switch to dark'}</div></span></span>
                <span style={{ color: BLUE, fontWeight: 800 }}>{isDark ? '☀️' : '🌙'}</span>
              </button>
              <button onClick={() => { if (confirm('Log out?')) { p.setShowMenu(false); supabase.auth.signOut() } }} style={{ width: '100%', background: isDark ? '#1e293b' : '#fff', color: '#EF4444', borderRadius: 16, padding: 14, border: `1px solid ${isDark ? '#7F1D1D' : '#FECACA'}`, fontWeight: 800, cursor: 'pointer', marginTop: 6 }}>Log out</button>
            </div>
          </div>
          <div style={{ flex: 1, background: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(2px)' }} onClick={() => p.setShowMenu(false)} />
        </div>
      )}

      {p.showDocs && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 8000, background: THEME_BG, overflowY: 'auto' }}>
          <div style={{ position: 'sticky', top: 0, background: THEME_BG, padding: '12px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: `1px solid ${THEME_BORDER}`, zIndex: 2 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <button onClick={() => p.setShowDocs(false)} style={{ width: 36, height: 36, borderRadius: '50%', border: `1px solid ${THEME_BORDER}`, background: isDark ? '#1e293b' : '#fff', color: THEME_TEXT, fontWeight: 800, cursor: 'pointer' }}>‹</button>
              <span style={{ fontWeight: 800, color: THEME_TEXT }}>My Documents</span>
            </div>
            <span style={{ fontSize: 11, padding: '4px 10px', borderRadius: 999, fontWeight: 800, background: p.totalVerified === p.totalCount ? '#ECFDF3' : '#FFFAEB', color: p.totalVerified === p.totalCount ? '#12B76A' : '#F79009' }}>{p.totalVerified}/{p.totalCount} verified</span>
          </div>
          <div style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12, paddingBottom: 40 }}>
            <div style={{ background: isDark ? '#111a2a' : '#fff', borderRadius: 20, padding: 14, border: `1px solid ${THEME_BORDER}` }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
                <span style={{ fontWeight: 800, fontSize: 13, color: THEME_TEXT }}>✅ Step 1 - Identity</span>
                <span style={{ fontSize: 11, padding: '3px 8px', borderRadius: 999, fontWeight: 800, background: p.identityDoneCount === p.IDENTITY_DOCS.length ? '#ECFDF3' : '#EFF6FF', color: p.identityDoneCount === p.IDENTITY_DOCS.length ? '#12B76A' : BLUE }}>{p.identityDoneCount}/{p.IDENTITY_DOCS.length}</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {p.IDENTITY_DOCS.map((doc: any) => {
                  const status = p.getDocStatus(doc.id)
                  return (
                    <div key={doc.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px', background: status === 'verified' ? '#ECFDF3' : isDark ? '#0b1120' : '#F8FAFC', borderRadius: 12, border: `1px solid ${status === 'verified' ? '#ABEFC6' : THEME_BORDER}` }}>
                      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}><span>{p.getDocIcon(doc.id)}</span><div><div style={{ fontWeight: 700, fontSize: 13, color: THEME_TEXT }}>{doc.label}</div><div style={{ fontSize: 11, color: docColor(status), fontWeight: 700 }}>{docLabel(status)}</div></div></div>
                      <div>
                        <input type="file" accept="image/*,.pdf" ref={(el: any) => { p.docInputRefs.current[doc.id] = el }} style={{ display: 'none' }} onChange={e => { const f = e.target.files?.[0]; if (f) p.uploadDoc(doc.id, f); e.target.value = '' }} />
                        <button onClick={() => p.docInputRefs.current[doc.id]?.click()} disabled={p.uploadingDoc === doc.id} style={{ padding: '6px 12px', borderRadius: 999, border: 0, background: status === 'missing' || status === 'rejected' ? BLUE : '#EFF6FF', color: status === 'missing' || status === 'rejected' ? '#fff' : BLUE, fontWeight: 800, fontSize: 12 }}>{p.uploadingDoc === doc.id ? '...' : status === 'missing' || status === 'rejected' ? 'Upload' : 'Update'}</button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
            <div style={{ background: isDark ? '#111a2a' : '#fff', borderRadius: 20, padding: 14, border: `2px solid ${BLUE}30` }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
                <span style={{ fontWeight: 800, fontSize: 13, color: THEME_TEXT }}>🚀 Step 2 - Vehicle & Safety</span>
                <span style={{ fontSize: 11, padding: '3px 8px', borderRadius: 999, fontWeight: 800, background: p.restDoneCount === p.REST_DOCS.length ? '#ECFDF3' : '#FFFAEB', color: p.restDoneCount === p.REST_DOCS.length ? '#12B76A' : '#F79009' }}>{p.restDoneCount}/{p.REST_DOCS.length}</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {p.REST_DOCS.map((doc: any) => {
                  const status = p.getDocStatus(doc.id)
                  return (
                    <div key={doc.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px', background: status === 'verified' ? '#ECFDF3' : isDark ? '#0b1120' : '#F8FAFC', borderRadius: 12, border: `1px solid ${status === 'verified' ? '#ABEFC6' : THEME_BORDER}` }}>
                      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flex: 1 }}><span>{p.getDocIcon(doc.id)}</span><div style={{ flex: 1 }}><div style={{ fontWeight: 700, fontSize: 13, color: THEME_TEXT }}>{doc.label}</div><div style={{ fontSize: 11, color: docColor(status), fontWeight: 700 }}>{docLabel(status)}</div></div></div>
                      <div style={{ marginLeft: 8 }}>
                        <input type="file" accept="image/*,.pdf" ref={(el: any) => { p.docInputRefs.current[doc.id] = el }} style={{ display: 'none' }} onChange={e => { const f = e.target.files?.[0]; if (f) p.uploadDoc(doc.id, f); e.target.value = '' }} />
                        <button onClick={() => p.docInputRefs.current[doc.id]?.click()} disabled={p.uploadingDoc === doc.id} style={{ padding: '6px 12px', borderRadius: 999, border: 0, background: status === 'missing' || status === 'rejected' ? BLUE : isDark ? '#1e293b' : '#EFF6FF', color: status === 'missing' || status === 'rejected' ? '#fff' : BLUE, fontWeight: 800, fontSize: 12 }}>{p.uploadingDoc === doc.id ? '...' : status === 'missing' || status === 'rejected' ? 'Upload' : 'Update'}</button>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {p.showFix && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 6000, background: 'rgba(0,0,0,0.5)', display: 'grid', placeItems: 'end center' }}>
          <div style={{ width: '100%', maxWidth: 480, background: THEME_BG, borderRadius: '20px 20px 0 0', padding: 20, maxHeight: '85dvh', overflowY: 'auto', color: THEME_TEXT, border: `1px solid ${THEME_BORDER}` }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}><h3 style={{ margin: 0, fontWeight: 800 }}>Complete to Go Online</h3><button onClick={() => p.setShowFix(false)} style={{ border: 0, background: isDark ? '#1e293b' : '#F2F4F7', borderRadius: 999, padding: '6px 12px', fontWeight: 800, color: THEME_TEXT }}>✕</button></div>
            <div style={{ fontWeight: 800, margin: '12px 0 6px', fontSize: 13 }}>📍 Service Area</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {p.allZones.map((z: any) => { const on = p.selectedZones.includes(z.id); return <button key={z.id} onClick={() => p.setSelectedZones((s: string[]) => on ? s.filter(x => x !== z.id) : [...s, z.id])} style={{ padding: '10px 14px', borderRadius: 999, border: on ? `2px solid ${BLUE}` : `1px solid ${THEME_BORDER}`, background: on ? (isDark ? '#1e293b' : '#EFF6FF') : THEME_BG, color: on ? BLUE : THEME_TEXT, fontWeight: 800 }}>{on ? '✓ ' : ''}{z.name}</button> })}
              {!p.allZones.length && <p style={{ color: THEME_SUB }}>No active service areas are configured. Contact BuddyRide support.</p>}
            </div>
            <div style={{ fontWeight: 800, margin: '16px 0 6px', fontSize: 13 }}>🚙 Ride Type</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {p.CATEGORIES.map((t: any) => { const on = p.selectedRideType === t.id; return <button key={t.id} onClick={() => p.setSelectedRideType(t.id)} style={{ padding: '12px 14px', borderRadius: 12, border: on ? `2px solid ${BLUE}` : `1px solid ${THEME_BORDER}`, background: on ? (isDark ? '#1e293b' : '#EFF6FF') : THEME_BG, color: on ? BLUE : THEME_TEXT, fontWeight: 800, textAlign: 'left' }}>{on ? '✓ ' : ''}{t.name} • {t.seats}<div style={{ fontSize: 11, fontWeight: 400, color: THEME_SUB }}>{t.desc}</div></button> })}
            </div>
            <div style={{ fontWeight: 800, margin: '16px 0 6px', fontSize: 13 }}>🚗 Vehicle Details</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <input value={p.vMake} onChange={e => p.setVMake(e.target.value)} placeholder="Vehicle Make" style={{ padding: 12, borderRadius: 12, border: `1px solid ${THEME_BORDER}`, background: THEME_BG, color: THEME_TEXT }} />
              <input value={p.vModel} onChange={e => p.setVModel(e.target.value)} placeholder="Vehicle Model" style={{ padding: 12, borderRadius: 12, border: `1px solid ${THEME_BORDER}`, background: THEME_BG, color: THEME_TEXT }} />
              <input value={p.vColour} onChange={e => p.setVColour(e.target.value)} placeholder="Colour" style={{ padding: 12, borderRadius: 12, border: `1px solid ${THEME_BORDER}`, background: THEME_BG, color: THEME_TEXT }} />
              <input value={p.vReg} onChange={e => p.setVReg(e.target.value)} placeholder="Registration" style={{ padding: 12, borderRadius: 12, border: `1px solid ${THEME_BORDER}`, background: THEME_BG, color: THEME_TEXT }} />
              <input value={p.vYear} onChange={e => p.setVYear(e.target.value)} placeholder="Year" style={{ padding: 12, borderRadius: 12, border: `1px solid ${THEME_BORDER}`, background: THEME_BG, color: THEME_TEXT }} />
            </div>
            <button onClick={() => p.saveFix()} disabled={p.savingFix} style={{ width: '100%', minHeight: 48, marginTop: 16, border: 0, borderRadius: 12, background: BLUE, color: 'white', fontWeight: 800 }}>{p.savingFix ? 'Saving...' : 'Save'}</button>
          </div>
        </div>
      )}
    </>
  )
}