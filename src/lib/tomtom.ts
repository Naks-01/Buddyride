// src/lib/tomtom.ts - FINAL - ANTI-SPIKE - GPS 9 Marmer Street
import { OpenLocationCode } from 'open-location-code'
const KEY = import.meta.env.VITE_TOMTOM_API_KEY as string
const olc = new OpenLocationCode()

export function getPlusCodeFromCoords(lat:number,lng:number){return olc.encode(lat,lng,10)}
export function decodePlusCode(code:string){
  try{
    const clean=code.trim().toUpperCase().replace(/\s/g,'')
    const match=clean.match(/([23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3})/)
    if(!match) return null
    const d=olc.decode(match[1])
    return{lat:d.latitudeCenter,lng:d.longitudeCenter,code:match[1]}
  }catch{return null}
}
function isKeyOk(){return !(!KEY||KEY==='undefined'||KEY.length<10)}
const reverseCache=new Map<string,string>()
const searchCache=new Map<string,any[]>()
const routeCache=new Map<string,{at:number,data:any}>()
const nearestCache=new Map<string,string|null>()

const DAILY_LIMITS = { search: 800, reverse: 300, route: 300 }

function loadCounts(){
  try{
    const raw = localStorage.getItem('tomtom_counts')
    if(!raw) return { search: 0, reverse: 0, route: 0, day: new Date().toDateString() }
    const p = JSON.parse(raw)
    if(p.day !== new Date().toDateString()) return { search: 0, reverse: 0, route: 0, day: new Date().toDateString() }
    return p
  }catch{ return { search: 0, reverse: 0, route: 0, day: new Date().toDateString() } }
}
const counts = loadCounts()
function saveCounts(){ try{ localStorage.setItem('tomtom_counts', JSON.stringify(counts)) }catch{} }
function canCall(kind: 'search'|'reverse'|'route'): boolean {
  const today = new Date().toDateString()
  if (counts.day !== today) { counts.day = today; counts.search = 0; counts.reverse = 0; counts.route = 0 }
  if (counts[kind] >= DAILY_LIMITS[kind]) return false
  counts[kind]++
  saveCounts()
  return true
}
let lastSearchAt = 0
let lastReverseAt = 0
let lastRouteAt = 0
async function throttle(kind: 'search'|'reverse'|'route') {
  const now = Date.now()
  const last = kind === 'search' ? lastSearchAt : kind === 'reverse' ? lastReverseAt : lastRouteAt
  const wait = 600 - (now - last)
  if (wait > 0) await new Promise(r => setTimeout(r, wait))
  if (kind === 'search') lastSearchAt = Date.now()
  else if (kind === 'reverse') lastReverseAt = Date.now()
  else lastRouteAt = Date.now()
}
const inflight = new Map<string, Promise<any>>()

async function getNearestNumber(coords:[number,number],street:string):Promise<string|null>{
  try{
    if(!street||!isKeyOk()) return null
    const lng = coords[0]
    const lat = coords[1]
    if(!Number.isFinite(lat) || !Number.isFinite(lng)) return null
    const ck = `${street.toLowerCase()}|${lng.toFixed(4)},${lat.toFixed(4)}`
    if(nearestCache.has(ck)) return nearestCache.get(ck)!
    if(!canCall('search')) return null
    await throttle('search')
    const r=await fetch(`https://api.tomtom.com/search/2/fuzzySearch/${encodeURIComponent(street)}.json?key=${KEY}&countrySet=ZA&lat=${lat}&lon=${lng}&radius=300&limit=15&idxSet=Addr`)
    if(!r.ok){ nearestCache.set(ck,null); return null }
    const data=await r.json()
    let best=null,bd=Infinity
    for(const x of data.results||[]){
      const n=x.address?.streetNumber
      if(!n) continue
      const d=Math.hypot(x.position.lat-lat,x.position.lon-lng)
      if(d<bd){bd=d;best=n}
    }
    const out = bd<0.0015?best:null
    nearestCache.set(ck,out)
    if(nearestCache.size>200){ const k=nearestCache.keys().next().value; if(k) nearestCache.delete(k) }
    return out
  }catch{return null}
}

