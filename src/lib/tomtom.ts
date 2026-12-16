export type NavStep = {
  instruction: string
  street: string
  distanceM: number
  maneuver: string
}

export type NavRoute = {
  coords: [number, number][]
  instructions: NavStep[]
  distanceM: number
  durationSec: number
  arrivalTime: Date
  geometry: { type: string, coordinates: [number, number][] }
  distance: number
  distanceKm: number
  duration: number
  durationMin: number
  legs: any[]
  steps: any[]
  route: any
  isFallback: boolean
}

export async function getTomTomRoute(from: [number, number], to: [number, number]): Promise<any> {
  return await getTomTomRouteWithNav(from, to) as any
}

export async function getTomTomRouteWithNav(from: [number, number], to: [number, number]): Promise<NavRoute | null> {
  try {
    const key = (import.meta as any).env.VITE_TOMTOM_KEY || (import.meta as any).env.VITE_TOMTOM_API_KEY
    if (!key) throw new Error('Missing VITE_TOMTOM_KEY')
    const url = `https://api.tomtom.com/routing/1/calculateRoute/${from[1]},${from[0]}:${to[1]},${to[0]}/json?key=${key}&traffic=true&routeType=fastest&instructionsType=text&language=en-ZA&travelMode=car`
    const res = await fetch(url)
    const data = await res.json()
    const route = data?.routes?.[0]
    if (!route) return null
    const pts = (route.legs?.[0]?.points || []).map((p: any) => {
      const lng = Number(p.longitude)
      const lat = Number(p.latitude)
      if (lat >= 16 && lat <= 33 && lng >= -35 && lng <= -22) return [lat, lng] as [number, number]
      return [lng, lat] as [number, number]
    })
    const rawInstructions = route.guidance?.instructions || []
    const instructions: NavStep[] = rawInstructions.map((ins: any) => ({
      instruction: ins.message || '',
      street: ins.street || '',
      distanceM: Number(ins.routeOffsetInMeters || 0),
      maneuver: ins.maneuver || '',
    }))
    const steps = rawInstructions.map((ins: any) => {
      const idx = typeof ins.pointIndex === 'number' ? ins.pointIndex : 0
      const loc = pts[Math.min(idx, Math.max(pts.length - 1, 0))] || pts[0]
      return {
        instruction: ins.message || '',
        maneuver: { instruction: ins.message || '', maneuver: ins.maneuver || '', location: loc, street: ins.street || '' },
        distanceM: Number(ins.routeOffsetInMeters || 0),
      }
    })
    const distanceM = Number(route.summary?.lengthInMeters || 0)
    const durationSec = Number(route.summary?.travelTimeInSeconds || 0)
    return {
      coords: pts, instructions, distanceM, durationSec,
      arrivalTime: new Date(Date.now() + durationSec * 1000),
      geometry: { type: 'LineString', coordinates: pts },
      distance: distanceM, distanceKm: distanceM / 1000, duration: durationSec, durationMin: durationSec / 60,
      legs: route.legs || [], steps, route, isFallback: false,
    } as any
  } catch (e) { console.warn('[TomTom] route failed', e); throw e }
}

export function getManeuverIcon(maneuver: string) {
  const m = (maneuver || '').toUpperCase()
  if (m.includes('UTURN') || m.includes('U_TURN')) return '↩'
  if (m.includes('LEFT')) return '←'
  if (m.includes('RIGHT')) return '→'
  if (m.includes('ROUNDABOUT') || m.includes('CIRCLE')) return '↻'
  if (m.includes('KEEP')) return '↗'
  return '↑'
}

// FIXED: Accepts reverseTomTom([lng, lat]) OR reverseTomTom(lng, lat) OR reverseTomTom({lng, lat})
export async function reverseTomTom(
  a: [number, number] | { lng: number; lat: number } | { longitude: number; latitude: number } | number,
  b?: number
): Promise<string> {
  let lng: number
  let lat: number
  if (typeof a === 'number') {
    lng = a
    lat = b ?? 0
  } else if (Array.isArray(a)) {
    ;[lng, lat] = a
  } else if ('longitude' in (a as any)) {
    lng = (a as any).longitude
    lat = (a as any).latitude
  } else {
    lng = (a as any).lng
    lat = (a as any).lat
  }
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return ''
  try {
    const key = (import.meta as any).env.VITE_TOMTOM_KEY || (import.meta as any).env.VITE_TOMTOM_API_KEY
    if (!key) return ''
    const url = `https://api.tomtom.com/search/2/reverseGeocode/${lat},${lng}.json?key=${key}&language=en-ZA&returnSpeedLimit=false`
    const res = await fetch(url)
    const data = await res.json()
    const addr = data?.addresses?.[0]?.address
    if (!addr) return ''
    return [addr.streetNumber, addr.streetName, addr.municipalitySubdivision, addr.municipality].filter(Boolean).join(', ') || addr.freeformAddress || ''
  } catch (e) {
    console.warn('[TomTom] reverse failed', e)
    return ''
  }
}
export const reverseGeocode = reverseTomTom