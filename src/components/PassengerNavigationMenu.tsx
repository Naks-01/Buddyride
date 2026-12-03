import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import type { Profile } from '../lib/supabase'
import { supabase } from '../lib/supabase'
import { uploadProfilePhoto } from '../lib/uploadProfilePhoto'
import compressImageFile from '../lib/compressImageFile'
import { isValidSAId } from './PassengerSafetyModal'

const BLUE = '#0066FF'
const BLUE_DARK = '#0052CC'
const BLUE_LIGHT = '#E6F0FF'

type View = 'main'|'profile'|'trips'|'help'
type Theme = 'light' | 'dark'
type PassengerRide = { id: string; pickup_address: string | null; dropoff_address: string | null; fare: number | null; created_at: string | null; status: string | null; payment_method: string | null; ride_category: string | null }

function errMsg(e: any) { return e?.message || e?.error_description || (typeof e === 'string' ? e : JSON.stringify(e)) }

interface Props {
  isOpen?: boolean; onClose?: () => void; profile?: Profile | null; onSignOut?: () => void
  userName?: string; theme?: Theme; onThemeChange?: (theme: Theme) => void
  verificationStatus?: string; verificationRejectionReason?: string; onReuploadVerification?: () => void
}

export function PassengerNavigationMenu({ isOpen: propIsOpen, onClose, profile, onSignOut, userName: propUserName, theme: propTheme, verificationStatus, verificationRejectionReason, onReuploadVerification }: Props) {
  const [internalOpen, setInternalOpen] = useState(false)
  const [view, setView] = useState<View>('main')
  const [avatarUrl, setAvatarUrl] = useState(profile?.avatar_url || '')
  const [photoError, setPhotoError] = useState('')
  const [photoUploading, setPhotoUploading] = useState(false)
  const [profileVerificationStatus, setProfileVerificationStatus] = useState(verificationStatus || profile?.verification_status || 'not_started')
  const [verificationIdNumber, setVerificationIdNumber] = useState(profile?.id_number || '')
  const [verificationSelfie, setVerificationSelfie] = useState<File | null>(null)
  const [verificationIdPhoto, setVerificationIdPhoto] = useState<File | null>(null)
  const [verificationUploading, setVerificationUploading] = useState(false)
  const [verificationError, setVerificationError] = useState('')
  const selfieInputRef = useRef<HTMLInputElement>(null)
  const idPhotoInputRef = useRef<HTMLInputElement>(null)
  const [fullName, setFullName] = useState(profile?.full_name || '')
  const [phone, setPhone] = useState((profile as any)?.phone || (profile as any)?.phone_number || '')
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState('')
  const [rides, setRides] = useState<PassengerRide[]>([])
  const [ridesLoading, setRidesLoading] = useState(false)
  const [ridesError, setRidesError] = useState('')

  const isControlled = propIsOpen !== undefined
  const isOpen = isControlled ? propIsOpen : internalOpen
  const theme = propTheme ?? 'light'
  const isDark = theme === 'dark'
  const ink = isDark ? '#f8fafc' : '#111827'
  const muted = isDark ? '#a1a1aa' : '#6b7280'
  const border = isDark ? '#38383a' : '#e5e7eb'
  const soft = isDark ? '#242426' : '#F2F4F7'
  const surface = isDark ? '#171719' : '#ffffff'
  const controlSurface = isDark ? '#242426' : '#ffffff'
  const success = BLUE
  const danger = isDark ? '#f87171' : '#b42318'
  const name = propUserName || fullName || profile?.full_name || 'BuddyRide passenger'
  const ratingNum = Number((profile as any)?.rating ?? 0)
  const rating = ratingNum > 0 ? ratingNum.toFixed(2) : '—'
  const isVerified = (profile as any)?.is_verified === true || ['verified','approved'].includes(String(profileVerificationStatus || '').toLowerCase())
  const hasSubmittedVerification = !!(profile?.selfie_url || profile?.id_document_url || profile?.id_number)
  const isPendingVerification = !isVerified && (
    profileVerificationStatus === 'pending_verification'
    || (profileVerificationStatus === 'pending' && hasSubmittedVerification)
  )
  // FIX: Initials locally - was ui-avatars.com sending passenger name to 3rd party
  const initials = name.trim().split(/\s+/).map(p => p[0]).join('').slice(0, 2).toUpperCase() || 'BR'

  useEffect(() => {
    setFullName(profile?.full_name || '')
    setPhone((profile as any)?.phone || (profile as any)?.phone_number || '')
    setProfileVerificationStatus(verificationStatus || profile?.verification_status || 'not_started')
    setVerificationIdNumber(profile?.id_number || '')
    if (profile?.avatar_url) {
      if (typeof profile.avatar_url === 'string' && profile.avatar_url.startsWith('http')) setAvatarUrl(profile.avatar_url)
      else if (typeof profile.avatar_url === 'string') {
        try { const { data } = supabase.storage.from('profile-photos').getPublicUrl(profile.avatar_url); setAvatarUrl(data.publicUrl) } catch { setAvatarUrl(profile.avatar_url) }
      }
    }
  }, [profile?.avatar_url, profile?.full_name, profile?.id_number, profile?.verification_status, verificationStatus, (profile as any)?.phone, (profile as any)?.phone_number])

  const handleProfilePhotoUpload = async (file?: File) => {
    if (!file || !profile?.id) return
    setPhotoUploading(true); setPhotoError(''); setMsg('')
    try { setAvatarUrl(await uploadProfilePhoto(profile.id, file)); setMsg('Photo updated ✅') } catch (e: unknown) { setPhotoError(`Could not update profile photo: ${errMsg(e)}`) } finally { setPhotoUploading(false) }
  }

  function handleVerificationPhoto(kind: 'selfie' | 'id', event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (kind === 'selfie') setVerificationSelfie(null)
    else setVerificationIdPhoto(null)
    const extension = file.name.split('.').pop()?.toLowerCase() || ''
    if ((file.type && file.type !== 'image/jpeg') || !['jpg', 'jpeg'].includes(extension)) {
      setVerificationError('Please choose a JPG photo.')
      return
    }
    if (file.size > 20 * 1024 * 1024) {
      setVerificationError('Photo must be under 20 MB.')
      return
    }
    if (kind === 'selfie') setVerificationSelfie(file)
    else setVerificationIdPhoto(file)
    setVerificationError('')
  }

  async function submitPassengerVerification(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setVerificationError('')
    const idNumber = verificationIdNumber.trim()
    if (!/^\d{13}$/.test(idNumber) || !isValidSAId(idNumber)) {
      setVerificationError('Enter a valid 13-digit South African ID number.')
      return
    }
    if (!verificationSelfie || !verificationIdPhoto) {
      setVerificationError('Upload both your selfie and ID document.')
      return
    }

    setVerificationUploading(true)
    let updatedSelfieProfile = false
    let previousSelfieUrl: string | null = null
    let ownerId = ''
    try {
      const { data: { user }, error: userError } = await supabase.auth.getUser()
      if (userError) throw userError
      if (!user || user.id !== profile?.id) throw new Error('Please sign in again to verify this account.')
      ownerId = user.id

      const { data: currentProfile, error: profileError } = await supabase
        .from('profiles')
        .select('role,selfie_url')
        .eq('id', user.id)
        .single()
      if (profileError) throw profileError
      if (currentProfile.role !== 'passenger') throw new Error('Passenger account required.')
      previousSelfieUrl = currentProfile.selfie_url

      async function uploadPhoto(bucket: 'safety-selfies' | 'passenger-ids', filename: 'selfie.jpg' | 'id.jpg', file: File) {
        const compressed = await compressImageFile(file)
        const contentType = compressed.type || file.type || 'image/jpeg'
        if (contentType !== 'image/jpeg') throw new Error('Photo must be JPG.')
        if (compressed.size > 10 * 1024 * 1024) throw new Error('Processed photo must be under 10 MB.')
        const path = `${ownerId}/${filename}`
        const { error: uploadError } = await supabase.storage.from(bucket).upload(path, compressed, {
          contentType,
          upsert: true,
        })
        if (uploadError) throw uploadError
        return `${bucket}:${path}`
      }

      const selfieRef = await uploadPhoto('safety-selfies', 'selfie.jpg', verificationSelfie)
      const idDocumentRef = await uploadPhoto('passenger-ids', 'id.jpg', verificationIdPhoto)
      const { error: selfieUpdateError } = await supabase
        .from('profiles')
        .update({ selfie_url: selfieRef })
        .eq('id', user.id)
      if (selfieUpdateError) throw selfieUpdateError
      updatedSelfieProfile = true

      const { error: submitError } = await supabase.rpc('verify_passenger_safety', {
        p_method: 'id_both',
        p_id_number: idNumber,
        p_id_document_url: idDocumentRef,
      })
      if (submitError) throw submitError

      setProfileVerificationStatus('pending_verification')
      setVerificationIdNumber(idNumber)
      setVerificationSelfie(null)
      setVerificationIdPhoto(null)
      window.alert('Submitted! Waiting admin approval')
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error)
      if (updatedSelfieProfile) {
        const { error: rollbackError } = await supabase
          .from('profiles')
          .update({ selfie_url: previousSelfieUrl })
          .eq('id', ownerId)
        if (rollbackError) console.error('Could not restore the previous selfie reference:', rollbackError.message)
      }
      setVerificationError(message)
    } finally {
      setVerificationUploading(false)
    }
  }

  async function saveProfile() {
    if (!profile?.id) return
    setSaving(true); setMsg(''); setPhotoError('')
    try {
      if (isVerified && fullName.trim() !== (profile?.full_name || '').trim()) throw new Error('Name locked after Admin verification 🔒 Contact Admin on WhatsApp 064 101 8991 to change name.')
      const cleanPhone = phone.trim()
      if (cleanPhone && !/^0\d{9}$/.test(cleanPhone.replace(/[\s-()]/g, '')) && !/^\+27\d{9}$/.test(cleanPhone.replace(/[\s-()]/g, '')) && !/^27\d{9}$/.test(cleanPhone.replace(/[\s-()]/g, ''))) throw new Error('Enter a valid SA number: 0XX XXX XXXX or +27 XX XXX XXXX')
      const { error } = await supabase.from('profiles').update({ full_name: fullName.trim(), phone: cleanPhone, phone_number: cleanPhone } as any).eq('id', profile.id)
      if (error) throw error
      setMsg('Profile updated ✅'); setEditing(false)
    } catch (e: any) { setMsg(errMsg(e)) } finally { setSaving(false) }
  }

  const close = () => { if (onClose) onClose(); else setInternalOpen(false); setView('main') }
  const open = () => { setView('main'); setInternalOpen(true) }

  useEffect(() => {
    if (!isOpen || view !== 'trips' || !profile?.id) return
    let active = true; setRidesLoading(true); setRidesError('')
    void supabase.from('rides').select('id,pickup_address,dropoff_address,fare,created_at,status,payment_method,ride_category').eq('passenger_id', profile.id).order('created_at', { ascending: false }).limit(50).then(({ data, error }) => { if (!active) return; if (error) { setRidesError(error.message); setRides([]) } else setRides((data || []) as PassengerRide[]); setRidesLoading(false) })
    return () => { active = false }
  }, [isOpen, view, profile?.id])

  useEffect(() => {
    if (!isOpen) return
    const prev = document.body.style.overflow
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    document.body.style.overflow = 'hidden'; document.addEventListener('keydown', onKeyDown)
    return () => { document.body.style.overflow = prev; document.removeEventListener('keydown', onKeyDown) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen])

  const itemStyle = { width: '100%', minHeight: 56, display: 'flex', alignItems: 'center', gap: 16, padding: '12px 4px', background: surface, color: ink, textAlign: 'left' as const, borderBottom: `1px solid ${border}`, borderRadius: 0 }
  const iconStyle = { width: 28, flexShrink: 0, textAlign: 'center' as const, fontSize: 21 }
  const backButton = (<button type="button" onClick={() => setView('main')} style={{ display: 'block', padding: '8px 0', marginBottom: 20, background: 'transparent', color: ink, fontSize: 16 }}>← Back</button>)
  const menuItem = (icon: string, label: string, nextView: View) => (<button key={label} type="button" onClick={() => setView(nextView)} style={itemStyle}><span style={iconStyle}>{icon}</span><span style={{ flex: 1, fontSize: 16, fontWeight: 600 }}>{label}</span><span style={{ color: '#9ca3af', fontSize: 22 }}>›</span></button>)
  const avatar = (size: number) => avatarUrl ? <img src={avatarUrl} alt={`${name} profile`} style={{ width: size, height: size, borderRadius: '50%', objectFit: 'cover', background: soft, border: `2px solid ${BLUE}` }} /> : <div aria-label={`${name} initials`} style={{ width: size, height: size, borderRadius: '50%', display: 'grid', placeItems: 'center', background: BLUE_LIGHT, color: BLUE_DARK, fontWeight: 900, fontSize: size * 0.35 }}>{initials}</div>

  const renderView = () => {
    switch (view) {
      case 'profile':
        return (<>
          {backButton}<h2 style={{ margin: '0 0 20px', fontSize: 22 }}>My Profile</h2>
          <div style={{ textAlign: 'center', marginBottom: 24 }}>
            {avatar(84)}
            <div style={{ marginTop: 8 }}><label style={{ display: 'inline-block', color: success, fontSize: 13, cursor: photoUploading ? 'wait' : 'pointer', fontWeight: 700 }}>{photoUploading ? 'Uploading...' : 'Change photo'}<input type="file" accept="image/*" disabled={photoUploading} onChange={e => { void handleProfilePhotoUpload(e.target.files?.[0]); e.target.value = '' }} style={{ display: 'none' }} /></label></div>
            {photoError && <p role="alert" style={{ color: danger, fontSize: 12, marginTop: 8 }}>{photoError}</p>}
            {msg && <p style={{ color: success, fontSize: 12, marginTop: 8 }}>{msg}</p>}
          </div>
          {profileVerificationStatus === 'rejected' && (<section role="alert" style={{ marginBottom: 18, padding: 14, borderRadius: 12, background: isDark ? '#450a0a' : '#fef2f2', border: `1px solid ${isDark ? '#b91c1c' : '#fecaca'}`, color: isDark ? '#fecaca' : '#991b1b' }}><strong>Verification Rejected: {verificationRejectionReason || 'Please re-upload.'}</strong><button type="button" onClick={() => { close(); onReuploadVerification?.() }} style={{ display: 'block', width: '100%', marginTop: 12, padding: 11, border: 0, borderRadius: 8, background: '#b91c1c', color: 'white', fontWeight: 700 }}>Re-upload Now</button></section>)}
          {!editing ? (<><div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}><div><div style={{ fontSize: 18, fontWeight: 700 }}>{fullName || 'BuddyRide passenger'}</div><div style={{ color: muted, marginTop: 4, fontSize: 13 }}>{phone || 'Add phone number'}</div><div style={{ fontSize: 13, marginTop: 5 }}>{rating} ★ • {profile?.trips_completed ?? 0} trips</div>{isVerified && <div style={{ fontSize: 12, color: muted, marginTop: 4 }}>🔒 Name locked after verification</div>}</div><button onClick={() => setEditing(true)} style={{ padding: '6px 14px', borderRadius: 8, border: `1px solid ${border}`, background: soft, color: ink }}>Edit</button></div><div style={{ marginTop: 12, color: muted, fontSize: 12 }}>{profile?.email || ''}</div></>) : (<><label style={{ display: 'block', marginBottom: 12, fontWeight: 600, color: ink }}>Full name {isVerified && '🔒'}<input value={fullName} onChange={e => setFullName(e.target.value)} placeholder="Your name" disabled={isVerified} style={{ display: 'block', width: '100%', height: 44, minHeight: 44, marginTop: 6, padding: '12px', borderRadius: 10, border: `1px solid ${border}`, background: isVerified ? soft : controlSurface, color: ink, boxSizing: 'border-box', opacity: isVerified ? 0.6 : 1 }} /></label>{isVerified && <p style={{ fontSize: 12, color: muted, marginTop: -8, marginBottom: 12 }}>Name locked — contact Admin on WhatsApp 064 101 8991 to change</p>}<label style={{ display: 'block', marginBottom: 16, fontWeight: 600, color: ink }}>Phone<input value={phone} onChange={e => setPhone(e.target.value)} placeholder="071 123 4567" style={{ display: 'block', width: '100%', height: 44, minHeight: 44, marginTop: 6, padding: '12px', borderRadius: 10, border: `1px solid ${border}`, background: controlSurface, color: ink, boxSizing: 'border-box' }} /></label><div style={{ display: 'flex', gap: 8 }}><button onClick={saveProfile} disabled={saving} style={{ flex: 1, padding: 12, borderRadius: 10, background: BLUE, color: 'white', fontWeight: 700, border: 'none' }}>{saving ? 'Saving...' : 'Save'}</button><button onClick={() => { setEditing(false); setFullName(profile?.full_name || ''); setPhone((profile as any)?.phone || (profile as any)?.phone_number || '') }} style={{ flex: 1, padding: 12, borderRadius: 10, background: soft, border: `1px solid ${border}`, color: ink }}>Cancel</button></div></>)}
          <section aria-label="Safety Verification" style={{ marginTop: 18, padding: 14, borderRadius: 12, background: soft, border: `1px solid ${border}` }}>
            <h3 style={{ margin: '0 0 10px', fontSize: 16, color: ink }}>Safety Verification</h3>
            {isVerified ? (
              <div role="status" style={{ padding: 12, borderRadius: 10, background: isDark ? '#052e16' : '#ecfdf3', color: isDark ? '#86efac' : '#067647', fontWeight: 800 }}>
                ✅ Verified Passenger
              </div>
            ) : (
              <>
                <div role="status" style={{ marginBottom: 10, color: isPendingVerification ? '#b45309' : danger, fontWeight: 800 }}>
                  {isPendingVerification ? '⏳ pending_verification' : '❌ Not Verified'}
                </div>
                <form onSubmit={submitPassengerVerification} style={{ display: 'grid', gap: 10 }}>
                  <label style={{ display: 'grid', gap: 6, color: ink, fontSize: 13, fontWeight: 700 }}>
                    SA ID Number
                    <input
                      value={verificationIdNumber}
                      onChange={event => {
                        setVerificationIdNumber(event.target.value.replace(/\D/g, '').slice(0, 13))
                        setVerificationError('')
                      }}
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={13}
                      placeholder="13 digits"
                      style={{ width: '100%', height: 44, padding: '10px 12px', borderRadius: 8, border: `1px solid ${border}`, background: controlSurface, color: ink, boxSizing: 'border-box' }}
                    />
                  </label>
                  <input ref={selfieInputRef} type="file" accept="image/jpeg" hidden onChange={event => handleVerificationPhoto('selfie', event)} />
                  <button type="button" disabled={verificationUploading} onClick={() => selfieInputRef.current?.click()} style={{ minHeight: 44, padding: 12, borderRadius: 10, border: `1px solid ${BLUE}`, background: surface, color: BLUE, fontWeight: 800 }}>
                    {verificationSelfie ? `✅ Selfie: ${verificationSelfie.name}` : '📸 Upload Selfie'}
                  </button>
                  <input ref={idPhotoInputRef} type="file" accept="image/jpeg" hidden onChange={event => handleVerificationPhoto('id', event)} />
                  <button type="button" disabled={verificationUploading} onClick={() => idPhotoInputRef.current?.click()} style={{ minHeight: 44, padding: 12, borderRadius: 10, border: `1px solid ${BLUE}`, background: surface, color: BLUE, fontWeight: 800 }}>
                    {verificationIdPhoto ? `✅ ID Document: ${verificationIdPhoto.name}` : '🪪 Upload ID Document'}
                  </button>
                  <button type="submit" disabled={verificationUploading} style={{ minHeight: 46, padding: 12, borderRadius: 10, border: 0, background: verificationUploading ? '#98A2B3' : '#16a34a', color: '#fff', fontWeight: 800 }}>
                    {verificationUploading ? 'Submitting…' : 'Submit for Verification'}
                  </button>
                  {verificationError && <p role="alert" style={{ margin: 0, color: danger, fontSize: 13 }}>{verificationError}</p>}
                </form>
              </>
            )}
          </section>
        </>)
      case 'trips': return (<>
        {backButton}<h2 style={{ margin: '0 0 8px', fontSize: 22 }}>My Trips</h2>
        {ridesLoading && <p style={{ color: muted }}>Loading your trips…</p>}
        {ridesError && <p role="alert" style={{ color: danger, padding: 10, background: soft, borderRadius: 10 }}>Could not load trips: {ridesError}</p>}
        {!ridesLoading && !ridesError && rides.length === 0 && <div style={{ padding: 20, background: soft, borderRadius: 14, textAlign: 'center', marginTop: 20 }}><div style={{ fontSize: 28 }}>🕘</div><strong style={{ display: 'block', marginTop: 10, color: ink }}>No trips yet</strong><p style={{ color: muted, fontSize: 14, marginBottom: 0 }}>Your ride history will appear here after you request a trip.</p></div>}
        {rides.map(ride => {
          // FIX: Real payment method - was hardcoded 'Cash' even for Card rides
          const pm = (ride.payment_method || 'cash').toLowerCase()
          const pmLabel = pm === 'card' ? 'Card' : pm === 'cash' ? 'Cash' : pm === 'cash_card' || pm === 'cash+card' ? 'Cash + Card' : pm
          return <article key={ride.id} style={{ padding: 14, background: soft, borderRadius: 12, marginTop: 10, border: `1px solid ${border}` }}><strong style={{ display: 'block', color: ink, lineHeight: 1.4 }}>{ride.pickup_address || 'Pickup'} → {ride.dropoff_address || 'Drop-off'}</strong><div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 8, color: muted, fontSize: 12 }}><span>{ride.created_at ? new Date(ride.created_at).toLocaleString() : 'Date unavailable'}</span><span style={{ textTransform: 'capitalize' }}>{(ride.status || 'unknown').replace(/_/g, ' ')}</span></div><div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 8, color: ink, fontSize: 13 }}><span>{ride.ride_category || 'BuddyRide'} · {pmLabel}</span><strong>R{Number(ride.fare || 0).toFixed(2)}</strong></div></article>
        })}
      </>)
      case 'help': return (<>{backButton}<h2 style={{ margin: '0 0 16px', fontSize: 22 }}>Help & Support</h2><div style={{ padding: 16, background: soft, borderRadius: 14 }}><strong style={{ color: ink }}>BuddyRide Support — Limpopo</strong><p style={{ color: muted, fontSize: 14, lineHeight: 1.5 }}>Need help with a trip or payment? Chat to us.</p><a href="https://wa.me/27641018991?text=Hi BuddyRide, I need help with my ride" target="_blank" rel="noreferrer" style={{ display: 'block', textAlign: 'center', padding: 13, borderRadius: 12, background: BLUE, color: '#fff', fontWeight: 900, textDecoration: 'none', marginTop: 12 }}>💬 WhatsApp 064 101 8991</a><a href="tel:+27641018991" style={{ display: 'block', textAlign: 'center', padding: 13, borderRadius: 12, background: surface, color: ink, border: `1px solid ${border}`, fontWeight: 700, textDecoration: 'none', marginTop: 8 }}>📞 Call Support</a><p style={{ color: muted, fontSize: 11, marginTop: 14, lineHeight: 1.4 }}>BuddyRide • Polokwane • Safety first • Cash rides • Paystack bundles</p></div></>)
      default: return null
    }
  }

  return (<>
    {!isControlled && (<button type="button" onClick={open} aria-label="Open menu" aria-expanded={isOpen} style={{ width: 42, height: 42, padding: 0, borderRadius: '50%', background: surface, border: `1px solid ${border}`, color: ink, fontSize: 20 }}>☰</button>)}
    {isOpen && createPortal(<div style={{ position: 'fixed', inset: 0, zIndex: 99999, display: 'flex', fontFamily: 'Inter, system-ui, sans-serif', color: ink }}>
      <button type="button" aria-label="Close menu" onClick={close} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', padding: 0, borderRadius: 0, background: 'rgba(0,0,0,0.48)' }} />
      <aside aria-label="Passenger menu" style={{ position: 'relative', display: 'flex', flexDirection: 'column', width: 'min(85vw, 360px)', height: '100%', background: surface, color: ink, boxShadow: '12px 0 35px rgba(0,0,0,0.2)', overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '24px 20px 20px', borderBottom: `1px solid ${border}` }}>
          {avatar(54)}
          <div style={{ flex: 1, minWidth: 0 }}><div style={{ fontWeight: 700, fontSize: 16, overflowWrap: 'anywhere' }}>{name}</div><div style={{ color: muted, fontSize: 12, marginTop: 3 }}>{phone || 'Add phone'}</div><div style={{ fontSize: 12, marginTop: 4 }}>{rating} ★</div></div>
          <button type="button" onClick={() => setView('profile')} style={{ background: BLUE_LIGHT, color: BLUE_DARK, padding: '8px 10px', fontSize: 12, borderRadius: 8, border: 'none', fontWeight: 700 }}>Edit</button>
        </div>
        <nav style={{ flex: 1, overflowY: 'auto', padding: '8px 20px 20px' }}>
          {menuItem('👤', 'My Profile', 'profile')}{menuItem('🕘', 'My Trips', 'trips')}{menuItem('❓', 'Help & Support', 'help')}
          <button type="button" onClick={onSignOut} style={{ ...itemStyle, color: danger, borderBottom: 0 }}><span style={iconStyle}>↩️</span><span style={{ flex: 1, fontSize: 15, fontWeight: 600 }}>Log Out</span></button>
        </nav>
        {view !== 'main' && (<section aria-label={`${view} screen`} style={{ position: 'absolute', inset: 0, zIndex: 2, padding: 20, background: surface, color: ink, overflowY: 'auto' }}>{renderView()}</section>)}
      </aside>
    </div>, document.body)}
  </>)
}
export default PassengerNavigationMenu