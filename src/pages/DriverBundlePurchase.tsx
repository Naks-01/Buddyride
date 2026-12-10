import { useEffect, useState } from 'react'
import { supabase, type Profile } from '../lib/supabase'

// FIX: Blue Lite only - was orange #ff6b00, fought whole app Blue #0066FF
const BRAND = '#0066FF'
const BRAND_DARK = '#0052CC'
const SUPPORT_WA = '27641018991'

const CATEGORY_LABELS: Record<string, string> = {
  buddy_lite: 'Buddy Lite (2 seats)',
  buddy_plus: 'Buddy (4 seats) - POPULAR',
  buddy_max: 'Buddy XL (7 seats)',
}
const CATEGORY_SEATS: Record<string, number> = {
  buddy_lite: 2,
  buddy_plus: 4,
  buddy_max: 7,
}

// FIX: Order = Lite -> Buddy -> XL for every trips group
const CATEGORY_ORDER: Record<string, number> = {
  buddy_lite: 0,
  buddy_plus: 1,
  buddy_max: 2,
}

function PaystackLogo() {
  return (
    <span role="img" aria-label="Paystack" style={{ display: 'inline-flex', alignItems: 'center', gap: 7, color: '#011b33', fontWeight: 800, letterSpacing: '-.03em' }}>
      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="none">
        <path d="M2 4h16v3H2zM4 9h14v3H4zM2 14h12v3H2z" fill="#00c3f7" />
      </svg>
      <span>Paystack</span>
    </span>
  )
}

type Bundle = {
  id: number
  category: 'buddy_lite' | 'buddy_plus' | 'buddy_max'
  trips: number
  price: number
  validDays: number
}

