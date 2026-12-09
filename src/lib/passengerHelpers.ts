// src/lib/passengerHelpers.ts
// Helpers pulled out of PassengerHome so PassengerHome stays slim
import { parseRouteCoordinates } from './routePolyline'

export const BLUE = '#0066FF'
export const BLUE_DARK = '#0047CC'
export const BLUE_LIGHT = '#E6F0FF'

export function normalizeCategory(raw: string | null | undefined) {
  const v = String(raw || '').toLowerCase()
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
  const toRad = (d: number) => d * Math.PI / 180
  const dLat = toRad(b[1] - a[1])
  const dLng = toRad(b[0] - a[0])
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLng / 2) ** 2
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

export function makeStraightFeature(from: [number, number], to: [number, number]) {
  if (!from || !to || !Number.isFinite(from[0]) || !Number.isFinite(from[1]) || !Number.isFinite(to[0]) || !Number.isFinite(to[1])) return undefined
  return { type: 'Feature', geometry: { type: 'LineString', coordinates: [from, to] } }
}

export function toRouteFeature(r: any) {
  if (!r) return undefined
  if (typeof r === 'string') {
    try {
      const coords = parseRouteCoordinates(r)
      if (!coords || coords.length < 2) return undefined
      return { type: 'Feature', geometry: { type: 'LineString', coordinates: coords } }
    } catch { return undefined }
  }
  if (r.type === 'Feature') return r
  const coords = r.geometry?.coordinates || r.coordinates || (Array.isArray(r) ? r : null)
  if (!coords || coords.length < 2) return undefined
  return { type: 'Feature', geometry: { type: 'LineString', coordinates: coords } }
}