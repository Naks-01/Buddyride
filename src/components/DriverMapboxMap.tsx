import { useEffect, useMemo, useRef, useState } from 'react'
import mapboxgl from 'mapbox-gl'
import 'mapbox-gl/dist/mapbox-gl.css'
import { parseRouteCoordinates } from '../lib/routePolyline'

const BLUE = '#0066FF'
const MAX_BOUNDS: [[number, number], [number, number]] = [[26.5, -25.5], [32.5, -21.5]]
const LIGHT = 'mapbox://styles/mapbox/light-v11'
const DARK = 'mapbox://styles/mapbox/dark-v11'

type Props = {
  center?: [number, number] | null
  driverLocation?: [number, number]
  accuracy?: number | null
  route?: any
  bearing?: number
  speedKmh?: number
  followDriver?: boolean
  theme?: string
  routeColor?: string
  routeDashed?: boolean
  onMapMove?: () => void
  bottomOffset?: number
}
const norm = (a: number) => ((a % 360) + 360) % 360
function lerpAngle(a: number, b: number, t: number) {
  let d = (b - a) % 360
  if (d > 180) d -= 360
  if (d < -180) d += 360
  return norm(a + d * t)
}
const isValid = (l?: [number, number] | null): l is [number, number] =>
  !!l && Number.isFinite(+l[0]) && Number.isFinite(+l[1]) && +l[0] !== 0 && +l[1] !== 0
function fixSA(a: number, b: number): [number, number] {
  if (a > 0 && a <= 40 && b < 0 && b >= -40) return [a, b]
  if (a < 0 && a >= -40 && b > 0 && b <= 40) return [b, a]
  return [a, b]
}
const toCoord = (c: any): [number, number] | null => {
  const x = +c?.[0], y = +c?.[1]
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  const f = fixSA(x, y); return isValid(f) ? f : null
}
function extractCoords(route: any): [number, number][] {
  if (!route) return []
  try {
    const p = parseRouteCoordinates(route)
    if (p.length >= 2) return p.map(c => fixSA(+c[0], +c[1])).filter(isValid)
    return (route.geometry?.coordinates || route.coords || (Array.isArray(route) ? route : [])).map(toCoord).filter(Boolean)
  } catch { return [] }
}
const distM = (a: [number, number], b: [number, number]) => Math.hypot((a[0]-b[0])*98000, (a[1]-b[1])*111000)

