// src/lib/routePolyline.ts - FIXED - TomTom + Supabase Google-encoded polyline
import polyline from '@mapbox/polyline'

export type LngLat = [number, number]

function isCoordinate(value: unknown): value is LngLat {
  if (!Array.isArray(value) || value.length < 2) return false
  const lng = Number(value[0])
  const lat = Number(value[1])
  return Number.isFinite(lng) && Number.isFinite(lat)
    && lng >= -180 && lng <= 180
    && lat >= -90 && lat <= 90
    && !(lng === 0 && lat === 0)
}

// SA-AWARE SWAP
// Real [lng, lat] for SA = [ +28 , -25 ] (first +, second -)
// Swapped [lat, lng] = [ -25 , +28 ] (first -, second +)
function fixSAOrder(a: number, b: number): LngLat {
  if (a > 0 && a <= 40 && b < 0 && b >= -40) return [a, b]
  if (a < 0 && a >= -40 && b > 0 && b <= 40) return [b, a]
  return [a, b]
}

function toLngLat(v: any): LngLat | null {
  if (typeof v === 'string') {
    const parts = v.trim().split(/[,;|\s]+/).filter(Boolean)
    if (parts.length >= 2) {
      const c: LngLat = fixSAOrder(Number(parts[0]), Number(parts[1]))
      return isCoordinate(c) ? c : null
    }
    return null
  }
  if (Array.isArray(v) && v.length >= 2) {
    const c: LngLat = fixSAOrder(Number(v[0]), Number(v[1]))
    return isCoordinate(c) ? c : null
  }
  if (v && typeof v === 'object') {
    const lngRaw = v.longitude ?? v.lng ?? v.lon ?? v[0]
    const latRaw = v.latitude ?? v.lat ?? v[1]
    const c: LngLat = fixSAOrder(Number(lngRaw), Number(latRaw))
    return isCoordinate(c) ? c : null
  }
  return null
}

export function encodeRoutePolyline(coordinates: LngLat[]) {
  const valid = coordinates.map(toLngLat).filter((c): c is LngLat => !!c)
  if (valid.length < 2) throw new Error('A route requires at least two valid coordinates.')
  // polyline.encode expects [lat, lng] — we store [lng, lat] so swap here
  return polyline.encode(valid.map(([lng, lat]) => [lat, lng]))
}

// FIXED: decode now runs through fixSAOrder — old saves that were encoded swapped will now decode correctly
export function decodeRoutePolyline(encoded: string): LngLat[] {
  if (!encoded || typeof encoded !== 'string') return []
  try {
    const decoded = polyline.decode(encoded.trim())
    return decoded
      .map(([lat, lng]) => fixSAOrder(Number(lng), Number(lat)))
      .filter(isCoordinate)
  } catch {
    return []
  }
}

