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
    if (isCoordinate(route[0])) return route.filter(isCoordinate)
    if (route[0]?.latitude !== undefined) {
      return route
        .map((point: any) => [Number(point.longitude), Number(point.latitude)] as LngLat)
        .filter(isCoordinate)
    }
    return []
  }

  const value = route as any
  const tomtomLegs = value.routes?.[0]?.legs
  if (Array.isArray(tomtomLegs)) {
    const points = tomtomLegs.flatMap((leg: any) => leg.points || [])
      .map((point: any) => [Number(point.longitude), Number(point.latitude)] as LngLat)
      .filter(isCoordinate)
    if (points.length >= 2) return points
  }

  const coordinates = value.geometry?.coordinates
    || value.coordinates
    || value.features?.[0]?.geometry?.coordinates
  if (Array.isArray(coordinates?.[0]) && typeof coordinates[0][0] === 'number') {
    return coordinates.filter(isCoordinate)
  }
  if (Array.isArray(coordinates?.[0]?.[0])) return coordinates[0].filter(isCoordinate)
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

  const remainingDuration = totalDurationMin && routeDistance > 0
    ? totalDurationMin * remainingDistance / routeDistance
    : remainingDistance / 30 * 60

  return { distanceKm: remainingDistance, durationMin: remainingDuration }
}
