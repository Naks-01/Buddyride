import polyline from '@mapbox/polyline'

export type LngLat = [number, number]

function isCoordinate(value: unknown): value is LngLat {
  return Array.isArray(value)
    && value.length >= 2
    && Number.isFinite(value[0])
    && Number.isFinite(value[1])
    && value[0] >= -180
    && value[0] <= 180
    && value[1] >= -90
    && value[1] <= 90
}

export function encodeRoutePolyline(coordinates: LngLat[]) {
  const valid = coordinates.filter(isCoordinate)
  if (valid.length < 2) throw new Error('A route requires at least two valid coordinates.')
  return polyline.encode(valid.map(([lng, lat]) => [lat, lng]))
}

export function decodeRoutePolyline(encoded: string): LngLat[] {
  try {
    return polyline.decode(encoded).map(([lat, lng]) => [lng, lat] as LngLat).filter(isCoordinate)
  } catch {
    return []
  }
}

export function parseRouteCoordinates(route: unknown): LngLat[] {
  if (!route) return []
  if (typeof route === 'string') return decodeRoutePolyline(route)
  if (Array.isArray(route)) {
    if (route.length === 0) return []
    if (isCoordinate(route[0])) return route.filter(isCoordinate)
    if (route[0]?.latitude !== undefined || route[0]?.lat !== undefined) {
      return route
        .map((point: any) => [Number(point.longitude ?? point.lng ?? point[0]), Number(point.latitude ?? point.lat ?? point[1])] as LngLat)
        .filter(isCoordinate)
    }
    // Array of Features
    if (route[0]?.geometry?.coordinates) {
      return parseRouteCoordinates(route[0])
    }
    return []
  }

  const value = route as any

  // FIX: handle encoded polyline stored in common fields
  const encodedCandidate =
    value.routeGeometry ||
    value.polyline ||
    value.encodedPolyline ||
    value.geometry?.encoded ||
    (typeof value.geometry === 'string' ? value.geometry : null)
  if (typeof encodedCandidate === 'string' && encodedCandidate.length > 10) {
    const decoded = decodeRoutePolyline(encodedCandidate)
    if (decoded.length >= 2) return decoded
  }

  // FIX: TomTom raw - routes[0].legs[].points[]
  const tomtomLegs = value.routes?.[0]?.legs
  if (Array.isArray(tomtomLegs)) {
    const points = tomtomLegs.flatMap((leg: any) => leg.points || [])
      .map((point: any) => [Number(point.longitude ?? point.lng), Number(point.latitude ?? point.lat)] as LngLat)
      .filter(isCoordinate)
    if (points.length >= 2) return points
  }

  // FIX: FeatureCollection - use first Feature with coords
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

  if (Array.isArray(coordinates)) {
    // [[lng,lat],...]
    if (coordinates.length >= 2 && Array.isArray(coordinates[0]) && typeof coordinates[0][0] === 'number') {
      return coordinates.filter(isCoordinate)
    }
    // [[[lng,lat],...]] - nested LineString
    if (Array.isArray(coordinates[0]?.[0])) {
      // Could be [[[lng,lat]]] or [[ [lng,lat] ]]
      const flat = coordinates[0].filter(isCoordinate)
      if (flat.length >= 2) return flat
      // MultiLineString: flatten all lines
      const all = coordinates.flat().filter(isCoordinate)
      if (all.length >= 2) return all
    }
    // [{latitude, longitude},...]
    if (coordinates[0]?.latitude !== undefined) {
      return coordinates.map((p: any) => [Number(p.longitude ?? p.lng), Number(p.latitude ?? p.lat)] as LngLat).filter(isCoordinate)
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
  if (coordinates.length < 2 || !isCoordinate(location)) return null

  let nearestIndex = 0
  let nearestDistance = Infinity
  for (let index = 0; index < coordinates.length; index += 1) {
    const distance = distanceKm(location, coordinates[index])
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

  // FIX: guard NaN / Infinity duration - was returning NaN when Driver passed undefined durationMin
  const safeTotal = Number.isFinite(totalDurationMin) && (totalDurationMin as number) > 0 ? (totalDurationMin as number) : null
  const remainingDuration = safeTotal && routeDistance > 0
    ? safeTotal * remainingDistance / routeDistance
    : remainingDistance / 30 * 60

  return { distanceKm: remainingDistance, durationMin: Number.isFinite(remainingDuration) ? remainingDuration : remainingDistance / 30 * 60 }
}