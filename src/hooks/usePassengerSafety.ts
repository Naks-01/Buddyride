// src/hooks/usePassengerSafety.ts
// Passenger selfie + ID verification, camera, gallery upload
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { supabase, type Profile } from '../lib/supabase'
import { errMsg, isValidSAID, safeUUID } from '../lib/passengerHelpers'
import compressImageFile from '../lib/compressImageFile'

export const PASSENGER_SAFETY_CAPTURES = [
  { type: 'passenger_selfie', label: 'Selfie', facingMode: 'user' as const, action: 'Take selfie' },
  { type: 'passenger_id', label: 'Photo ID', facingMode: 'environment' as const, action: 'Take photo of ID' },
] as const

export type PassengerSafetyCapture = typeof PASSENGER_SAFETY_CAPTURES[number]

export function usePassengerSafety(profile: Profile) {
  const [safetyProfile, setSafetyProfile] = useState({
    avatar_url: profile.avatar_url,
    selfie_url: profile.selfie_url ?? null,
    id_document_url: profile.id_document_url ?? null,
    id_number: profile.id_number ?? null,
    id_verified: profile.id_verified ?? false,
    is_verified: profile.is_verified ?? false,
  })
  const [verificationStatus, setVerificationStatus] = useState(profile.verification_status || 'not_started')
  const [verificationRejectionReason, setVerificationRejectionReason] = useState(profile.verification_rejection_reason || '')
  const [verificationLoaded, setVerificationLoaded] = useState(false)
  const [verificationError, setVerificationError] = useState('')
  const [uploadToast, setUploadToast] = useState('')
  const [showSafetyModal, setShowSafetyModal] = useState(false)
  const [safetyIdNumber, setSafetyIdNumber] = useState('')
  const [verificationUploadType, setVerificationUploadType] = useState<string | null>(null)
  const [cameraDocument, setCameraDocument] = useState<PassengerSafetyCapture | null>(null)
  const [cameraError, setCameraError] = useState('')
  const [cameraReady, setCameraReady] = useState(false)
  const [loading, setLoading] = useState(false)

  const cameraVideoRef = useRef<HTMLVideoElement | null>(null)
  const cameraStreamRef = useRef<MediaStream | null>(null)
  const galleryInputRef = useRef<HTMLInputElement | null>(null)
  const galleryDocRef = useRef<PassengerSafetyCapture | null>(null)
  const uploadToastTimer = useRef<number | null>(null)

  const hasIdNumber = !!(safetyProfile.id_number || safetyIdNumber.trim())
  const hasIdDoc = !!safetyProfile.id_document_url
  const hasSelfie = !!safetyProfile.selfie_url
  const hasRequiredDocs = hasSelfie && hasIdNumber && hasIdDoc
  const isVerified = verificationLoaded && hasRequiredDocs && (safetyProfile.is_verified === true || ['verified', 'approved'].includes(verificationStatus))

  useEffect(() => () => {
    if (uploadToastTimer.current) window.clearTimeout(uploadToastTimer.current)
    cameraStreamRef.current?.getTracks().forEach(t => t.stop())
  }, [])

  useEffect(() => {
    let active = true
    async function load() {
      setVerificationLoaded(false); setVerificationError('')
      try {
        const { data: { user } } = await supabase.auth.getUser()
        const effectiveId = user?.id || profile.id
        const { data, error } = await supabase.from('profiles').select('avatar_url,selfie_url,id_document_url,id_number,id_verified,is_verified,id_verification_method,verification_status,verification_rejection_reason').eq('id', effectiveId).single()
        if (error) throw error
        if (!active) return
        setSafetyProfile({ avatar_url: data.avatar_url, selfie_url: data.selfie_url, id_document_url: data.id_document_url, id_number: data.id_number, id_verified: data.id_verified, is_verified: data.is_verified })
        setVerificationStatus(data.verification_status || 'not_started')
        setVerificationRejectionReason(data.verification_rejection_reason || '')
        setSafetyIdNumber(data.id_number || '')
      } catch (e) {
        if (!active) return
        setVerificationError('Could not load safety verification: ' + errMsg(e))
      } finally { if (active) setVerificationLoaded(true) }
    }
    void load()
    return () => { active = false }
  }, [profile.id])

  useEffect(() => {
    if (!cameraDocument) return
    let active = true
    setCameraReady(false); setCameraError('')
    if (!navigator.mediaDevices?.getUserMedia) { setCameraError('Camera access is not available in this browser.'); return }
    void navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: cameraDocument.facingMode } }).then(stream => {
      if (!active) { stream.getTracks().forEach(t => t.stop()); return }
      cameraStreamRef.current = stream; setCameraReady(true)
      if (cameraVideoRef.current) {
        cameraVideoRef.current.srcObject = stream
        void cameraVideoRef.current.play().catch(e => { setCameraError('Could not start the camera preview: ' + errMsg(e)) })
      }
    }).catch(e => { if (active) setCameraError('Could not access the camera: ' + errMsg(e)) })
    return () => { active = false; cameraStreamRef.current?.getTracks().forEach(t => t.stop()); cameraStreamRef.current = null }
  }, [cameraDocument])

  // FIXED: Video may mount AFTER stream arrives - was only attached once, preview stayed black
  useEffect(() => {
    if (cameraReady && cameraStreamRef.current && cameraVideoRef.current && !cameraVideoRef.current.srcObject) {
      cameraVideoRef.current.srcObject = cameraStreamRef.current
      void cameraVideoRef.current.play().catch(() => {})
    }
  }, [cameraReady, cameraDocument])

  const uploadPassengerVerification = useCallback(async (document: PassengerSafetyCapture, photo: Blob) => {
    setVerificationUploadType(document.type); setVerificationError('')
    let uploadedPath: string | null = null
    let uploadedBucket = ''
    try {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) throw new Error('Not logged in')
      const ownerId = user.id
      const bucket = document.type === 'passenger_selfie' ? 'safety-selfies' : 'passenger-ids'
      uploadedBucket = bucket
      let blobToUpload: Blob = photo
      try { blobToUpload = await compressImageFile(photo instanceof File ? photo : new File([photo], 'capture.jpg', { type: photo.type || 'image/jpeg' })) } catch { blobToUpload = photo }
      const path = `${ownerId}/${document.type}-${safeUUID()}.jpg`
      uploadedPath = path
      const { error: uploadError } = await supabase.storage.from(bucket).upload(path, blobToUpload, { contentType: 'image/jpeg', upsert: true })
      if (uploadError) throw new Error(uploadError.message)
      const storageRef = `${bucket}:${path}`
      // FIXED: Was publicUrl for selfie, storageRef for ID - one of them always broke. Both now storageRef, resolve via signed URL in UI.
      const savedValue = storageRef
      const idSavedValue = storageRef
      const profileField = document.type === 'passenger_selfie' ? { selfie_url: savedValue } : { id_document_url: idSavedValue }
      const { error: saveError } = await supabase.from('profiles').update(profileField).eq('id', ownerId)
      if (saveError) { await supabase.storage.from(bucket).remove([path]).catch(() => {}); throw new Error(saveError.message) }
      setSafetyProfile(cur => document.type === 'passenger_selfie' ? { ...cur, selfie_url: savedValue } : { ...cur, id_document_url: idSavedValue })
    } catch (e) {
      if (uploadedPath && uploadedBucket) await supabase.storage.from(uploadedBucket).remove([uploadedPath]).catch(() => {})
      const message = e instanceof Error ? e.message : errMsg(e)
      setVerificationError(message); setUploadToast(message)
      if (uploadToastTimer.current) window.clearTimeout(uploadToastTimer.current)
      uploadToastTimer.current = window.setTimeout(() => setUploadToast(''), 4000) as any
    } finally { setVerificationUploadType(null) }
  }, [])

  const closeVerificationCamera = useCallback(() => {
    cameraStreamRef.current?.getTracks().forEach(t => t.stop())
    cameraStreamRef.current = null
    setCameraDocument(null); setCameraError(''); setCameraReady(false)
  }, [])

  const handleGalleryFile = useCallback(async (file: File) => {
    const doc = galleryDocRef.current || cameraDocument
    if (!doc) return
    closeVerificationCamera()
    await uploadPassengerVerification(doc, file)
  }, [cameraDocument, closeVerificationCamera, uploadPassengerVerification])

  const captureVerificationPhoto = useCallback(async () => {
    const video = cameraVideoRef.current
    const doc = cameraDocument
    if (!video || !doc || !video.videoWidth || !video.videoHeight) { setCameraError('Camera not ready'); return }
    const canvas = window.document.createElement('canvas')
    canvas.width = video.videoWidth; canvas.height = video.videoHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) { setCameraError('Could not capture'); return }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
    const photo = await new Promise<Blob | null>(res => canvas.toBlob(res, 'image/jpeg', 0.85))
    if (!photo) { setCameraError('Could not capture'); return }
    closeVerificationCamera()
    await uploadPassengerVerification(doc, photo)
  }, [cameraDocument, closeVerificationCamera, uploadPassengerVerification])

  const verifyAndRequestRide = useCallback(async (event: FormEvent<HTMLFormElement>, onVerified?: () => void) => {
    event.preventDefault(); setVerificationError('')
    if (!safetyProfile.selfie_url) { setVerificationError('Take a selfie before continuing.'); return }
    const trimmed = safetyIdNumber.trim()
    const idDocUrl = safetyProfile.id_document_url
    if (!trimmed) { setVerificationError('Enter your SA ID number.'); return }
    if (/^\d{13}$/.test(trimmed) && !isValidSAID(trimmed)) { setVerificationError('Enter a valid 13-digit SA ID.'); return }
    if (!idDocUrl) { setVerificationError('Upload ID document.'); return }
    setLoading(true)
    try {
      const { error } = await supabase.rpc('verify_passenger_safety', { p_method: 'id_both', p_id_number: trimmed, p_id_document_url: idDocUrl })
      if (error) throw error
      // FIXED: Was hard-setting false - if RPC verified, UI lied until reload. Re-fetch real status.
      const { data: { user } } = await supabase.auth.getUser()
      const effectiveId = user?.id || profile.id
      const { data: fresh } = await supabase.from('profiles').select('id_number,id_document_url,id_verified,is_verified,verification_status').eq('id', effectiveId).single()
      if (fresh) {
        setSafetyProfile(cur => ({ ...cur, id_number: fresh.id_number, id_document_url: fresh.id_document_url, id_verified: fresh.id_verified, is_verified: fresh.is_verified }))
        setVerificationStatus(fresh.verification_status || 'pending_verification')
      } else {
        setSafetyProfile(cur => ({ ...cur, id_number: trimmed, id_document_url: idDocUrl }))
        setVerificationStatus('pending_verification')
      }
      setVerificationLoaded(true); setShowSafetyModal(false)
      onVerified?.()
    } catch (e) { setVerificationError('Could not verify: ' + errMsg(e)) } finally { setLoading(false) }
  }, [safetyProfile, safetyIdNumber, profile.id])

  const openCameraFor = useCallback((type: string) => {
    const cap = type === 'passenger_selfie' ? PASSENGER_SAFETY_CAPTURES[0] : PASSENGER_SAFETY_CAPTURES[1]
    galleryDocRef.current = cap
    setCameraDocument(cap)
  }, [])

  return {
    safetyProfile, setSafetyProfile,
    verificationStatus, verificationRejectionReason,
    verificationLoaded, verificationError, setVerificationError,
    uploadToast, showSafetyModal, setShowSafetyModal,
    safetyIdNumber, setSafetyIdNumber,
    verificationUploadType, cameraDocument, setCameraDocument,
    cameraError, cameraReady,
    cameraVideoRef, galleryInputRef, galleryDocRef,
    hasRequiredDocs, isVerified, loading, setLoading,
    uploadPassengerVerification, closeVerificationCamera,
    handleGalleryFile, captureVerificationPhoto,
    verifyAndRequestRide, openCameraFor,
  }
}