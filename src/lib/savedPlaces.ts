import { supabase } from './supabase'

export type SavedPlace = {
  id: string
  user_id: string
  label: 'Home' | 'Work' | 'Other'
  address: string
  coords: [number, number]
  created_at: string
}

function normalizeCoords(raw: unknown): [number, number] {
  let longitude: unknown
  let latitude: unknown
  if (Array.isArray(raw) && raw.length >= 2) {
    longitude = raw[0]
    latitude = raw[1]
  } else if (typeof raw === 'string') {
    // FIXED: Was throwing for Postgres point type "(27.9,-23.9)" / "27.9,-23.9" - Supabase returns point as string, not array
    const cleaned = raw.replace(/[()]/g, '').split(',').map(s => s.trim())
    if (cleaned.length >= 2) {
      longitude = cleaned[0]
      latitude = cleaned[1]
    }
  } else if (raw && typeof raw === 'object') {
    const coordinates = raw as Record<string, unknown>
    longitude = coordinates.lng ?? coordinates.lon ?? coordinates.longitude ?? coordinates['0']
    latitude = coordinates.lat ?? coordinates.latitude ?? coordinates['1']
    // FIXED: PostGIS GeoJSON { type: 'Point', coordinates: [lng, lat] }
    if (Array.isArray((coordinates as any).coordinates) && (coordinates as any).coordinates.length >= 2) {
      longitude = (coordinates as any).coordinates[0]
      latitude = (coordinates as any).coordinates[1]
    }
  }
  const lng = Number(longitude)
  const lat = Number(latitude)
  if (!Number.isFinite(lng) || !Number.isFinite(lat) || lng < -180 || lng > 180 || lat < -90 || lat > 90 || (lng === 0 && lat === 0)) {
    throw new Error('A saved location has invalid coordinates. Edit or remove that saved location before using it.')
  }
  return [lng, lat]
}

export async function getSavedPlaces(): Promise<SavedPlace[]> {
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError) throw authError
  if (!user) return []
  const { data, error } = await supabase.from('saved_places').select('*').eq('user_id', user.id).order('created_at')
  if (error) throw error
  // FIXED: Was one bad saved place threw and killed the whole list - Home/Work unusable because of one bad Other. Now skip bad ones.
  const out: SavedPlace[] = []
  for (const d of (data || [])) {
    try {
      out.push({ ...d, coords: normalizeCoords((d as any).coords) } as SavedPlace)
    } catch {
      continue
    }
  }
  return out
}

export async function addSavedPlace(label: 'Home' | 'Work' | 'Other', address: string, coords: [number, number]) {
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error('Not logged in')
  if (!address?.trim()) throw new Error('Address required')
  // FIXED: Was only isFinite - [0,0] / [999,999] saved silently, then map jumped to Null Island. Now full range check via normalizeCoords.
  const safeCoords = normalizeCoords(coords)

  // FIXED: 'Other' upsert collapsed all Others into one - upsert on (user_id,label) overwrote previous Other. Other must INSERT, Home/Work UPSERT.
  if (label === 'Other') {
    const { data, error } = await supabase.from('saved_places').insert({ user_id: user.id, label, address: address.trim(), coords: safeCoords }).select().single()
    if (error) throw error
    return data
  }

  // Upsert instead of delete-then-insert (no data loss if insert fails)
  const { data, error } = await supabase.from('saved_places')
    .upsert(
      { user_id: user.id, label, address: address.trim(), coords: safeCoords },
      { onConflict: 'user_id,label' }
    )
    .select().single()
  if (error) {
    // FIXED: Was falling back to delete+insert on ANY error (network, RLS, validation) - deleted good Home, then insert failed = data loss. Now only fallback if constraint missing.
    const msg = String((error as any)?.message || '').toLowerCase()
    const code = String((error as any)?.code || '')
    const isMissingConstraint = code === '42P10' || msg.includes('on conflict') || msg.includes('no unique') || msg.includes('constraint')
    if (!isMissingConstraint) throw error
    await supabase.from('saved_places').delete().eq('user_id', user.id).eq('label', label)
    const { data: d2, error: e2 } = await supabase.from('saved_places').insert({ user_id: user.id, label, address: address.trim(), coords: safeCoords }).select().single()
    if (e2) throw e2
    return d2
  }
  return data
}

export async function deleteSavedPlace(id: string) {
  if (!id) throw new Error('deleteSavedPlace: id required')
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error('Not logged in')
  const { error } = await supabase.from('saved_places').delete().eq('id', id).eq('user_id', user.id)
  if (error) throw error
}