function snap(pos: [number, number], coords: [number, number][], from: number) {
  if (coords.length < 2) return { snapped: pos, heading: 0, idx: 0, dist: Infinity }
  const s = Math.max(0, from - 2), e = Math.min(coords.length - 2, from + 80)
  let best = coords[s], bd = Infinity, bi = s
  for (let i = s; i <= e; i++) {
    const a = coords[i], b = coords[i+1], dx = b[0]-a[0], dy = b[1]-a[1]
    const t = Math.max(0, Math.min(1, ((pos[0]-a[0])*dx + (pos[1]-a[1])*dy) / (dx*dx + dy*dy || 1)))
    const p: [number, number] = [a[0]+dx*t, a[1]+dy*t], d = distM(p, pos)
    if (d < bd) { bd = d; best = p; bi = i }
  }
  let ahead = coords[Math.min(bi+1, coords.length-1)]
  for (let i = bi+1; i < coords.length; i++) { ahead = coords[i]; if (distM(ahead, best) >= 25) break }
  return { snapped: best, heading: norm(Math.atan2(ahead[0]-best[0], ahead[1]-best[1]) * 180 / Math.PI), idx: bi, dist: bd }
}
function boltStyle(map: mapboxgl.Map, dark: boolean) {
  try {
    map.getStyle()?.layers?.forEach((l: any) => {
      const id = l.id || ''
      if (id.includes('poi')) try { map.setLayoutProperty(id, 'visibility', 'none') } catch {}
      if (id === 'water') try { map.setPaintProperty(id, 'fill-color', dark ? '#1a2a3a' : '#CDE8F7') } catch {}
    })
  } catch {}
}
function token() {
  const e: any = (import.meta as any)?.env || {}
  for (const c of [e.VITE_MAPBOX_ACCESS_TOKEN, e.VITE_MAPBOX_TOKEN, e.VITE_MAPBOX_PUBLIC_TOKEN, (window as any).__MAPBOX_TOKEN__])
    if (typeof c === 'string' && c.trim().replace(/^["']|["']$/g, '').startsWith('pk.')) return c.trim().replace(/^["']|["']$/g, '')
  return null
}

export function DriverMapboxMap({ center, driverLocation, accuracy, route, bearing, speedKmh = 0, followDriver = true, onMapMove, theme = 'light', routeColor = BLUE, routeDashed = false, bottomOffset = 0 }: Props) {
  const [err, setErr] = useState('')
  const mapRef = useRef<mapboxgl.Map | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const markerRef = useRef<mapboxgl.Marker | null>(null)
  const arrowRef = useRef<HTMLDivElement | null>(null)
  const animRef = useRef(0)
  const posRef = useRef<[number, number] | null>(null)
  const bearingRef = useRef(0)
  const progressRef = useRef(0)
  const followRef = useRef(followDriver), moveRef = useRef(onMapMove), bottomRef = useRef(bottomOffset)
  const gpsBearingRef = useRef(bearing), speedRef = useRef(speedKmh)
  gpsBearingRef.current = bearing; speedRef.current = speedKmh
  const dark = theme === 'dark'
  const coords = useMemo(() => extractCoords(route), [route])
  const coordsRef = useRef(coords); coordsRef.current = coords
  const hasRoute = !!route && coords.length >= 2
  const hasRouteRef = useRef(hasRoute); hasRouteRef.current = hasRoute
  const routeEnd = coords.length ? coords[coords.length - 1] : null
  const routeIdRef = useRef('')
  const routeId = routeEnd ? `${routeEnd[0].toFixed(5)},${routeEnd[1].toFixed(5)}` : ''
  if (routeId !== routeIdRef.current) { routeIdRef.current = routeId; progressRef.current = 0 }

  useEffect(() => { followRef.current = followDriver }, [followDriver])
  useEffect(() => { moveRef.current = onMapMove }, [onMapMove])
  useEffect(() => { bottomRef.current = bottomOffset }, [bottomOffset])
  // FIXED: driver icon sits LOW on trip, polyline ahead fills screen above him.
  // Was top:230 bottom:280, which pushed icon up under the nav banner.
  const padding = () => hasRouteRef.current
    ? ({ top: 360, bottom: 80, left: 0, right: 0 } as any)
    : ({ top: 56, bottom: bottomRef.current, left: 0, right: 0 } as any)

  const draw = () => {
    const map = mapRef.current; if (!map?.isStyleLoaded()) return
    const c = coordsRef.current
    if (!route || c.length < 2) {
      ;['route','route-outline'].forEach(id => { if (map.getLayer(id)) map.removeLayer(id); if (map.getSource(id)) map.removeSource(id) })
      return
    }
    const geo: any = { type: 'Feature', geometry: { type: 'LineString', coordinates: c }, properties: {} }
    if (!map.getSource('route')) {
      map.addSource('route-outline', { type: 'geojson', data: geo })
      map.addSource('route', { type: 'geojson', data: geo })
      map.addLayer({ id: 'route-outline', type: 'line', source: 'route-outline', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#003B8F', 'line-width': 13 } })
      map.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': routeColor || BLUE, 'line-width': 9 } })
    } else {
      ;(map.getSource('route') as any).setData(geo); (map.getSource('route-outline') as any).setData(geo)
      try {
        map.setPaintProperty('route-outline', 'line-color', '#003B8F')
        map.setPaintProperty('route-outline', 'line-width', 13)
        map.setPaintProperty('route', 'line-width', 9)
      } catch {}
    }
    try { map.setPaintProperty('route', 'line-dasharray', routeDashed ? [2,1.5] as any : undefined as any) } catch {}
  }
  const drawRef = useRef(draw); drawRef.current = draw

  useEffect(() => {
    if (!route) mapRef.current?.easeTo({ bearing: 0, pitch: 0, duration: 500 })
    drawRef.current()
  }, [coords, dark, routeColor, routeDashed])

  useEffect(() => {
    if (!boxRef.current || mapRef.current) return
    const t = token(); if (!t) { setErr('Mapbox token missing'); return }
    mapboxgl.accessToken = t
    const start = isValid(driverLocation) ? fixSA(driverLocation[0], driverLocation[1]) : isValid(center) ? fixSA(center![0], center![1]) : [29.4689, -23.9045] as [number, number]
    const map = new mapboxgl.Map({ container: boxRef.current, style: dark ? DARK : LIGHT, center: start, zoom: 15.5, pitch: 0, bearing: 0, attributionControl: false, maxBounds: MAX_BOUNDS as any, maxZoom: 17, minZoom: 10, fadeDuration: 0, dragRotate: false })
    mapRef.current = map; map.setPadding(padding()); map.touchZoomRotate.disableRotation()
    map.on('movestart', (e: any) => { if (e.originalEvent) moveRef.current?.() })
    map.on('load', () => { boltStyle(map, dark); drawRef.current() })
    map.on('style.load', () => { boltStyle(map, dark); drawRef.current() })
    return () => { cancelAnimationFrame(animRef.current); map.remove(); mapRef.current = null; markerRef.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const themeRef = useRef(theme)
  useEffect(() => {
    const map = mapRef.current; if (!map || themeRef.current === theme) return; themeRef.current = theme
    map.setStyle(dark ? DARK : LIGHT)
  }, [theme, dark])

  useEffect(() => {
    const map = mapRef.current
    if (map && followDriver && posRef.current)
      map.jumpTo({ center: posRef.current as any, bearing: hasRouteRef.current ? bearingRef.current : 0, pitch: hasRouteRef.current ? 45 : 0, padding: padding() })
  }, [followDriver])

  const lng = driverLocation?.[0], lat = driverLocation?.[1]
  useEffect(() => {
    const map = mapRef.current; if (!map || lng == null || lat == null || !isValid([lng, lat])) return
    const routeOn = hasRouteRef.current
    if (accuracy != null && accuracy > 80 && !routeOn) return
    const raw = fixSA(+lng, +lat)
    const s = routeOn ? snap(raw, coordsRef.current, progressRef.current) : null
    const onRoute = !!s && s.dist <= 40
    if (onRoute) progressRef.current = s!.idx
    const target = onRoute ? s!.snapped : raw
    const gb = gpsBearingRef.current
    const targetBearing = onRoute ? s!.heading
      : (gb != null && Number.isFinite(gb) && speedRef.current > 3 ? norm(gb) : bearingRef.current)

    if (!markerRef.current) {
      const el = document.createElement('div')
      Object.assign(el.style, { width: '52px', height: '52px', background: 'white', borderRadius: '50%', boxShadow: '0 6px 20px rgba(0,0,0,.35)', display: 'grid', placeItems: 'center' })
      const inner = document.createElement('div')
      Object.assign(inner.style, { width: '36px', height: '36px', background: BLUE, borderRadius: '50%', display: 'grid', placeItems: 'center' })
      const arrow = document.createElement('div')
      arrow.textContent = '▲'; arrow.style.color = 'white'; arrow.style.fontSize = '16px'
      inner.appendChild(arrow); el.appendChild(inner); arrowRef.current = arrow
      posRef.current = target; bearingRef.current = targetBearing
      markerRef.current = new mapboxgl.Marker({ element: el, anchor: 'center', rotationAlignment: 'viewport', pitchAlignment: 'viewport' }).setLngLat(target as any).addTo(map)
      if (followRef.current) map.jumpTo({ center: target as any, bearing: routeOn ? targetBearing : 0, pitch: routeOn ? 45 : 0, padding: padding() })
      return
    }
    const start = posRef.current || target
    if (distM(start, target) < 2 && Math.abs(((targetBearing - bearingRef.current + 540) % 360) - 180) < 3) return
    const startB = bearingRef.current, t0 = performance.now()
    cancelAnimationFrame(animRef.current)
    const step = (now: number) => {
      const t = Math.min((now - t0) / 700, 1), e = 1 - Math.pow(1 - t, 3)
      const p: [number, number] = [start[0] + (target[0] - start[0]) * e, start[1] + (target[1] - start[1]) * e]
      const b = lerpAngle(startB, targetBearing, e)
      posRef.current = p; bearingRef.current = b
      markerRef.current?.setLngLat(p as any)
      if (arrowRef.current) arrowRef.current.style.transform = `rotate(${routeOn && followRef.current ? 0 : b - map.getBearing()}deg)`
      if (followRef.current) map.jumpTo({ center: p as any, bearing: routeOn ? b : 0, pitch: routeOn ? 45 : 0, padding: padding() })
      if (t < 1) animRef.current = requestAnimationFrame(step)
    }
    animRef.current = requestAnimationFrame(step)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lng, lat])

  return (
    <div style={{ position: 'absolute', inset: 0, background: dark ? '#0e0e10' : '#F2F3F5', overflow: 'hidden' }}>
      <div ref={boxRef} style={{ width: '100%', height: '100%' }} />
      {(err || (accuracy != null && accuracy > 50)) && <div style={{ position: 'absolute', top: 8, left: 12, right: 72, zIndex: 2, padding: '8px 12px', borderRadius: 10, fontSize: 12, fontWeight: 700, background: '#FFF4CE', color: '#333' }}>{err || `GPS accuracy ±${Math.round(accuracy!)}m`}</div>}
      <div style={{ position: 'absolute', right: 12, bottom: 220, zIndex: 500, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <button onClick={() => mapRef.current?.zoomIn()} style={{ width: 44, height: 44, borderRadius: '50%', background: '#fff', border: 'none', fontSize: 22, boxShadow: '0 4px 16px rgba(0,0,0,.15)' }}>+</button>
        <button onClick={() => mapRef.current?.zoomOut()} style={{ width: 44, height: 44, borderRadius: '50%', background: '#fff', border: 'none', fontSize: 22, boxShadow: '0 4px 16px rgba(0,0,0,.15)' }}>−</button>
        <button onClick={() => { if (posRef.current) mapRef.current?.easeTo({ center: posRef.current as any, zoom: 16, bearing: hasRoute ? bearingRef.current : 0, pitch: hasRoute ? 45 : 0, padding: padding() }) }} style={{ width: 44, height: 44, borderRadius: '50%', background: '#fff', border: 'none', fontSize: 18, boxShadow: '0 4px 16px rgba(0,0,0,.15)' }}>◎</button>
      </div>
    </div>
  )
}
export default DriverMapboxMap