export function parseRouteCoordinates(route: unknown): LngLat[] {
  if (!route) return []

  // FIX 1: Handle wrapped ride objects — parent often passes { ride: {...} } or { data: {...} }
  const rAny = route as any
  if (typeof rAny === 'object' && !Array.isArray(rAny)) {
    if (typeof rAny?.ride?.route_polyline === 'string' && rAny.ride.route_polyline.length > 2) {
      const d = decodeRoutePolyline(rAny.ride.route_polyline)
      if (d.length >= 2) return d
    }
    if (typeof rAny?.data?.route_polyline === 'string' && rAny.data.route_polyline.length > 2) {
      const d = decodeRoutePolyline(rAny.data.route_polyline)
      if (d.length >= 2) return d
    }
    if (rAny?.ride?.geometry) {
      const d = parseRouteCoordinates(rAny.ride.geometry)
      if (d.length >= 2) return d
    }
  }

  if (typeof route === 'string') {
    const trimmed = route.trim()
    if (!trimmed) return []
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try { return parseRouteCoordinates(JSON.parse(trimmed)) } catch {}
    }
    // FIX 2: Only treat as "lat,lng;lat,lng" list if it has ; or | separators or multiple commas with numbers
    // Encoded polyline like "jztpC_uzrD..." has no ; or |, so it will fall through to decode correctly
    if (/^-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?\s*[;|]/.test(trimmed) || /^-?\d+(\.\d+)?\s*,\s*-?\d+(\.\d+)?\s*,\s*-?\d/.test(trimmed)) {
      const parts = trimmed.split(/[;|]/).map(s => s.trim()).filter(Boolean)
      if (parts.length >= 2) {
        const out = parts.map(toLngLat).filter((c): c is LngLat => !!c)
        if (out.length >= 2) return out
      }
      const nums = trimmed.split(/[,;\s|]+/).map(Number).filter(Number.isFinite)
      if (nums.length >= 4 && nums.length % 2 === 0) {
        const out: LngLat[] = []
        for (let i = 0; i < nums.length; i += 2) {
          const c = fixSAOrder(nums[i], nums[i + 1])
          if (isCoordinate(c)) out.push(c)
        }
        if (out.length >= 2) return out
      }
    }
    return decodeRoutePolyline(trimmed)
  }

  if (Array.isArray(route)) {
    if (route.length === 0) return []
    if (isCoordinate(route[0]) || typeof route[0] === 'string') {
      const out = route.map(toLngLat).filter((c): c is LngLat => !!c)
      if (out.length >= 2) return out
    }
    if (route[0]?.latitude !== undefined || route[0]?.lat !== undefined || route[0]?.longitude !== undefined || route[0]?.lng !== undefined) {
      const out = route.map(toLngLat).filter((c): c is LngLat => !!c)
      if (out.length >= 2) return out
    }
    if (route[0]?.geometry?.coordinates) {
      return parseRouteCoordinates(route[0])
    }
    if (Array.isArray(route[0])) {
      const out: LngLat[] = []
      for (const item of route as any[]) {
        if (Array.isArray(item) && Array.isArray(item[0])) {
          for (const inner of item) {
            const c = toLngLat(inner)
            if (c) out.push(c)
          }
        } else {
          const c = toLngLat(item)
          if (c) out.push(c)
        }
      }
      if (out.length >= 2) return out
    }
    return []
  }

  const value = route as any

  const encodedCandidate =
    value.route_polyline ||
    value.routeGeometry ||
    value.polyline ||
    value.encodedPolyline ||
    value.geometry?.encoded ||
    value.route?.polyline ||
    (typeof value.geometry === 'string' ? value.geometry : null)
  if (typeof encodedCandidate === 'string' && encodedCandidate.trim().length > 2) {
    const decoded = decodeRoutePolyline(encodedCandidate)
    if (decoded.length >= 2) return decoded
  }

  // FIX 3: TomTom legs — TomTom points are { latitude, longitude } objects, handle them directly
  const tomtomLegs = value.routes?.[0]?.legs || value.legs
  if (Array.isArray(tomtomLegs)) {
    const points = tomtomLegs.flatMap((leg: any) => leg.points || leg.coords || [])
      .map(toLngLat)
      .filter((c): c is LngLat => !!c)
    if (points.length >= 2) return points
  }

  if (Array.isArray(value.routes) && value.routes[0]) {
    const r0 = parseRouteCoordinates(value.routes[0])
    if (r0.length >= 2) return r0
  }

  if (Array.isArray(value.features)) {
    for (const f of value.features) {
      const c = parseRouteCoordinates(f)
      if (c.length >= 2) return c
    }
  }

  const coordinates = value.geometry?.coordinates
    || value.coordinates
    || value.features?.[0]?.geometry?.coordinates
    || value.routeGeometry?.coordinates
    || value.route?.coordinates

  if (typeof coordinates === 'string') {
    const decoded = decodeRoutePolyline(coordinates)
    if (decoded.length >= 2) return decoded
  }

  if (Array.isArray(coordinates)) {
    if (coordinates.length >= 2 && Array.isArray(coordinates[0]) && (typeof coordinates[0][0] === 'number' || typeof coordinates[0][0] === 'string')) {
      const out = coordinates.map(toLngLat).filter((c): c is LngLat => !!c)
      if (out.length >= 2) return out
    }
    if (Array.isArray(coordinates[0]?.[0])) {
      const flat = coordinates[0].map(toLngLat).filter((c): c is LngLat => !!c)
      if (flat.length >= 2) return flat
      const all = (coordinates as any[]).flat().map(toLngLat).filter((c): c is LngLat => !!c)
      if (all.length >= 2) return all
    }
    if (coordinates[0]?.latitude !== undefined || coordinates[0]?.lat !== undefined || coordinates[0]?.longitude !== undefined || coordinates[0]?.lng !== undefined) {
      const out = coordinates.map(toLngLat).filter((c): c is LngLat => !!c)
      if (out.length >= 2) return out
    }
  }
  return []
}

function distanceKm(from: LngLat, to: LngLat) {
  const radians = (degrees: number) => degrees * Math.PI / 180
  const dLat = radians(to[1] - from[1])
  const dLng = radians(to[0] - from[0])
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(radians(from[1])) * Math.cos(radians(to[1])) * Math.sin(dLng / 2) ** 2
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

export function getRemainingRouteMetrics(route: unknown, location: LngLat | null | undefined, totalDurationMin?: number | null) {
  const coordinates = parseRouteCoordinates(route)
  const loc = location ? toLngLat(location) : null
  if (coordinates.length < 2 || !loc) return null
  let nearestIndex = 0
  let nearestDistance = Infinity
  for (let index = 0; index < coordinates.length; index += 1) {
    const distance = distanceKm(loc, coordinates[index])
    if (distance < nearestDistance) {
      nearestDistance = distance
      nearestIndex = index
    }
  }
  let routeDistance = 0
  let remainingDistance = 0
  for (let index = 1; index < coordinates.length; index += 1) {
    const segmentDistance = distanceKm(coordinates[index - 1], coordinates[index])
    routeDistance += segmentDistance
    if (index > nearestIndex) remainingDistance += segmentDistance
  }
  const safeTotal = Number.isFinite(totalDurationMin) && (totalDurationMin as number) > 0 ? (totalDurationMin as number) : null
  const remainingDuration = safeTotal && routeDistance > 0
    ? safeTotal * remainingDistance / routeDistance
    : remainingDistance / 30 * 60
  return { distanceKm: remainingDistance, durationMin: Number.isFinite(remainingDuration) ? remainingDuration : remainingDistance / 30 * 60 }
}