// src/lib/passengerHelpers.ts
// Helpers pulled out of PassengerHome so PassengerHome stays slim
import { parseRouteCoordinates } from './routePolyline'

export const BLUE = '#0066FF'
export const BLUE_DARK = '#0052CC'
export const BLUE_LIGHT = '#E6F0FF'

export function normalizeCategory(raw: string | null | undefined) {
  const v = String(raw || '').toLowerCase().trim().replace(/[\s-]+/g, '_')
  if (v === 'buddy' || v === 'economy') return 'buddy_lite'
  if (v === 'buddy_xl' || v === 'xl' || v === 'comfort') return 'buddy_max'
  if (v === 'buddy_family' || v === 'family') return 'buddy_max'
  return (['buddy_lite','buddy_plus','buddy_max'].includes(v) ? v : 'buddy_plus')
}

export function errMsg(e: any) {
  return e?.message || e?.error_description || (typeof e === 'string' ? e : JSON.stringify(e))
}

export function safeUUID() {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID()
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function formatDisplayName(fullName?: string | null) {
  if (!fullName?.trim()) return 'Passenger'
  return fullName.trim().split(/\s+/).map(w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ')
}

export function firstName(fullName?: string | null) {
  if (!fullName?.trim()) return ''
  const parts = fullName.trim().split(/\s+/)
  return parts[0].charAt(0).toUpperCase() + parts[0].slice(1).toLowerCase()
}

export function cleanAddress(raw: string) {
  if (!raw) return raw
  let out = raw.replace(/,?\s*Polokwane Local Municipality/gi, '')
    .replace(/Polokwane Local Municipality/gi, '')
    .replace(/Local Municipality/gi, '')
    .replace(/,?\s*Polokwane Ward \d+/gi, '')
    .replace(/,?\s*Ward \d+/gi, '')
    .replace(/,\s*,/g, ',')
    .replace(/^\s*,\s*/,'')
    .replace(/\s*,\s*$/,'')
    .trim()
  return out
}

export function haversine(a: [number, number], b: [number, number]) {
  if (!a || !b) return Infinity
  const ax = Number(a[0]); const ay = Number(a[1]); const bx = Number(b[0]); const by = Number(b[1])
  if (![ax, ay, bx, by].every(Number.isFinite)) return Infinity
  const toRad = (d: number) => d * Math.PI / 180
  const dLat = toRad(by - ay)
  const dLng = toRad(bx - ax)
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(ay)) * Math.cos(toRad(by)) * Math.sin(dLng / 2) ** 2
  return 6371 * 2 * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s))
}

export function getDistanceKm(a: [number, number], b: [number, number]) {
  return haversine(a, b)
}

export function isValidSAID(id: string) {
  if (!/^\d{13}$/.test(id)) return false
  const yy = Number(id.slice(0, 2))
  const month = Number(id.slice(2, 4))
  const day = Number(id.slice(4, 6))
  const currentYear = new Date().getFullYear()
  const currentYearTwoDigits = currentYear % 100
  const year = yy <= currentYearTwoDigits ? 2000 + yy : 1900 + yy
  const birthDate = new Date(year, month - 1, day)
  const validBirthDate = birthDate.getFullYear() === year && birthDate.getMonth() === month - 1 && birthDate.getDate() === day && birthDate <= new Date()
  if (!validBirthDate) return false
  let sum = 0
  let doubleDigit = true
  for (let index = 11; index >= 0; index -= 1) {
    let digit = Number(id[index])
    if (doubleDigit) { digit *= 2; if (digit > 9) digit -= 9 }
    sum += digit
    doubleDigit = !doubleDigit
  }
  return (sum + Number(id[12])) % 10 === 0
}

export function buildPlaceName(r: any) {
  const num = r.address?.streetNumber ? `${r.address.streetNumber} ` : ''
  const street = r.address?.streetName || r.address?.street || ''
  const free = r.address?.freeformAddress || ''
  if (num && street) return cleanAddress(`${num}${street}`)
  if (r.poi?.name) return cleanAddress(`${r.poi.name}, ${free}`)
  return cleanAddress(free)
}

// FIXED: Shared validation - MapLibre crashes on NaN / string coords
export function isValidCoord(c: any): c is [number, number] {
  return Array.isArray(c) && c.length >= 2 && Number.isFinite(Number(c[0])) && Number.isFinite(Number(c[1])) && !(Number(c[0]) === 0 && Number(c[1]) === 0)
}

export function cleanCoords(coords: any[]): [number, number][] {
  if (!Array.isArray(coords)) return []
  return coords
    .filter(isValidCoord)
    .map(c => [Number(c[0]), Number(c[1])] as [number, number])
}

export function makeStraightFeature(from: [number, number], to: [number, number]) {
  if (!isValidCoord(from) || !isValidCoord(to)) return undefined
  // FIXED: Return numbers, not original strings
  const f: [number, number] = [Number(from[0]), Number(from[1])]
  const t: [number, number] = [Number(to[0]), Number(to[1])]
  return { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [f, t] } }
}

export function toRouteFeature(r: any) {
  if (!r) return undefined
  if (typeof r === 'string') {
    try {
      const coords = parseRouteCoordinates(r)
      const cleaned = cleanCoords(coords || [])
      if (cleaned.length < 2) return undefined
      return { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: cleaned } }
    } catch { return undefined }
  }
  // FIXED: geometry can itself be an encoded string
  if (typeof r.geometry === 'string') {
    try {
      const cleaned = cleanCoords(parseRouteCoordinates(r.geometry) || [])
      if (cleaned.length < 2) return undefined
      return { type: 'Feature', properties: r.properties || {}, geometry: { type: 'LineString', coordinates: cleaned } }
    } catch { return undefined }
  }
  if (r.type === 'Feature') {
    const cleaned = cleanCoords(r.geometry?.coordinates || [])
    if (cleaned.length < 2) return undefined
    return { type: 'Feature', properties: r.properties || {}, geometry: { type: 'LineString', coordinates: cleaned } }
  }
  const rawCoords = r.geometry?.coordinates || r.coordinates || (Array.isArray(r) ? r : null)
  const cleaned = cleanCoords(rawCoords || [])
  if (cleaned.length < 2) return undefined
  return { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: cleaned } }
}