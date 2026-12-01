import { useEffect, useRef, useState } from 'react'
import * as maplibregl from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'

type Props = {
  center?: [number, number] | null
  driverLocation?: [number, number]
  route?: any
  bearing?: number
  speedKmh?: number
  isNavigating?: boolean
  followDriver?: boolean
  theme?: string
  onMapMove?: () => void
  bottomOffset?: number
}

function isWebGLAvailable() {
  try {
    const canvas = document.createElement('canvas')
    return !!(canvas.getContext('webgl2') || canvas.getContext('webgl') || canvas.getContext('experimental-webgl'))
  } catch { return false }
}

function parseRoute(route: any): [number, number][] {
  if (!route) return []
  try {
    if (route.routes?.[0]?.legs) {
      const pts: [number, number][] = []
      for (const leg of route.routes[0].legs) for (const p of leg.points || []) if (p.latitude !== undefined) pts.push([p.longitude, p.latitude])
      if (pts.length >= 2) return pts
    }
    let coords: any = route.geometry?.coordinates || route.coordinates || route.features?.[0]?.geometry?.coordinates
    if (Array.isArray(coords?.[0]) && typeof coords[0][0] === 'number') return coords as [number, number][]
    if (Array.isArray(coords?.[0]?.[0])) return coords[0] as [number, number][]
    if (Array.isArray(route.points)) return route.points.map((p: any) => [p.longitude ?? p.lng, p.latitude ?? p.lat] as [number, number])
    if (Array.isArray(route) && route[0]?.latitude !== undefined) return route.map((p: any) => [p.longitude, p.latitude] as [number, number])
  } catch {}
  return []
}

function lerpAngle(a: number, b: number, t: number) {
  let diff = (b - a) % 360
  if (diff > 180) diff -= 360
  if (diff < -180) diff += 360
  return a + diff * t
}

function isValidLocation(location?: [number, number] | null): location is [number, number] {
  return Boolean(location && Number.isFinite(location[0]) && Number.isFinite(location[1])
    && location[0] >= -180 && location[0] <= 180 && location[1] >= -90 && location[1] <= 90
    && (location[0] !== 0 || location[1] !== 0))
}

function getMapStyle(theme: string | undefined) {
  const isDark = theme === 'dark'
  const tomtomKey = import.meta.env.VITE_TOMTOM_API_KEY as string | undefined
  if (tomtomKey) {
    const tomtomStyle = isDark ? 'night' : 'main'
    return {
      version: 8,
      sources: {
        tomtom: {
          type: 'raster',
          tiles: [`https://api.tomtom.com/map/1/tile/basic/${tomtomStyle}/{z}/{x}/{y}.png?key=${tomtomKey}`],
          tileSize: 256,
          attribution: '© TomTom © OpenStreetMap',
          maxzoom: 19,
        },
      },
      layers: [{ id: 'tomtom', type: 'raster', source: 'tomtom' }],
    } as any
  }
  return {
    version: 8,
    sources: {
      osm: {
        type: 'raster',
        tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
        tileSize: 256,
        attribution: '© OpenStreetMap',
        maxzoom: 19,
      },
    },
    layers: [{ id: 'osm', type: 'raster', source: 'osm' }],
  } as any
}

function drawRoute(map: maplibregl.Map, route: any, isDark: boolean) {
  const routeId = 'buddy-route'
  const outlineId = 'buddy-route-outline'
  const remove = () => {
    try {
      if (map.getLayer(routeId)) map.removeLayer(routeId)
      if (map.getLayer(outlineId)) map.removeLayer(outlineId)
      if (map.getSource(routeId)) map.removeSource(routeId)
      if (map.getSource(outlineId)) map.removeSource(outlineId)
    } catch {}
  }
  if (!route) { remove(); return }
  const coords = parseRoute(route)
  if (coords.length < 2) { remove(); return }
  const geo = { type: 'Feature', geometry: { type: 'LineString', coordinates: coords } } as any
  try {
    if (map.getSource(routeId)) {
      ;(map.getSource(routeId) as any).setData(geo)
      ;(map.getSource(outlineId) as any).setData(geo)
      return
    }
    map.addSource(outlineId, { type: 'geojson', data: geo })
    map.addSource(routeId, { type: 'geojson', data: geo })
    map.addLayer({ id: outlineId, type: 'line', source: outlineId, paint: { 'line-color': isDark ? '#0e0e10' : 'white', 'line-width': 10 } })
    map.addLayer({ id: routeId, type: 'line', source: routeId, paint: { 'line-color': '#0066FF', 'line-width': 6 } })
  } catch {}
}

