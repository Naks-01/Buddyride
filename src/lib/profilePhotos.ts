import { supabase } from './supabase'
import compressImageFile from './compressImageFile'

const MAX_PROFILE_PHOTO_SIZE = 10 * 1024 * 1024

function safeId() {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function parseOldPath(oldUrl: string | null): string | null {
  if (!oldUrl) return null
  if (oldUrl.startsWith('profile-photos:')) return oldUrl.slice('profile-photos:'.length).split('?')[0] || null
  if (oldUrl.includes('profile-photos/')) return oldUrl.split('profile-photos/')[1]?.split('?')[0] || null
  return null
}

// FIXED: Old signature was (userId: string, file: string) - so NavigationMenu passing (profile.id, file: File) failed with "File is not assignable to string"
// Now: accepts BOTH (userId, File) AND (File, userId) - File is allowed
export async function uploadProfilePhoto(a: string | File, b: string | File): Promise<string> {
  const file = (a instanceof File ? a : b instanceof File ? b : null) as File | null
  const userId = (typeof a === 'string' ? a : typeof b === 'string' ? b : '') as string
  if (!userId) throw new Error('You must be logged in to upload a profile photo.')
  if (!file || file.size === 0) throw new Error('Empty file - please choose a photo again.')

  const ext = file.name.split('.').pop()?.toLowerCase() || ''
  if (['heic', 'heif'].includes(ext)) throw new Error('iPhone HEIC not supported - screenshot the photo and upload that.')

  const isImage = (file.type || '').startsWith('image/') || ['jpg', 'jpeg', 'png', 'webp'].includes(ext)
  if (!isImage) throw new Error('Choose an image file for your profile photo.')
  if (file.size > MAX_PROFILE_PHOTO_SIZE) throw new Error('Profile photo too big - take photo with lower quality (max 10MB).')

  const { data: { user } } = await supabase.auth.getUser()
  if (!user || user.id !== userId) throw new Error('Session mismatch - please log in again.')

  const { data: oldProfile } = await supabase.from('profiles').select('avatar_url').eq('id', userId).single()
  const oldUrl = (oldProfile as any)?.avatar_url as string | null

  let toUpload: File | Blob = file
  try {
    toUpload = await compressImageFile(file)
  } catch {
    toUpload = file
  }

  const objectPath = `${userId}/profile_photo-${safeId()}.jpg`

  const { error: uploadError } = await supabase.storage
    .from('profile-photos')
    .upload(objectPath, toUpload, {
      upsert: false,
      contentType: 'image/jpeg',
      cacheControl: '3600',
    })
  if (uploadError) throw new Error(uploadError.message)

  const { data } = supabase.storage.from('profile-photos').getPublicUrl(objectPath)
  const avatarUrl = data.publicUrl + `?v=${Date.now()}`

  if (!avatarUrl.startsWith('http')) {
    await supabase.storage.from('profile-photos').remove([objectPath]).catch(() => {})
    throw new Error('Supabase did not return a valid public profile photo URL.')
  }

  const { error: profileError } = await supabase
    .from('profiles')
    .update({ avatar_url: avatarUrl } as any)
    .eq('id', userId)

  if (profileError) {
    await supabase.storage.from('profile-photos').remove([objectPath]).catch(() => {})
    throw new Error(profileError.message)
  }

  const oldPath = parseOldPath(oldUrl)
  if (oldPath && oldPath !== objectPath) {
    await supabase.storage.from('profile-photos').remove([decodeURIComponent(oldPath)]).catch(() => {})
  }

  return avatarUrl
}

export default uploadProfilePhoto