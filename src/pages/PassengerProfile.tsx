import { useState, useEffect, useRef, type ChangeEvent } from 'react'
import { supabase } from '../lib/supabase'
import compressImageFile from '../lib/compressImageFile'
import { isValidSAId } from '../components/PassengerSafetyModal'

const BLUE = '#0066FF'
const BLUE_DARK = '#0052CC'
const BLUE_LIGHT = '#E6F0FF'

export default function PassengerProfile({ onBack }: { onBack: () => void }) {
  const [profile, setProfile] = useState({ name: '', lastName: '', email: '', city: 'Polokwane', phone: '', avatar: '' })
  const [originalFullName, setOriginalFullName] = useState('')
  const [originalPhone, setOriginalPhone] = useState('')
  const [originalCity, setOriginalCity] = useState('Polokwane')
  const [verificationStatus, setVerificationStatus] = useState('not_started')
  const [rejectionReason, setRejectionReason] = useState('')
  const [isVerified, setIsVerified] = useState(false)
  const [hasSelfie, setHasSelfie] = useState(false)
  const [hasIdDoc, setHasIdDoc] = useState(false)
  const [hasIdNumber, setHasIdNumber] = useState(false)
  const [verificationIdNumber, setVerificationIdNumber] = useState('')
  const [verificationSelfie, setVerificationSelfie] = useState<File | null>(null)
  const [verificationIdPhoto, setVerificationIdPhoto] = useState<File | null>(null)
  const [verificationFormOpen, setVerificationFormOpen] = useState(false)
  const [verificationUploading, setVerificationUploading] = useState(false)
  const [verificationMessage, setVerificationMessage] = useState('')
  const selfieInputRef = useRef<HTMLInputElement>(null)
  const idPhotoInputRef = useRef<HTMLInputElement>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [msg, setMsg] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [avatarBroken, setAvatarBroken] = useState(false)

  function normalizeSAPhone(phone: string) {
    const cleaned = phone.replace(/[\s-()]/g, '')
    if (!cleaned) return ''
    if (/^\+27\d{9}$/.test(cleaned)) return cleaned
    if (/^27\d{9}$/.test(cleaned)) return '+' + cleaned
    if (/^0\d{9}$/.test(cleaned)) return '+27' + cleaned.slice(1)
    return cleaned
  }
  function isValidSAPhone(phone: string) {
    const cleaned = phone.replace(/[\s-()]/g, '')
    return cleaned === '' || /^0\d{9}$/.test(cleaned) || /^\+27\d{9}$/.test(cleaned) || /^27\d{9}$/.test(cleaned)
  }

  useEffect(() => {
    async function load() {
      setLoading(true)
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) { setLoading(false); return }
      // FIX: Explicit columns, not select('*') - was breaking if column added
      const { data, error } = await supabase.from('profiles').select('full_name,avatar_url,phone,phone_number,city,verification_status,is_verified,verification_rejection_reason,selfie_url,id_document_url,id_number').eq('id', user.id).single()
      if (error) setProfile(p => ({ ...p, email: user.email || '' }))
      else if (data) {
        const full = (data.full_name || '').trim().split(' ')
        const first = full[0] || ''
        const last = full.slice(1).join(' ') || ''
        const fullName = (data.full_name || '').trim()
        const phoneVal = normalizeSAPhone((data as any).phone_number || (data as any).phone || '')
        const cityVal = (data as any).city || 'Polokwane'
        setOriginalFullName(fullName); setOriginalPhone(phoneVal); setOriginalCity(cityVal)
        setProfile({ name: first, lastName: last, email: user.email || '', city: cityVal, phone: phoneVal, avatar: data.avatar_url || '' })
        const selfieOk = !!((data as any).selfie_url); const idDocOk = !!((data as any).id_document_url); const idNumOk = !!((data as any).id_number)
        setHasSelfie(selfieOk); setHasIdDoc(idDocOk); setHasIdNumber(idNumOk)
        const dbVerified = (data as any).is_verified === true || ['verified', 'approved'].includes((data as any).verification_status)
        setIsVerified(dbVerified)
        setVerificationStatus((data as any).verification_status || 'not_started')
        setVerificationIdNumber((data as any).id_number || '')
        setRejectionReason((data as any).verification_rejection_reason || '')
      }
      setLoading(false)
    }
    void load()
  }, [])

  async function uploadAvatar(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    const ext = file.name.split('.').pop()?.toLowerCase() || ''
    if (['heic', 'heif'].includes(ext)) { setMsg('Failed: iPhone HEIC not supported - screenshot the photo or pick JPG.'); e.target.value = ''; return }
    const guessedType = file.type || (ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg')
    if (!guessedType.startsWith('image/')) { setMsg('Failed: Please choose an image file.'); e.target.value = ''; return }
    if (file.size > 8 * 1024 * 1024) { setMsg('Failed: Max 8MB'); e.target.value = ''; return }
    setMsg('Uploading...')
    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) throw new Error('Not logged in')
      const compressed = await new Promise<Blob>((resolve, reject) => {
        const img = new Image(); const url = URL.createObjectURL(file)
        img.onload = () => { URL.revokeObjectURL(url); const c = document.createElement('canvas'); const max = 800; let w = img.width, h = img.height; if (w > h) { if (w > max) { h *= max / w; w = max } } else { if (h > max) { w *= max / h; h = max } } c.width = w; c.height = h; c.getContext('2d')!.drawImage(img, 0, 0, w, h); c.toBlob(b => b ? resolve(b) : reject(new Error('compress')), 'image/jpeg', 0.8) }
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read this image - try a JPEG/PNG screenshot')) }
        img.src = url
      })
      const path = user.id + '/passenger-' + Date.now() + '.jpg'
      const { error: upErr } = await supabase.storage.from('profile-photos').upload(path, compressed, { contentType: 'image/jpeg', upsert: false })
      if (upErr) throw upErr
      const { data } = supabase.storage.from('profile-photos').getPublicUrl(path)
      const publicUrl = data.publicUrl
      const { error: dbErr } = await supabase.from('profiles').update({ avatar_url: publicUrl } as any).eq('id', user.id)
      if (dbErr) throw dbErr
      // FIX: Delete old avatar to avoid storage bloat - was keeping every old photo
      const old = profile.avatar
      if (old && old.includes('profile-photos/')) { const oldPath = old.split('profile-photos/')[1]?.split('?')[0]; if (oldPath) void supabase.storage.from('profile-photos').remove([decodeURIComponent(oldPath)]) }
      setAvatarBroken(false); setProfile(p => ({ ...p, avatar: publicUrl })); setMsg('Photo updated ✅ - This is profile photo only, not verification selfie'); setTimeout(() => setMsg(''), 3000)
    } catch (err: any) { setMsg('Failed: ' + err.message) }
    e.target.value = ''
  }

  function handleVerificationPhoto(kind: 'selfie' | 'id', event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (kind === 'selfie') setVerificationSelfie(null)
    else setVerificationIdPhoto(null)
    const extension = file.name.split('.').pop()?.toLowerCase() || ''
    if (['heic', 'heif', 'avif'].includes(extension) || ['image/heic', 'image/heif', 'image/avif'].includes(file.type)) {
      setVerificationMessage('Please choose a JPG, PNG, or WebP photo.')
      return
    }
    if (!file.type.startsWith('image/')) {
      setVerificationMessage('Please choose an image file.')
      return
    }
    if (file.size > 20 * 1024 * 1024) {
      setVerificationMessage('Photo must be under 20 MB.')
      return
    }
    if (kind === 'selfie') setVerificationSelfie(file)
    else setVerificationIdPhoto(file)
    setVerificationMessage('')
  }

  async function submitVerification(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setVerificationMessage('')
    const idNumber = verificationIdNumber.trim()
    if (!/^\d{13}$/.test(idNumber) || !isValidSAId(idNumber)) {
      setVerificationMessage('Enter a valid 13-digit South African ID number.')
      return
    }
    if (!verificationSelfie || !verificationIdPhoto) {
      setVerificationMessage('Take or choose both a selfie and an ID card photo.')
      return
    }

    setVerificationUploading(true)
    const uploadedObjects: { bucket: 'safety-selfies' | 'passenger-ids'; path: string }[] = []
    let updatedSelfieProfile = false
    let previousSelfieUrl: string | null = null
    let ownerId = ''
    try {
      const { data: { user }, error: userError } = await supabase.auth.getUser()
      if (userError) throw userError
      if (!user) throw new Error('Not logged in - please log in again.')
      ownerId = user.id

      const { data: currentProfile, error: profileError } = await supabase
        .from('profiles')
        .select('role,selfie_url')
        .eq('id', ownerId)
        .single()
      if (profileError) throw profileError
      if (currentProfile.role !== 'passenger') throw new Error('Passenger account required.')
      previousSelfieUrl = currentProfile.selfie_url

      async function uploadPhoto(bucket: 'safety-selfies' | 'passenger-ids', prefix: string, file: File) {
        const compressed = await compressImageFile(file)
        const contentType = compressed.type || file.type
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(contentType)) {
          throw new Error('Photo must be JPG, PNG, or WebP.')
        }
        if (compressed.size > 10 * 1024 * 1024) throw new Error('Processed photo must be under 10 MB.')
        const extension = contentType === 'image/png' ? 'png' : contentType === 'image/webp' ? 'webp' : 'jpg'
        const suffix = typeof crypto !== 'undefined' && 'randomUUID' in crypto
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`
        const path = `${ownerId}/${prefix}-${suffix}.${extension}`
        const { error: uploadError } = await supabase.storage.from(bucket).upload(path, compressed, {
          contentType,
          upsert: false,
        })
        if (uploadError) throw uploadError
        uploadedObjects.push({ bucket, path })
        return `${bucket}:${path}`
      }

      const selfieRef = await uploadPhoto('safety-selfies', 'passenger-selfie', verificationSelfie)
      const idPhotoRef = await uploadPhoto('passenger-ids', 'passenger-id', verificationIdPhoto)
      const { error: selfieUpdateError } = await supabase
        .from('profiles')
        .update({ selfie_url: selfieRef })
        .eq('id', ownerId)
      if (selfieUpdateError) throw selfieUpdateError
      updatedSelfieProfile = true

      const { error: verificationError } = await supabase.rpc('verify_passenger_safety', {
        p_method: 'id_both',
        p_id_number: idNumber,
        p_id_document_url: idPhotoRef,
      })
      if (verificationError) throw verificationError

      setHasSelfie(true)
      setHasIdDoc(true)
      setHasIdNumber(true)
      setIsVerified(false)
      setVerificationStatus('pending_verification')
      setRejectionReason('')
      setVerificationFormOpen(false)
      setVerificationSelfie(null)
      setVerificationIdPhoto(null)
      setVerificationMessage('Submitted! Waiting admin approval.')
      window.alert('Submitted! Waiting admin approval')
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error)
      if (updatedSelfieProfile && ownerId) {
        const { error: rollbackError } = await supabase
          .from('profiles')
          .update({ selfie_url: previousSelfieUrl })
          .eq('id', ownerId)
        if (rollbackError) console.error('Could not restore the previous selfie reference:', rollbackError.message)
      }
      for (const object of uploadedObjects) {
        const { error: cleanupError } = await supabase.storage.from(object.bucket).remove([object.path])
        if (cleanupError) console.error('Could not clean up an incomplete verification upload:', cleanupError.message)
      }
      setVerificationMessage(`Submission failed: ${errorMessage}`)
    } finally {
      setVerificationUploading(false)
    }
  }

  async function saveProfile() {
    setSaving(true); setMsg('Saving...')
    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) throw new Error('Not logged in')
      const { data: current } = await supabase.from('profiles').select('full_name, verification_status, is_verified, selfie_url, id_document_url, id_number').eq('id', user.id).single()
      const currentlyVerified = current?.is_verified || ['verified', 'approved'].includes(current?.verification_status || '')
      const fullName = (profile.name.trim() + ' ' + profile.lastName.trim()).trim()
      if (!fullName) throw new Error('Enter your name')
      if (currentlyVerified && fullName !== (current?.full_name || '').trim()) throw new Error('Name locked after Admin verification ✅ Contact Admin on WhatsApp 064 101 8991 to change name. This will require re-verification.')
      const cleanPhoneRaw = profile.phone.replace(/[\s-()]/g, '')
      if (cleanPhoneRaw && !isValidSAPhone(cleanPhoneRaw)) throw new Error('Enter a valid SA number: 0XX XXX XXXX or +27 XX XXX XXXX')
      const cleanPhone = normalizeSAPhone(profile.phone)
      const cityVal = profile.city.trim() || 'Polokwane'
      let { error } = await supabase.from('profiles').update({ full_name: fullName, city: cityVal, phone_number: cleanPhone || null, phone: cleanPhone || null } as any).eq('id', user.id)
      if (error && /city/i.test(error.message)) { const retry = await supabase.from('profiles').update({ full_name: fullName, phone_number: cleanPhone || null, phone: cleanPhone || null } as any).eq('id', user.id); error = retry.error }
      if (error) throw error
      setOriginalFullName(fullName); setOriginalPhone(cleanPhone); setOriginalCity(cityVal); setProfile(p => ({ ...p, phone: cleanPhone })); setMsg('Saved ✅'); setEditing(null); setTimeout(() => setMsg(''), 2000)
    } catch (err: any) { setMsg('Failed: ' + err.message) } finally { setSaving(false) }
  }

  if (loading) return <div style={{ minHeight: '100dvh', background: '#F8F9FA', display: 'grid', placeItems: 'center', color: '#667085', fontFamily: 'Inter, system-ui' }}>Loading profile...</div>

  const fields = [
    { key: 'name', l: 'Name', v: profile.name || 'Tap to add' },
    { key: 'lastName', l: 'Last name', v: profile.lastName || 'Tap to add' },
    { key: 'email', l: 'Email', v: profile.email, isReadOnly: true },
    { key: 'city', l: 'City', v: profile.city, arrow: true },
    { key: 'phone', l: 'Phone number', v: profile.phone || 'Add phone number', arrow: true },
  ] as { key: keyof typeof profile; l: string; v: string; isReadOnly?: boolean; arrow?: boolean }[]
  const hasAvatar = !avatarBroken && !!profile.avatar
  const initial = (profile.name?.[0] || profile.email?.[0] || 'B').toUpperCase()
  const badgeStyle = (status: string) => {
    if (isVerified) return { bg: BLUE, text: '✅ Verified Rider - Admin Approved' }
    if (status === 'pending_verification') return { bg: '#F59E0B', text: '⏳ Waiting for Admin Approval - WhatsApp 064 101 8991' }
    if (status === 'rejected') return { bg: '#dc2626', text: '❌ Rejected: ' + (rejectionReason || 'Contact Admin') }
    return { bg: BLUE_LIGHT, text: '⚠️ Not Verified - Complete Safety Check in Home', color: BLUE_DARK }
  }
  const badge = badgeStyle(verificationStatus) as any
  const hasSubmittedVerification = hasSelfie || hasIdDoc || hasIdNumber
  const isPendingApproval = !isVerified
    && ['pending', 'pending_verification'].includes(verificationStatus)
    && hasSubmittedVerification
  const currentFullName = (profile.name.trim() + ' ' + profile.lastName.trim()).trim()
  // FIX: Compare normalized phones - was raw vs normalized, hasChanges always true
  const hasChanges = currentFullName !== originalFullName || normalizeSAPhone(profile.phone) !== normalizeSAPhone(originalPhone) || (profile.city.trim() || 'Polokwane') !== originalCity

  return (
    <div style={{ minHeight: '100dvh', background: '#F8F9FA', color: '#182230', maxWidth: 430, margin: '0 auto', fontFamily: 'Inter, system-ui' }}>
      <div style={{ display: 'flex', alignItems: 'center', padding: '18px 16px', background: '#fff', borderBottom: '1px solid #EDF0F3' }}>
        <button onClick={onBack} style={{ background: '#F2F4F7', border: 'none', color: '#344054', fontSize: 22, cursor: 'pointer', width: 36, height: 36, borderRadius: '50%' }}>←</button>
        <h1 style={{ flex: 1, textAlign: 'center', fontSize: 17, fontWeight: 800, margin: 0, marginRight: 22 }}>Profile settings</h1>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginTop: 8, marginBottom: 12, background: '#fff', padding: '20px 16px' }}>
        <div style={{ position: 'relative', width: 110, height: 110 }}>
          {hasAvatar ? <img src={profile.avatar} alt="Profile" onError={() => setAvatarBroken(true)} style={{ width: 110, height: 110, borderRadius: '50%', objectFit: 'cover', background: BLUE_LIGHT, border: `2px solid ${BLUE}` }} /> : <div style={{ width: 110, height: 110, borderRadius: '50%', background: BLUE, color: 'white', display: 'grid', placeItems: 'center', fontSize: 48, fontWeight: 900, border: `2px solid ${BLUE}` }}>{initial}</div>}
          <label style={{ position: 'absolute', right: -2, bottom: 2, width: 34, height: 34, background: BLUE, borderRadius: '50%', display: 'grid', placeItems: 'center', fontSize: 16, cursor: 'pointer', border: '2px solid #fff', color: 'white' }}>✎<input type="file" hidden accept="image/*" onChange={uploadAvatar} /></label>
        </div>
        <div style={{ marginTop: 6, fontSize: 11, color: '#98A2B3', textAlign: 'center' }}>Profile photo only - Not verification selfie</div>
        <div style={{ marginTop: 12, padding: '8px 14px', borderRadius: 99, background: badge.bg, color: badge.color || 'white', fontSize: 12, fontWeight: 800, textAlign: 'center', maxWidth: 300 }}>{badge.text}</div>
        {isVerified && <div style={{ marginTop: 6, fontSize: 11, color: '#98A2B3' }}>Name locked after verification — Only Admin can change</div>}
      </div>
      <div style={{ margin: '0 14px', background: '#fff', borderRadius: 12, padding: '14px', border: '1px solid #EDF0F3' }}>
        <div style={{ fontWeight: 800, fontSize: 14, marginBottom: 8 }}>🔒 Verification Documents</div>
        <div style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid #EDF0F3', fontSize: 14 }}><span>🤳 Selfie (live camera)</span><span style={{ fontWeight: 800, color: hasSelfie ? '#16a34a' : '#dc2626' }}>{hasSelfie ? '✅ Uploaded' : '❌ Missing'}</span></div>
        <div style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid #EDF0F3', fontSize: 14 }}><span>🪪 SA ID / Passport Document</span><span style={{ fontWeight: 800, color: hasIdDoc ? '#16a34a' : '#dc2626' }}>{hasIdDoc ? '✅ Uploaded' : '❌ Missing'}</span></div>
        <div style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 0', fontSize: 14 }}><span>🔢 SA ID / Passport Number</span><span style={{ fontWeight: 800, color: hasIdNumber ? '#16a34a' : '#dc2626' }}>{hasIdNumber ? '✅ Uploaded' : '❌ Missing'}</span></div>
        {!isVerified && !isPendingApproval && <button onClick={() => { setVerificationFormOpen(true); setVerificationMessage('') }} style={{ width: '100%', marginTop: 10, padding: 13, borderRadius: 12, border: 'none', background: BLUE, color: 'white', fontWeight: 800, fontSize: 14, cursor: 'pointer' }}>Get Verified - Upload Selfie + ID</button>}
        {isPendingApproval && <div style={{ marginTop: 10, textAlign: 'center', color: '#b45309', fontWeight: 800 }}>⏳ Pending Approval</div>}
        {verificationStatus === 'rejected' && <div style={{ marginTop: 8, fontSize: 12, color: '#dc2626', fontWeight: 600 }}>Reason: {rejectionReason || 'Contact Admin on WhatsApp 064 101 8991'}</div>}
      </div>
      <div style={{ padding: '0 14px', display: 'grid', gap: 10, marginTop: 12 }}>
        {fields.map(i => {
          const isEditing = editing === i.key; const isPlaceholder = i.v.includes('Tap to add') || i.v.includes('Add phone'); const isNameField = i.key === 'name' || i.key === 'lastName'; const nameLocked = isVerified && isNameField
          return (
            <div key={i.l} onClick={() => { if (!i.isReadOnly && !nameLocked) setEditing(i.key as string) }} style={{ background: '#fff', borderRadius: 12, padding: '11px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: i.isReadOnly || nameLocked ? 'default' : 'pointer', opacity: nameLocked ? 0.6 : 1, border: '1px solid #EDF0F3' }}>
              <div style={{ flex: 1 }}><div style={{ fontSize: 12.5, color: '#667085' }}>{i.l} {nameLocked && '🔒'}</div>
                {isEditing ? <input autoFocus value={profile[i.key] as string} onChange={e => setProfile(p => ({ ...p, [i.key]: e.target.value }))} onBlur={() => setEditing(null)} onKeyDown={e => { if (e.key === 'Enter') setEditing(null) }} onClick={e => e.stopPropagation()} placeholder={i.l} inputMode={i.key === 'phone' ? 'tel' : 'text'} style={{ width: '100%', background: '#fff', border: `2px solid ${BLUE}`, borderRadius: 8, color: '#182230', fontSize: 15.5, fontWeight: 600, padding: '6px 8px', marginTop: 2, outline: 'none' }} /> : <div style={{ fontSize: 15.5, fontWeight: 600, marginTop: 1, color: isPlaceholder ? '#98A2B3' : '#182230' }}>{i.v}</div>}
              </div>
              {i.arrow && <span style={{ color: '#98A2B3', fontSize: 18 }}>›</span>}
            </div>
          )
        })}
        <section style={{ background: '#fff', borderRadius: 12, padding: 14, border: '1px solid #EDF0F3' }}>
          <div style={{ fontWeight: 800, fontSize: 14, marginBottom: 8 }}>Safety Verification</div>
          <div role="status" style={{ fontWeight: 800, color: isVerified ? '#15803d' : isPendingApproval ? '#b45309' : '#dc2626' }}>
            {isVerified ? '✅ Verified Passenger' : isPendingApproval ? '⏳ Pending Approval' : '❌ Not Verified'}
          </div>
          {!isVerified && !isPendingApproval && (
            <button type="button" onClick={() => { setVerificationFormOpen(true); setVerificationMessage('') }} style={{ width: '100%', marginTop: 10, padding: 13, borderRadius: 12, border: 'none', background: BLUE, color: 'white', fontWeight: 800, fontSize: 14, cursor: 'pointer' }}>
              Get Verified - Upload Selfie + ID
            </button>
          )}
          {verificationFormOpen && !isVerified && !isPendingApproval && (
            <form onSubmit={submitVerification} style={{ display: 'grid', gap: 10, marginTop: 12 }}>
              <label style={{ display: 'grid', gap: 6, fontSize: 13, fontWeight: 700 }}>
                SA ID Number
                <input
                  value={verificationIdNumber}
                  onChange={event => {
                    setVerificationIdNumber(event.target.value.replace(/\D/g, '').slice(0, 13))
                    setVerificationMessage('')
                  }}
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={13}
                  placeholder="13 digits"
                  style={{ width: '100%', height: 44, padding: '10px 12px', borderRadius: 8, border: '1px solid #D0D5DD', boxSizing: 'border-box' }}
                />
              </label>
              <input ref={selfieInputRef} type="file" accept="image/*" hidden onChange={event => handleVerificationPhoto('selfie', event)} />
              <button type="button" disabled={verificationUploading} onClick={() => selfieInputRef.current?.click()} style={{ minHeight: 44, padding: 12, borderRadius: 10, border: `1px solid ${BLUE}`, background: '#fff', color: BLUE, fontWeight: 800 }}>
                {verificationSelfie ? `✅ Selfie selected: ${verificationSelfie.name}` : '📸 Take Selfie'}
              </button>
              <input ref={idPhotoInputRef} type="file" accept="image/*" hidden onChange={event => handleVerificationPhoto('id', event)} />
              <button type="button" disabled={verificationUploading} onClick={() => idPhotoInputRef.current?.click()} style={{ minHeight: 44, padding: 12, borderRadius: 10, border: `1px solid ${BLUE}`, background: '#fff', color: BLUE, fontWeight: 800 }}>
                {verificationIdPhoto ? `✅ ID photo selected: ${verificationIdPhoto.name}` : '🪪 Take ID Card Photo'}
              </button>
              <button type="submit" disabled={verificationUploading} style={{ minHeight: 46, padding: 12, borderRadius: 10, border: 'none', background: verificationUploading ? '#98A2B3' : '#16a34a', color: '#fff', fontWeight: 800 }}>
                {verificationUploading ? 'Submitting…' : 'Submit for Verification'}
              </button>
              {verificationMessage && <p role="status" style={{ margin: 0, color: verificationMessage.startsWith('Submission failed') ? '#B42318' : '#067647', fontSize: 13 }}>{verificationMessage}</p>}
            </form>
          )}
        </section>
        <div style={{ display: 'flex', gap: 8, marginTop: 18, alignItems: 'center', color: '#667085', fontSize: 13 }}><div style={{ width: 18, height: 18, borderRadius: '50%', border: '1.2px solid #667085', display: 'grid', placeItems: 'center', fontSize: 11 }}>i</div>Your full name and profile — 🔒 Locked after Admin verification</div>
      </div>
      <div style={{ padding: 14, marginTop: 18 }}><button onClick={saveProfile} disabled={saving || !hasChanges} style={{ width: '100%', height: 54, background: (saving || !hasChanges) ? '#B2CCFF' : BLUE, color: 'white', border: 'none', borderRadius: 14, fontWeight: 800, fontSize: 17, cursor: (saving || !hasChanges) ? 'not-allowed' : 'pointer', opacity: (saving || !hasChanges) ? 0.7 : 1 }}>{saving ? 'Saving...' : hasChanges ? 'Save' : 'Saved ✅'}</button></div>
      {msg && <div style={{ textAlign: 'center', marginTop: 10, color: msg.includes('Failed') ? '#B42318' : BLUE, fontSize: 13, fontWeight: 600 }}>{msg}</div>}
    </div>
  )
}