export function DriverBundlePurchase({ profile, onBack }: { profile: Profile; onBack: () => void }) {
  const [credits, setCredits] = useState<number | null>(null)
  const [loadingCredits, setLoadingCredits] = useState(true)
  const [buying, setBuying] = useState<string | null>(null)
  const [msg, setMsg] = useState('')
  const [isError, setIsError] = useState(false)
  const [bundles, setBundles] = useState<Bundle[]>([])
  const [loadingBundles, setLoadingBundles] = useState(true)

  async function loadCredits() {
    setLoadingCredits(true)
    try {
      const { data, error } = await supabase
        .from('driver_bundles')
        .select('trips_remaining')
        .eq('driver_id', profile.id)
        .eq('status', 'active')
        .gt('trips_remaining', 0)
        // FIXED: Include NULL expiry - was .gt('expires_at', now) only, zeroed no-expiry bundles
        .or(`expires_at.gt.${new Date().toISOString()},expires_at.is.null`)
      if (error) throw error
      const total = (data as any[]).reduce((sum, b) => sum + Number(b.trips_remaining || 0), 0)
      setCredits(total)
    } catch (e: any) {
      console.warn('load bundles', e.message)
      setCredits(0)
    } finally {
      setLoadingCredits(false)
    }
  }

  async function loadBundles() {
    setLoadingBundles(true)
    try {
      const { data, error } = await supabase
        .from('bundle_prices')
        .select('*')
        .eq('is_active', true)
        .order('trips')
      if (error) throw error
      const allowedCategories = Object.keys(CATEGORY_LABELS)
      const mapped: Bundle[] = (data || [])
        .filter(row => allowedCategories.includes(row.category))
        .map(row => ({
          id: Number(row.id),
          category: row.category as Bundle['category'],
          trips: Number(row.trips),
          price: Number(row.price),
          validDays: Number(row.valid_days),
        }))
        .filter(bundle => Number.isSafeInteger(bundle.id) && bundle.id > 0 && bundle.trips > 0 && bundle.price > 0 && bundle.validDays > 0)
        // FIX: Sort by trips first, then Lite -> Buddy -> XL
        .sort((a, b) => {
          if (a.trips !== b.trips) return a.trips - b.trips
          return CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category]
        })
      setBundles(mapped)
    } catch (error) {
      setBundles([])
      setIsError(true)
      setMsg(error instanceof Error ? error.message : 'Could not load bundle prices')
    } finally {
      setLoadingBundles(false)
    }
  }

  useEffect(() => {
    // FIXED: Paystack return was ignored if URL was not exactly ?bundle_payment=verify&reference=...
    // Now: check search + hash, accept reference OR trxref, accept bundle_payment=verify OR bare reference.
    // This is why verify-bundle-payment logs were "No results found" - verify never ran.
    const getParams = () => {
      const search = new URLSearchParams(window.location.search)
      // SPA hash routing: #/driver/bundle?reference=...
      if (window.location.hash.includes('?')) {
        const hashQuery = window.location.hash.split('?')[1] || ''
        const hashParams = new URLSearchParams(hashQuery)
        hashParams.forEach((v, k) => { if (!search.has(k)) search.set(k, v) })
      }
      return search
    }
    const params = getParams()
    const reference = params.get('reference') || params.get('trxref') || params.get('trxref'.toUpperCase()) || ''
    const bundlePayment = params.get('bundle_payment')
    // Only verify if we actually came back from Paystack - reference starting with BR_ is ours
    const looksLikePaystackReturn = Boolean(reference && reference.startsWith('BR_'))
    const explicitVerify = bundlePayment === 'verify'
    if (!looksLikePaystackReturn && !explicitVerify) return
    if (!reference) return
    let active = true
    setMsg('Confirming your Paystack payment securely…')
    setIsError(false)
    // FIXED: Don't clean URL before verify - if component remounts we lose the reference. Clean AFTER success/fail.
    ;(async () => {
      try {
        const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string
        const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string
        const { data: { session } } = await supabase.auth.getSession()
        let lastError = ''
        let data: any = null
        // Retry 3 times - Paystack webhook / verify can be slow right after redirect
        for (let attempt = 0; attempt < 3; attempt++) {
          const res = await fetch(`${supabaseUrl}/functions/v1/verify-bundle-payment`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'apikey': anonKey, 'Authorization': `Bearer ${session?.access_token || anonKey}` },
            body: JSON.stringify({ reference })
          })
          data = await res.json().catch(() => ({}))
          if (data?.paid === true || data?.status === 'success') break
          lastError = data?.error || `Verify attempt ${attempt + 1} failed`
          if (attempt < 2) await new Promise(r => setTimeout(r, 2000))
        }
        if (!active) return
        // Clean URL now, after verify - so refresh doesn't re-verify
        const clean = new URL(window.location.href)
        clean.searchParams.delete('bundle_payment'); clean.searchParams.delete('reference'); clean.searchParams.delete('trxref')
        // Also clean hash query if present
        if (clean.hash.includes('?')) clean.hash = clean.hash.split('?')[0]
        window.history.replaceState({}, '', clean.toString())
        if (data?.paid !== true && data?.status !== 'success') {
          setIsError(true)
          setMsg(data?.error || lastError || 'Payment has not been confirmed. Your bundle has not been activated.')
          return
        }
        setMsg('Payment confirmed. Your bundle credits are now active.')
        await loadCredits()
      } catch (e: any) {
        if (!active) return
        setIsError(true)
        setMsg(e.message)
      }
    })()
    return () => { active = false }
  }, [profile.id])

  useEffect(() => { void loadCredits() }, [profile.id])
  useEffect(() => { void loadBundles() }, [])

  async function handleBuy(bundle: Bundle) {
    if (buying) return
    setBuying(String(bundle.id))
    setMsg('')
    setIsError(false)
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (!session?.access_token) throw new Error('Please login again - session expired')
      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string
      const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string
      const body = {
        bundle_id: bundle.id,
        category: bundle.category,
        bundle_name: CATEGORY_LABELS[bundle.category],
        seats: CATEGORY_SEATS[bundle.category],
        trips: bundle.trips,
      }
      if (import.meta.env.DEV) console.info('[bundle-checkout] sending request', body)
      const res = await fetch(`${supabaseUrl}/functions/v1/start-bundle-checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': anonKey, 'Authorization': `Bearer ${session.access_token}` },
        body: JSON.stringify(body)
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Paystack failed')
      if (!data?.authorization_url) throw new Error(data.error || 'Paystack checkout URL was not returned')
      window.location.assign(data.authorization_url)
    } catch (e: any) {
      setIsError(true)
      setMsg(`Could not start Paystack checkout: ${e.message || String(e)}`)
      setBuying(null)
    }
  }

  return (
    <main style={{ minHeight: '100dvh', background: '#f5f5f7', color: '#111827', padding: '20px 16px 32px', fontFamily: 'Inter, sans-serif' }}>
      <section style={{ maxWidth: 480, margin: '0 auto' }}>
        <button onClick={onBack} style={{ background: '#fff', border: '1px solid #E4E7EC', color: '#111827', padding: '8px 14px', borderRadius: 10, marginBottom: 12, fontWeight: 700, cursor: 'pointer' }}>← Back to Driver Home</button>

        <div style={{ background: BRAND, color: 'white', borderRadius: 16, padding: 20, marginBottom: 16 }}>
          <p style={{ margin: 0, fontSize: 12, fontWeight: 800, letterSpacing: '.08em', textTransform: 'uppercase', opacity: 0.9 }}>Bundle Model - You keep 100%</p>
          <h1 style={{ margin: '6px 0 0', fontSize: 26, fontWeight: 800 }}>Buy trips to Go Online</h1>
          <p style={{ margin: '8px 0 0', fontSize: 14, opacity: 0.9, lineHeight: 1.5 }}>
            Riders pay you directly in Cash or Card. Platform revenue comes from bundle purchases, not your trip fares.
          </p>
          <div style={{ marginTop: 14, background: 'rgba(255,255,255,.15)', borderRadius: 12, padding: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontWeight: 700 }}>Trips left:</span>
            <span style={{ fontWeight: 800, fontSize: 20 }}>{loadingCredits ? '...' : `${credits ?? 0} trips`}</span>
          </div>
          {credits === 0 && !loadingCredits && (
            <p style={{ margin: '10px 0 0', fontSize: 13, fontWeight: 700, background: '#FEF3C7', color: '#92400E', padding: '8px 10px', borderRadius: 8 }}>
              ⚠️ 0 trips = You cannot Go Online. Buy a bundle below.
            </p>
          )}
          <div style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ background: 'rgba(255,255,255,.2)', padding: '6px 10px', borderRadius: 99, fontSize: 12, fontWeight: 800 }}>💵 CASH + CARD</span>
            <span style={{ background: 'rgba(255,255,255,.2)', padding: '6px 10px', borderRadius: 99, fontSize: 12, fontWeight: 800 }}>🇿🇦 LIMPOPO OWN</span>
            <span style={{ background: 'rgba(255,255,255,.2)', padding: '6px 10px', borderRadius: 99, fontSize: 12, fontWeight: 800 }}>⏳ VALIDITY SHOWN PER BUNDLE</span>
          </div>
        </div>

        <div style={{ background: '#fff', border: '1px solid #E4E7EC', borderRadius: 16, padding: 14, marginBottom: 16 }}>
          <strong style={{ fontSize: 14 }}>How credits work:</strong>
          <ul style={{ margin: '8px 0 0', paddingLeft: 18, fontSize: 13, color: '#667085', lineHeight: 1.6 }}>
            <li><strong style={{ color: '#111827' }}>1 credit = Normal ride</strong> - Trips under 100km</li>
            <li><strong style={{ color: '#111827' }}>2 credits = Long distance</strong> - Trips of 100km or longer</li>
            <li>Rider pays YOU directly. No hidden fees.</li>
            <li><strong style={{ color: '#111827' }}>Each bundle expires after its listed validity period</strong> - use credits before expiry.</li>
          </ul>
        </div>

        {msg && (
          <div style={{ marginBottom: 12, padding: '10px 12px', borderRadius: 10, background: isError ? '#FEF3F2' : '#E6F0FF', color: isError ? '#B42318' : BRAND_DARK, fontSize: 13, border: `1px solid ${isError ? '#FECDCA' : '#B2CCFF'}` }}>
            {msg}
          </div>
        )}

        <strong style={{ fontSize: 14, display: 'block', marginBottom: 10 }}>Choose a trip bundle</strong>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, padding: '8px 10px', width: 'fit-content', background: '#fff', border: '1px solid #E4E7EC', borderRadius: 10 }}>
          <span style={{ fontSize: 12, color: '#667085' }}>Secure checkout with</span>
          <PaystackLogo />
        </div>
        {loadingBundles ? <p style={{ fontSize: 13, color: '#667085' }}>Loading active bundles...</p> : bundles.length === 0 ? <p style={{fontSize:13,color:'#B42318'}}>No active bundles are configured. Please contact BuddyRide support.</p> : (
        <div style={{ display: 'grid', gap: 12 }}>
          {bundles.map(bundle => {
            const isBuying = buying === String(bundle.id)
            return (
              <div key={bundle.id} style={{ padding: 16, borderRadius: 16, background: '#fff', border: bundle.category === 'buddy_plus' ? `2px solid ${BRAND}` : '1px solid #E4E7EC', boxShadow: bundle.category === 'buddy_plus' ? `0 0 0 4px rgba(0,102,255,.12)` : '0 5px 18px rgba(0,0,0,.08)', position: 'relative' }}>
                <strong style={{ fontSize: 16 }}>{CATEGORY_LABELS[bundle.category]}</strong>
                <div style={{ fontSize: 14, color: '#667085', marginTop: 6 }}>{bundle.trips} trips • {bundle.validDays} days • R{bundle.price}</div>
                <button
                  disabled={!!buying}
                  onClick={() => void handleBuy(bundle)}
                  style={{ marginTop: 12, width: '100%', padding: 14, borderRadius: 12, border: 0, background: bundle.category === 'buddy_plus' ? BRAND : '#111827', color: 'white', fontWeight: 800, fontSize: 15, cursor: buying ? 'not-allowed' : 'pointer', opacity: buying ? 0.6 : 1 }}
                >
                  {isBuying ? 'Processing...' : 'Pay with Paystack / Card'}
                </button>
              </div>
            )
          })}
        </div>
        )}

        <div style={{ marginTop: 20, padding: 14, borderRadius: 12, background: '#fff', border: '1px solid #E4E7EC' }}>
          <strong style={{ fontSize: 13 }}>Need help?</strong>
          <p style={{ margin: '6px 0 0', fontSize: 12, color: '#667085' }}>
            After payment trips are added instantly. Secure Paystack checkout - Card / EFT. WhatsApp Support: <a href={`https://wa.me/${SUPPORT_WA}`} target="_blank" rel="noreferrer" style={{ color: BRAND_DARK, fontWeight: 700 }}>064 101 8991</a>
          </p>
        </div>
      </section>
    </main>
  )
}

export default DriverBundlePurchase