export async function reverseTomTom(coords:[number,number]):Promise<string>{
  const lng = coords?.[0]
  const lat = coords?.[1]
  if(!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
    const safeLat = Number.isFinite(lat) && lat !== 0 ? lat : -23.9045
    const safeLng = Number.isFinite(lng) && lng !== 0 ? lng : 29.4689
    return getPlusCodeFromCoords(safeLat, safeLng)
  }
  if(lat < -35 || lat > -22 || lng < 16 || lng > 33) {
    return getPlusCodeFromCoords(lat, lng)
  }
  const plus=getPlusCodeFromCoords(lat,lng)
  const key=`${lng.toFixed(5)},${lat.toFixed(5)}`
  if(reverseCache.has(key)) return reverseCache.get(key)!
  if(!isKeyOk()) { reverseCache.set(key,plus); return plus }
  if(!canCall('reverse')) { reverseCache.set(key,plus); return plus }
  try{
    await throttle('reverse')
    const res=await fetch(`https://api.tomtom.com/search/2/reverseGeocode/${lat},${lng}.json?key=${KEY}&entityType=Address`)
    if(res.ok){
      const a=(await res.json()).addresses?.[0]?.address
      if(a){
        const street=a.streetName||a.street||''
        let num=a.streetNumber||''
        if(street&&!num){
          const near=await getNearestNumber(coords,street)
          if(near) num=near
        }
        if(street){
          const out=num?`${num} ${street}`:street
          reverseCache.set(key,out)
          return out
        }
      }
    }
  }catch{}
  reverseCache.set(key,plus)
  return plus
}

let lastSearchController: AbortController | null = null
export async function geocodeTomTom(q:string,bias?:[number,number]){
  if(!q||q.trim().length<3) return[]
  const qq=q.trim()
  const ck=qq.toLowerCase()
  if(searchCache.has(ck)) return searchCache.get(ck)!
  const plus=decodePlusCode(qq)
  if(plus){
    const o=[{id:`plus_${plus.code}`,center:[plus.lng,plus.lat] as any,text:`📍 ${plus.code}`,place_name:`${plus.code}`,geometry:{coordinates:[plus.lng,plus.lat]}}]
    searchCache.set(ck,o);return o
  }
  if(!isKeyOk()) return[]
  if(!canCall('search')) return[]
  if(inflight.has(ck)) return inflight.get(ck)!
  try{ lastSearchController?.abort() }catch{}
  const controller = new AbortController()
  lastSearchController = controller
  const p = (async () => {
    try{
      await throttle('search')
      if(controller.signal.aborted) return []
      const locationBias=bias&&bias.every(value=>Number.isFinite(value))?`&lat=${bias[1]}&lon=${bias[0]}&radius=50000`:''
      const r=await fetch(`https://api.tomtom.com/search/2/fuzzySearch/${encodeURIComponent(qq)}.json?key=${KEY}&countrySet=ZA${locationBias}&limit=10&idxSet=POI,Addr,Geo`, { signal: controller.signal })
      if(r.ok){
        const d=await r.json()
        const res=(d.results||[]).map((x:any)=>({id:`tomtom_${x.id}`,center:[x.position.lon,x.position.lat] as any,text:x.poi?.name||x.address.freeformAddress.split(',')[0],place_name:x.poi?.name?`${x.poi.name}, ${x.address.freeformAddress}`:x.address.freeformAddress,geometry:{coordinates:[x.position.lon,x.position.lat]}}))
        searchCache.set(ck,res.slice(0,10))
        if(searchCache.size>200){ const k=searchCache.keys().next().value; if(k) searchCache.delete(k) }
        return res.slice(0,10)
      }
    }catch(e:any){
      if(e?.name==='AbortError') return []
    }
    searchCache.set(ck,[])
    return []
  })()
  inflight.set(ck, p)
  p.finally(() => inflight.delete(ck))
  return p
}

function parseGuidance(route:any, pts:[number,number][]){
  const steps:any[] = []
  try{
    const guidance = route.guidance?.instructions || []
    for(const ins of guidance){
      const loc = ins.point || ins.maneuver?.point
      let location: [number,number] | undefined
      if(loc && Number.isFinite(loc.longitude) && Number.isFinite(loc.latitude)) location = [loc.longitude, loc.latitude]
      steps.push({
        maneuver: {
          instruction: ins.message || ins.maneuver || ins.combinedMessage || 'Continue',
          maneuver: ins.maneuver || '',
          location,
        },
        instruction: ins.message || ins.combinedMessage || ins.maneuver || 'Continue',
        distance: ins.routeOffsetInMeters ?? 0,
      })
    }
    if(!steps.length && Array.isArray(route.legs)){
      for(const leg of route.legs){
        for(const ins of leg.guidance?.instructions || []){
          steps.push({
            maneuver: { instruction: ins.message || ins.maneuver || 'Continue', maneuver: ins.maneuver || '', location: ins.point ? [ins.point.longitude, ins.point.latitude] : undefined },
            instruction: ins.message || ins.maneuver || 'Continue',
          })
        }
      }
    }
  }catch{}
  return steps
}