export function DriverTomTomMap({ center, driverLocation, route, bearing = 0, followDriver = true, onMapMove, theme = 'light', bottomOffset = 0 }: Props) {
  const [mapFailed, setMapFailed] = useState(false)
  const [mapFallbackReason, setMapFallbackReason] = useState('')
  const mapRef = useRef<maplibregl.Map | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const markerRef = useRef<maplibregl.Marker | null>(null)
  const markerElRef = useRef<HTMLDivElement | null>(null)
  const followRef = useRef(followDriver)
  const onMapMoveRef = useRef(onMapMove)
  const animRef = useRef<number | null>(null)
  const currentPos = useRef<[number, number] | null>(null)
  const currentBearing = useRef(0)
  const routeRef = useRef(route)
  const isDark = theme === 'dark'

  useEffect(() => { followRef.current = followDriver }, [followDriver])
  useEffect(() => { onMapMoveRef.current = onMapMove }, [onMapMove])
  useEffect(() => { routeRef.current = route }, [route])

  function getPadding() {
    return { top: 56, bottom: bottomOffset, left: 0, right: 0 }
  }

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return
    if (!isWebGLAvailable()) {
      setMapFallbackReason('Maps are unavailable on this device. Enable hardware acceleration or update Chrome.')
      setMapFailed(true)
      return
    }
    try {
      const safeCenter = isValidLocation(driverLocation) ? driverLocation
        : isValidLocation(center) ? center
          : isValidLocation(currentPos.current) ? currentPos.current : null
      if (!safeCenter) {
        setMapFallbackReason('Waiting for a valid GPS location. The map will appear when location is available.')
        setMapFailed(true)
        return
      }
      setMapFailed(false)
      setMapFallbackReason('')
      const map = new maplibregl.Map({
        container: containerRef.current,
        style: getMapStyle(theme),
        center: [safeCenter[0], safeCenter[1]],
        zoom: 16.5,
        attributionControl: false,
      })
      mapRef.current = map
      map.setPadding(getPadding())
      map.on('error', () => setMapFailed(true))
      map.on('movestart', (e: any) => { if (e.originalEvent) onMapMoveRef.current?.() })
      return () => { if (animRef.current) cancelAnimationFrame(animRef.current); try { map.remove() } catch {}; mapRef.current = null }
    } catch (e) {
      console.warn('Map failed, showing fallback', e)
      setMapFailed(true)
    }
  }, [Boolean(isValidLocation(driverLocation)), Boolean(isValidLocation(center))])

  useEffect(() => {
    if (!mapFailed) return
    if (animRef.current !== null) cancelAnimationFrame(animRef.current)
    animRef.current = null
    markerRef.current?.remove()
    markerRef.current = null
    markerElRef.current = null
    try { mapRef.current?.remove() } catch {}
    mapRef.current = null
  }, [mapFailed])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    try {
      map.setPadding(getPadding())
      if (currentPos.current && followRef.current) {
        map.easeTo({ center: currentPos.current, padding: getPadding(), duration: 300 })
      }
    } catch {}
  }, [bottomOffset])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    try {
      const centerNow = map.getCenter()
      const zoomNow = map.getZoom()
      const bearingNow = map.getBearing()
      map.setStyle(getMapStyle(theme))
      map.once('style.load', () => {
        map.setPadding(getPadding())
        map.jumpTo({ center: [centerNow.lng, centerNow.lat], zoom: zoomNow, bearing: bearingNow, padding: getPadding() })
        drawRoute(map, routeRef.current, theme === 'dark')
        if (markerRef.current && currentPos.current) {
          markerRef.current.addTo(map)
        }
      })
    } catch {}
  }, [theme])

  useEffect(() => {
    const map = mapRef.current
    if (!map || !isValidLocation(driverLocation)) return
    const lngLat: [number, number] = [driverLocation[0], driverLocation[1]]
    if (lngLat[0] === 0 || lngLat[1] === 0) return
    if (!markerRef.current) {
      const el = document.createElement('div')
      el.style.width = '48px'; el.style.height = '48px'; el.style.background = '#0066FF'; el.style.borderRadius = '14px'; el.style.border = '3px solid white'; el.style.boxShadow = '0 6px 20px rgba(0,0,0,0.4)'; el.style.display = 'grid'; el.style.placeItems = 'center'; el.style.transform = `rotate(${bearing}deg)`
      const arrow = document.createElement('div')
      arrow.textContent = '▲'
      arrow.style.color = 'white'
      arrow.style.fontSize = '22px'
      el.appendChild(arrow)
      markerElRef.current = el
      currentPos.current = lngLat; currentBearing.current = bearing
      markerRef.current = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat(lngLat).addTo(map)
      map.easeTo({ center: lngLat, padding: getPadding(), duration: 500 })
      return
    }
    const start = currentPos.current || lngLat
    const startB = currentBearing.current
    const startTime = performance.now()
    if (animRef.current) cancelAnimationFrame(animRef.current)
    const animate = (now: number) => {
      const t = Math.min((now - startTime) / 600, 1)
      const eased = 1 - Math.pow(1 - t, 3)
      const lng = start[0] + (lngLat[0] - start[0]) * eased
      const lat = start[1] + (lngLat[1] - start[1]) * eased
      const b = lerpAngle(startB, bearing, eased)
      currentPos.current = [lng, lat]; currentBearing.current = b
      markerRef.current?.setLngLat([lng, lat])
      if (markerElRef.current) markerElRef.current.style.transform = `rotate(${b}deg)`
      if (followRef.current) { try { map.jumpTo({ center: [lng, lat], padding: getPadding() }) } catch {} }
      if (t < 1) animRef.current = requestAnimationFrame(animate)
    }
    animRef.current = requestAnimationFrame(animate)
  }, [driverLocation, bearing])

  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const draw = () => drawRoute(map, route, isDark)
    try { if (map.isStyleLoaded()) draw(); else map.once('load', draw) } catch {}
  }, [route, isDark])

  if (mapFailed) {
    return (
      <div style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, width: '100%', background: isDark ? '#0e0e10' : '#F8F9FA', display: 'grid', placeItems: 'center', padding: 20, textAlign: 'center' }}>
        <div>
          <div style={{ fontSize: 48 }}>📍</div>
          <h3 style={{ fontWeight: 800, margin: '10px 0 6px' }}>Map unavailable</h3>
          <p style={{ opacity: 0.7, fontSize: 14 }}>{mapFallbackReason || 'You can still accept trips and buy bundles below.'}</p>
          {driverLocation && <p style={{ fontSize: 13, marginTop: 10 }}>Your location: {driverLocation[1].toFixed(4)}, {driverLocation[0].toFixed(4)}</p>}
        </div>
      </div>
    )
  }

  return (
    <div style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, width: '100%', background: isDark ? '#0e0e10' : '#F8F9FA', overflow: 'hidden' }}>
      <div ref={containerRef} style={{ width: '100%', height: '100%' }} />
      <div style={{ position: 'absolute', top: 80, right: 12, zIndex: 500, display: 'flex', flexDirection: 'column', gap: 8 }}>
        <button onClick={() => mapRef.current?.zoomIn()} style={{ width: 44, height: 44, borderRadius: 12, background: isDark ? '#1c1c1e' : '#ffffff', color: isDark ? 'white' : '#111111', border: `1px solid ${isDark ? '#333' : '#ddd'}`, fontSize: 22, fontWeight: 900, display: 'grid', placeItems: 'center', boxShadow: '0 4px 16px rgba(0,0,0,.14)' }}>+</button>
        <button onClick={() => mapRef.current?.zoomOut()} style={{ width: 44, height: 44, borderRadius: 12, background: isDark ? '#1c1c1e' : '#ffffff', color: isDark ? 'white' : '#111111', border: `1px solid ${isDark ? '#333' : '#ddd'}`, fontSize: 22, fontWeight: 900, display: 'grid', placeItems: 'center', boxShadow: '0 4px 16px rgba(0,0,0,.14)' }}>−</button>
      </div>
    </div>
  )
}