// FIX: Never throw for route - always return a drawable route, even if TomTom fails / limit hits.
// Old code threw, caller got no route, map drew nothing and looked like "polyline not working".
function fallbackRoute(from:[number,number],to:[number,number]){
  const distM = Math.hypot((to[0]-from[0])*98000, (to[1]-from[1])*111000)
  return {
    geometry: { type: 'LineString', coordinates: [from, to] as [number,number][] },
    distance: distM,
    distanceKm: distM/1000,
    duration: distM/11.11, // ~40km/h fallback
    durationMin: (distM/11.11)/60,
    legs: [],
    steps: [],
    route: null as any,
    fallback: true,
  }
}

export async function getTomTomRoute(from:[number,number],to:[number,number]){
  if(!from || !to || !from.every(Number.isFinite) || !to.every(Number.isFinite) || (from[0]===0 && from[1]===0) || (to[0]===0 && to[1]===0)){
    throw new Error('Invalid route coords - GPS not ready yet')
  }
  const fromLat = from[1], fromLng = from[0]
  const toLat = to[1], toLng = to[0]
  if(Math.abs(fromLat) > 90 || Math.abs(toLat) > 90 || Math.abs(fromLng) > 180 || Math.abs(toLng) > 180){
    throw new Error(`Coords swapped? from=${from} to=${to}`)
  }
  // FIX: Key was toFixed(4) - ~11m buckets, different streets collided. Use 5 decimals.
  const routeKey = `${from[0].toFixed(5)},${from[1].toFixed(5)}>${to[0].toFixed(5)},${to[1].toFixed(5)}`
  const hit = routeCache.get(routeKey)
  if(hit && Date.now() - hit.at < 10*60*1000) return hit.data
  if(hit) routeCache.delete(routeKey)
  if(inflight.has('route_'+routeKey)) return inflight.get('route_'+routeKey)!
  if(!isKeyOk()) return fallbackRoute(from, to)
  if(!canCall('route')) { console.warn('[TomTom] daily route limit, using fallback straight line'); return fallbackRoute(from, to) }
  const p = (async () => {
    try {
      await throttle('route')
      const url=`https://api.tomtom.com/routing/1/calculateRoute/${fromLat},${fromLng}:${toLat},${toLng}/json?key=${KEY}&routeType=fastest&traffic=true&travelMode=car&instructionsType=text`
      const r=await fetch(url)
      if(!r.ok){
        let detail = ''
        try{ const j = await r.json(); detail = j?.detailedError?.message || j?.error?.description || JSON.stringify(j).slice(0,300) }catch{ try{ detail = (await r.text()).slice(0,300) }catch{} }
        console.error('TomTom route failed', r.status, url, detail)
        return fallbackRoute(from, to)
      }
      const data=await r.json();const route=data.routes?.[0];if(!route) return fallbackRoute(from, to)
      let pts: [number, number][] = []
      for (const leg of route.legs || []) {
        const legPts = (leg?.points || []).map((p:any)=>[p.longitude, p.latitude] as [number, number])
        if (pts.length && legPts.length && pts[pts.length-1][0] === legPts[0][0] && pts[pts.length-1][1] === legPts[0][1]) legPts.shift()
        pts.push(...legPts)
      }
      if (pts.length < 2) pts = [from, to]
      const steps = parseGuidance(route, pts)
      // FIX: summary can be missing on some TomTom responses - was crashing with cannot read lengthInMeters
      const lenM = route.summary?.lengthInMeters ?? Math.hypot((to[0]-from[0])*98000, (to[1]-from[1])*111000)
      const timeS = route.summary?.travelTimeInSeconds ?? (lenM/11.11)
      const out={geometry:{type:'LineString',coordinates:pts},distance:lenM,distanceKm:lenM/1000,duration:timeS,durationMin:timeS/60,legs:route.legs||[],steps,route,fallback:false}
      routeCache.set(routeKey,{at:Date.now(),data:out})
      if(routeCache.size>100){ const k=routeCache.keys().next().value; if(k) routeCache.delete(k) }
      return out
    } catch (e) {
      console.warn('[TomTom] route error, fallback', e)
      return fallbackRoute(from, to)
    }
  })()
  inflight.set('route_'+routeKey, p)
  p.finally(()=> inflight.delete('route_'+routeKey))
  return p
}
export const reverseGeocode=reverseTomTom
export const searchTomTom=geocodeTomTom