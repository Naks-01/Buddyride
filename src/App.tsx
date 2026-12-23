import React, { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Capacitor } from '@capacitor/core';
import { supabase, type Profile, type Role } from './lib/supabase'
import { getProfile, signUp as createAccount, sendSmsOtp, verifySmsOtp, ADMIN_EMAIL } from './lib/auth'
import LandingPage from './pages/LandingPage'
import { DriverDashboardGuard } from './pages/DriverDashboardGuard'
import { getDriverEntryPath } from './lib/driverRouting.mjs'
import TermsPage from './pages/TermsPage'
import PrivacyPage from './pages/PrivacyPage'

const BLUE = '#0066FF'
const BLUE_DARK = '#0052CC'
const BLUE_LIGHT = '#E6F0FF'

const DriverHome = lazy(() => import('./pages/DriverHome').then(module => ({ default: module.DriverHome })))
const DriverNavigationView = lazy<React.ComponentType<any>>(() => import('./pages/DriverNavigationView').then(module => ({ default: (module as any).DriverNavigationView || (module as any).default })))
const PassengerHome = lazy(() => import('./pages/PassengerHome').then(module => ({ default: module.PassengerHome })))
const DriverBundlePurchase = lazy(() => import('./pages/DriverBundlePurchase').then(module => ({ default: module.DriverBundlePurchase })))
const AdminHome = lazy(() => import('./pages/AdminHome').then(module => ({ default: module.AdminHome })))
const DriverDocuments = lazy(() => import('./pages/DriverDocuments').then(module => ({ default: module.DriverDocuments })))
const AdminDocuments = lazy(() => import('./pages/AdminDocuments').then(module => ({ default: module.AdminDocuments })))
const AdminDashboard = lazy(() => import('./pages/AdminDashboard').then(module => ({ default: module.AdminDashboard })))
const AdminRides = lazy(() => import('./pages/AdminRides').then(module => ({ default: module.AdminRides })))
const AdminPassengers = lazy(() => import('./pages/AdminPassengers').then(module => ({ default: module.AdminPassengers })))
const AdminFinance = lazy(() => import('./pages/AdminFinance').then(module => ({ default: module.AdminFinance })))
const AdminSupport = lazy(() => import('./pages/AdminSupport').then(module => ({ default: module.AdminSupport })))
const AdminZones = lazy(() => import('./pages/AdminZones').then(module => ({ default: module.AdminZones })))
const AdminSettings = lazy(() => import('./pages/AdminSettings').then(module => ({ default: module.AdminSettings })))
const DriverOnboarding = lazy(() => import('./pages/DriverOnboarding').then(module => ({ default: module.DriverOnboarding })))
const DriverPendingPage = lazy(() => import('./pages/DriverPendingPage').then(module => ({ default: module.DriverPendingPage })))
const pageLoading = <main className="splash splash-intro">Loading BuddyRide…</main>

const logoCandidates = ['/buddyride-logo.jpg', '/buddyride-logo-main.jpg', '/buddyridelogo.jpg']

function isValidSAPhone(p: string) {
  const d = p.replace(/\D/g, '')
  if (d.startsWith('27') && d.length === 11) return true
  if (d.startsWith('0') && d.length === 10) return true
  return false
}

// FIX 4: Normalize 082... -> +2782... for SMS providers
function normalizeSAPhone(p: string) {
  const d = p.replace(/\D/g, '')
  if (d.startsWith('27') && d.length === 11) return '+' + d
  if (d.startsWith('0') && d.length === 10) return '+27' + d.slice(1)
  return p.trim()
}

class ErrorBoundary extends React.Component<{ children: React.ReactNode }, { hasError: boolean }> {
  state = { hasError: false }
  static getDerivedStateFromError() { return { hasError: true } }
  componentDidCatch(e: any) { console.error('BuddyRide crash:', e) }
  render() {
    if (this.state.hasError) {
      return <main className="auth-page" style={{ background: '#f5f5f7' }}><section className="auth-card" style={{ background: '#fff', textAlign: 'center' }}><h1>Something went wrong</h1><p>Please reload the app and try again.</p><button className="primary" style={{ background: BLUE }} onClick={() => window.location.reload()}>Reload App</button></section></main>
    }
    return this.props.children
  }
}

function Brand({ compact = false }: { compact?: boolean }) {
  const [index, setIndex] = useState(0)
  const [failed, setFailed] = useState(false)
  if (failed) return <div className={'brand ' + (compact ? 'brand-compact' : '')}><div><strong>BuddyRide</strong><span>Limpopo eHailing</span></div></div>
  return <div className={'brand ' + (compact ? 'brand-compact' : '')}>
    <img src={logoCandidates[index]} onError={() => { if (index < logoCandidates.length - 1) setIndex((i: number) => i + 1); else setFailed(true) }} alt="BuddyRide logo" />
    <div><strong>BuddyRide</strong><span>Limpopo eHailing</span></div>
  </div>
}

function driverScreenFor(status: string | null | undefined, path: string): 'onboarding' | 'pending' | 'home' | 'bundle' {
  const p = String(path || '/').replace(/\/+$/, '') || '/'
  const v = String(status || '').toLowerCase().trim()
  if (p === '/driver/bundle' || p === '/driver/bundles' || p === '/driver/buy-bundle') return 'bundle'
  if (p.startsWith('/driver/navigation/')) return 'home'
  if (p === '/driver/pending') return 'pending'
  if (v === '' || v === 'not_started' || v === 'rejected') return 'onboarding'
  if (v === 'identity_complete') return 'pending'
  if (['pending', 'pending_verification', 'submitted', 'under_review', 'in_review', 'review'].includes(v)) return 'pending'
  if (['verified','approved','active','verified_driver'].includes(v)) return 'home'
  if (p === '/driver/onboarding') return 'onboarding'
  return 'home'
}

export default function App() {
  const [profile, setProfile] = useState<Profile | null>(null)
  const [loading, setLoading] = useState(true)
  const [splashVisible, setSplashVisible] = useState(true)
  const [role, setRole] = useState<Exclude<Role, 'admin'> | null>(null)
  const [mode, setMode] = useState<'login' | 'signup'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [fullName, setFullName] = useState('')
  const [phone, setPhone] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [page, setPage] = useState<'home' | 'landing' | 'driver-docs' | 'admin-docs' | 'admin-documents' | 'admin-dashboard' | 'admin-rides' | 'admin-passengers' | 'admin-finance' | 'admin-support' | 'admin-zones' | 'admin-settings'>('landing')
  const [showLanding, setShowLanding] = useState(true)
  const [verifiedAdminUserId, setVerifiedAdminUserId] = useState<string | null>(null)
  const [checkedAdminUserId, setCheckedAdminUserId] = useState<string | null>(null)
  const [adminToast, setAdminToast] = useState('')
  const [driverPath, setDriverPath] = useState(window.location.pathname)
  const [currentPath, setCurrentPath] = useState(window.location.pathname)
  const [selectedDriverId, setSelectedDriverId] = useState<string | null>(null)
  const [otpStep, setOtpStep] = useState<'details' | 'otp'>('details')
  const [otpCode, setOtpCode] = useState('')
  const [otpSent, setOtpSent] = useState(false)
  const [passwordRecovery, setPasswordRecovery] = useState(false)
  const loadingProfileRef = useRef(false)
  const lastLoadedUserRef = useRef<string | null>(null)
  const loadProfilePromiseRef = useRef<Promise<void> | null>(null)
  const appBg = '#f5f5f7'
  const appCard = '#ffffff'
  const appText = '#111827'
  const appMuted = '#6b7280'
  const appBorder = '#e5e7eb'
  const appInputBg = '#ffffff'

  const navigateDriverPath = useCallback((path: string, replace = false) => {
    if (replace) window.history.replaceState(null, '', path)
    else window.history.pushState(null, '', path)
    setDriverPath(path)
    setCurrentPath(path)
  }, [])

  const isAdminEmailCheck = ADMIN_EMAIL !== '' && profile?.email?.trim().toLowerCase() === ADMIN_EMAIL
  const shouldVerifyAdminAccess = Boolean(profile && profile.role === 'admin' && isAdminEmailCheck)
  const hasAdminAccess = Boolean(profile && profile.role === 'admin' && isAdminEmailCheck && verifiedAdminUserId === profile.id)

  const loadProfile = useCallback(async (userId: string, userEmail: string | null, preferredRole?: Role, fullNameValue?: string, phoneValue?: string) => {
    // FIX 3: If already loading same user, return SAME promise instead of dropping call
    if (loadingProfileRef.current && lastLoadedUserRef.current === userId && loadProfilePromiseRef.current) {
      return loadProfilePromiseRef.current
    }
    loadingProfileRef.current = true
    lastLoadedUserRef.current = userId
    setLoading(true)
    const promise = (async () => {
    try {
      let result = await getProfile(userId)
      const emailLower = userEmail?.toLowerCase().trim() || null
      const isAdminUser = ADMIN_EMAIL !== '' && emailLower === ADMIN_EMAIL
      if (isAdminUser) {
        if (!result || result.role !== 'admin') {
          throw new Error('This account is not provisioned as a BuddyRide administrator. Ask the platform owner to grant admin access securely.')
        }
        setProfile(result)
        setVerifiedAdminUserId(result.id)
        setCheckedAdminUserId(result.id)
        setShowLanding(false)
        setLoading(false)
        return
      }
      const pending = localStorage.getItem('buddyride_pending_role') as Role | null
      const windowRole = (window as any).__buddyride_role as Role | undefined
      let intendedRole: Role = 'passenger'
      if (preferredRole === 'driver' || preferredRole === 'passenger') intendedRole = preferredRole
      else if (pending === 'driver' || pending === 'passenger') intendedRole = pending
      else if (windowRole === 'driver' || windowRole === 'passenger') intendedRole = windowRole
      if (!result) {
        const { data, error } = await supabase.from('profiles').upsert({ id: userId, email: emailLower, role: intendedRole, full_name: fullNameValue ?? null, phone_number: phoneValue ?? null, phone: phoneValue ?? null, verification_status: 'not_started', is_verified: false, } as any, { onConflict: 'id' }).select('*').single()
        if (error) throw error
        result = data as Profile
        // FIX 5: Only clear pending AFTER profile is created, not before
        localStorage.removeItem('buddyride_pending_role')
      } else {
        localStorage.removeItem('buddyride_pending_role')
        if (result.role === 'admin') {
          throw new Error('This administrator profile is not authorized for the configured administrator account.')
        }
      }
      setProfile(result); setShowLanding(false)
      if (result.role === 'driver') {
        const current = String(window.location.pathname || '/')
        if (current === '/' || current === '') {
          const driverEntryPath = getDriverEntryPath(result.role, result.verification_status, current) as string | null
          if (driverEntryPath && String(driverEntryPath) !== current) navigateDriverPath(driverEntryPath, true)
        }
      } else {
        if (window.location.pathname.startsWith('/driver')) navigateDriverPath('/', true)
      }
    } catch (error: any) {
      setMessage(error instanceof Error ? error.message : 'Could not load your profile.')
      setProfile(null)
      setVerifiedAdminUserId(null)
      setCheckedAdminUserId(null)
      lastLoadedUserRef.current = null
    } finally { setLoading(false); loadingProfileRef.current = false; loadProfilePromiseRef.current = null }
    })()
    loadProfilePromiseRef.current = promise
    return promise
  }, [navigateDriverPath])

  useEffect(() => {
    try {
      document.documentElement.setAttribute('data-theme', 'light')
      document.documentElement.classList.remove('ride-app--dark')
      document.documentElement.classList.add('ride-app--light')
      document.documentElement.style.colorScheme = 'light'
      document.body.style.background = appBg
      document.body.style.color = appText
      localStorage.setItem('buddyride-theme', 'light')
    } catch {}
    if (Capacitor.isNativePlatform()) {
      import('@capacitor/status-bar').then(({ StatusBar, Style }) => {
        StatusBar.setOverlaysWebView({ overlay: false }).catch(()=>{});
        StatusBar.setBackgroundColor({ color: '#f5f5f7' }).catch(()=>{});
        StatusBar.setStyle({ style: Style.Light }).catch(()=>{});
      }).catch(()=>{})
    }
  }, [appBg, appText])
  useEffect(() => { const t = window.setTimeout(() => setSplashVisible(false), 1900); return () => window.clearTimeout(t) }, [])
  // FIX 2: Safety timeout - never stuck on splash > 8s
  useEffect(() => {
    const t = window.setTimeout(() => { setLoading((prev) => { if (prev) console.warn('BuddyRide: loading safety timeout - forcing ready'); return false }) }, 8000)
    return () => window.clearTimeout(t)
  }, [])
  useEffect(() => {
    const handlePopState = () => { setDriverPath(window.location.pathname); setCurrentPath(window.location.pathname) }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [])
  useEffect(() => {
    if (profile?.role === 'passenger' && currentPath.startsWith('/driver')) {
      navigateDriverPath('/', true)
    }
  }, [profile?.role, currentPath, navigateDriverPath])
  useEffect(() => {
    let active = true
    supabase.auth.getSession().then(async ({ data, error }) => {
      if (!active) return
      if (error) setMessage(error.message)
      if (data.session?.user) {
        await loadProfile(data.session.user.id, data.session.user.email ?? null, undefined)
      } else if (active) setLoading(false)
    }).catch(() => { if (active) setLoading(false) })
    const { data: listener } = supabase.auth.onAuthStateChange((event: any, session: any) => {
      if (event === 'INITIAL_SESSION') return
      if (event === 'PASSWORD_RECOVERY' && session?.user) {
        setPasswordRecovery(true)
        setPassword('')
        setProfile(null)
        setShowLanding(false)
        setLoading(false)
        setMessage('Choose a new password for your account.')
        return
      }
      if (!session?.user) { setPasswordRecovery(false); setProfile(null); setLoading(false); setShowLanding(true); setVerifiedAdminUserId(null); setCheckedAdminUserId(null); lastLoadedUserRef.current = null }
      else {
        const hasPending = localStorage.getItem('buddyride_pending_role')
        const metaRole = hasPending ? (session.user.user_metadata?.role as Role | undefined) : undefined
        void loadProfile(session.user.id, session.user.email ?? null, metaRole)
      }
    })
    return () => { active = false; listener.subscription.unsubscribe() }
  }, [loadProfile])
  useEffect(() => {
    // FIX 1: Always mark admin check as done, even if ADMIN_EMAIL is empty/mismatch, so we never hang on "Verifying..."
    if (!profile) return
    if (profile.role !== 'admin') return
    if (!shouldVerifyAdminAccess) {
      setCheckedAdminUserId(profile.id)
      setVerifiedAdminUserId(null)
      return
    }
    let active = true
    void (async () => {
      const { data: { user }, error } = await supabase.auth.getUser()
      if (!active) return
      const userEmail = user?.email?.toLowerCase()
      setCheckedAdminUserId(profile.id)
      if (error || !user || user.id !== profile.id || userEmail !== ADMIN_EMAIL || profile.email?.trim().toLowerCase() !== ADMIN_EMAIL || profile.role !== 'admin') {
        setVerifiedAdminUserId(null)
        return
      }
      setVerifiedAdminUserId(profile.id)
    })()
    return () => { active = false }
  }, [profile?.id, profile?.role, profile?.email, shouldVerifyAdminAccess])
  useEffect(() => { if (!adminToast) return; const timeout = window.setTimeout(() => setAdminToast(''), 3000); return () => window.clearTimeout(timeout) }, [adminToast])

  async function handleSendOtp() {
    if (!phone.trim()) { setMessage('Enter your phone number first (e.g. 0821234567)'); return }
    if (!isValidSAPhone(phone.trim())) { setMessage('Enter a valid SA phone number - e.g. 0821234567 or +27821234567'); return }
    setBusy(true); setMessage('')
    try {
      await sendSmsOtp(normalizeSAPhone(phone.trim()))
      setOtpSent(true); setOtpStep('otp'); setMessage(`✅ SMS sent to ${normalizeSAPhone(phone.trim())}! Enter the 6-digit code.`)
    } catch (e: any) { setMessage(e?.message || 'Failed to send SMS. Check credits / phone.') } finally { setBusy(false) }
  }
  async function handleSendPasswordReset() {
    if (!email.trim()) { setMessage('Enter your account email first.'); return }
    setBusy(true); setMessage('')
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim().toLowerCase(), {
        redirectTo: window.location.origin,
      })
      if (error) throw error
      setMessage('If an account exists for that email, a password reset link has been sent.')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not send a password reset email.')
    } finally { setBusy(false) }
  }
  async function handlePasswordRecoverySubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (password.length < 6) { setMessage('Password must be at least 6 characters.'); return }
    setBusy(true); setMessage('')
    try {
      const { error } = await supabase.auth.updateUser({ password })
      if (error) throw error
      setPasswordRecovery(false)
      setPassword('')
      setMessage('Your password has been updated.')
      const { data: { user }, error: userError } = await supabase.auth.getUser()
      if (userError) throw new Error(`Your password was updated, but your account could not be reloaded: ${userError.message}`)
      if (user) await loadProfile(user.id, user.email ?? null, undefined)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not update your password.')
    } finally { setBusy(false) }
  }
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setMessage('')
    try {
      if (mode === 'signup') {
        if (!role) throw new Error('Please choose: Are you a Passenger or a Driver? Tap one above.')
        if (!fullName.trim()) throw new Error('Enter your full name.')
        if (!isValidSAPhone(phone.trim())) throw new Error('Enter a valid SA phone number - e.g. 0821234567')
        if (password.length < 6) throw new Error('Password must be at least 6 characters.')
        if (!otpSent || otpStep === 'details') {
          localStorage.setItem('buddyride_pending_role', role)
          ;(window as any).__buddyride_role = role
          setBusy(false)
          await handleSendOtp()
          return
        }
        if (!otpCode.trim() || otpCode.length !== 6) throw new Error('Enter the 6-digit code sent via SMS')
        const ok = await verifySmsOtp(normalizeSAPhone(phone.trim()), otpCode.trim())
        if (!ok) throw new Error('Wrong or expired code. Try resend.')
        localStorage.setItem('buddyride_pending_role', role)
        ;(window as any).__buddyride_role = role
        const user = await createAccount(email.trim().toLowerCase(), password, role, fullName, phone)
        if (user) {
          const { data: { session } } = await supabase.auth.getSession()
          if (session) await loadProfile(user.id, user.email ?? null, role, fullName.trim(), normalizeSAPhone(phone.trim()))
          else { setMessage('Account created. You can now log in.'); setMode('login'); setOtpStep('details'); setOtpSent(false) }
        }
      } else {
        localStorage.removeItem('buddyride_pending_role')
        ;(window as any).__buddyride_role = undefined
        if (!email.trim() || !password) throw new Error('Enter email and password.')
        const { data, error } = await supabase.auth.signInWithPassword({ email: email.trim().toLowerCase(), password })
        if (error) throw error
        if (data.user) await loadProfile(data.user.id, data.user.email ?? null, undefined)
      }
    } catch (error: any) { setMessage(error instanceof Error ? error.message : 'Auth failed.') } finally { setBusy(false) }
  }
  const profileRef = useRef<Profile | null>(null)
  profileRef.current = profile
  const refreshProfile = useCallback(async () => {
    const current = profileRef.current
    if (!current) return
    const fresh = await getProfile(current.id)
    if (fresh) {
      setProfile(fresh)
    }
    return fresh
  }, [])

  const handleDriverEnterApp = useCallback(() => {
    navigateDriverPath('/driver', true)
  }, [navigateDriverPath])

  if (currentPath === '/terms') return <TermsPage />
  if (currentPath === '/privacy') return <PrivacyPage />

  const showSplash = loading || splashVisible
  const splashOverlay = showSplash ? (
    <div style={{ position: 'fixed', inset: 0, zIndex: 99999, background: appBg, color: appText, display: 'grid', placeItems: 'center', textAlign: 'center' }}>
      <div className="splash-orbit"><Brand /></div>
      <div><h1 className="splash-title" style={{ color: appText }}>BuddyRide</h1><p style={{ color: appMuted }}>{loading ? 'Getting your ride ready…' : 'Your ride. Your way.'}</p><div className="loading-dots"><i /><i /><i /></div></div>
    </div>
  ) : null

  if (passwordRecovery) return <><main className="auth-page" style={{ background: appBg, color: appText }}>
    <section className="auth-card" style={{ background: appCard, color: appText, border: `1px solid ${appBorder}` }}>
      <Brand /><h1 style={{ color: appText }}>Set a new password</h1>
      <form onSubmit={handlePasswordRecoverySubmit}>
        <label style={{ color: appText }}>New password<input type="password" value={password} onChange={event => setPassword(event.target.value)} minLength={6} required autoComplete="new-password" style={{ background: appInputBg, color: appText, border: `1px solid ${appBorder}` }} /></label>
        <button className="primary full-width" style={{ background: BLUE }} disabled={busy} type="submit">{busy ? 'Updating…' : 'Update password'}</button>
      </form>
      {message && <div role="status" className="notice" style={{ borderColor: BLUE_LIGHT, background: BLUE_LIGHT, color: BLUE_DARK }}>{message}</div>}
    </section>
  </main>{splashOverlay}</>

  if (profile) {
    if (profile.role === 'admin') {
      // FIX 1: If check finished but not verified, show Access Denied, not infinite splash. Also handles ADMIN_EMAIL === ''
      if (checkedAdminUserId === profile.id && verifiedAdminUserId !== profile.id) {
        return <main style={{ minHeight: '100vh', background: '#F8F9FA', color: '#182230', padding: '16px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center' }}>
          <p style={{ fontSize: '50px', margin: 0 }}>🚫</p><h1 style={{ fontSize: '22px' }}>Access Denied</h1>
          <p style={{ color: '#667085', fontSize: '14px', maxWidth: 320 }}>{ADMIN_EMAIL === '' ? 'Admin email is not configured. Set VITE_ADMIN_EMAIL in Vercel Env Vars + .env.local, then reload.' : `Only ${ADMIN_EMAIL} can access Admin. Logged in as: ${profile?.email}`}</p>
          <button onClick={() => supabase.auth.signOut()} style={{ marginTop: 16, padding: '12px 24px', borderRadius: '999px', background: '#DC2626', color: 'white', border: 'none', fontWeight: 'bold', cursor: 'pointer' }}>Log Out</button>
        </main>
      }
      if (checkedAdminUserId !== profile.id || verifiedAdminUserId !== profile.id) {
        return <><main className="splash splash-intro" style={{ background: appBg, color: appText }}><div className="splash-orbit"><Brand /></div><h1 className="splash-title" style={{ color: appText }}>BuddyRide</h1><p style={{ color: appMuted }}>Verifying admin access…</p><div className="loading-dots"><i /><i /><i /></div></main>{splashOverlay}</>
      }
    }
    const navigationRideId = currentPath.match(/^\/driver\/navigation\/([^/]+)\/?$/)?.[1]
    if (navigationRideId) {
      if (profile.role !== 'driver') return <main className="auth-page" style={{ background: appBg }}><section className="auth-card" style={{ background: appCard, color: appText }}><h1 style={{ color: appText }}>Driver access required</h1><p style={{ color: appMuted }}>This navigation screen is only available to the assigned driver.</p><button className="primary" style={{ background: BLUE }} onClick={() => navigateDriverPath('/', true)}>Back to home</button></section></main>
      return <Suspense fallback={<main className="splash splash-intro" style={{ background: appBg, color: appText }}>Loading driver navigation…</main>}><ErrorBoundary><DriverNavigationView key={navigationRideId} rideId={navigationRideId} profile={profile} onBack={() => navigateDriverPath('/driver', true)} /></ErrorBoundary></Suspense>
    }
    if (profile.role === 'passenger') {
      return <Suspense fallback={<main className="splash splash-intro" style={{ background: appBg, color: appText }}>Loading passenger tools…</main>}>
        {splashOverlay}
        {adminToast && <div role="status" style={{ position: 'fixed', top: 'max(16px, calc(env(safe-area-inset-top) + 16px))', left: '50%', transform: 'translateX(-50%)', zIndex: 10000, padding: '12px 18px', borderRadius: 10, background: '#b91c1c', color: 'white', fontWeight: 700 }}>{adminToast}</div>}
        <ErrorBoundary><PassengerHome profile={profile} /></ErrorBoundary>
      </Suspense>
    }
    if (profile.role === 'driver') {
      const driverRoute = String(currentPath || '/').replace(/\/+$/, '') || '/'
      const screen = driverScreenFor(profile.verification_status, driverRoute)
      if (screen === 'onboarding') {
        return <Suspense fallback={pageLoading}><ErrorBoundary><DriverOnboarding profile={profile} onDashboard={handleDriverEnterApp} /></ErrorBoundary></Suspense>
      }
      if (screen === 'pending') {
        return <Suspense fallback={pageLoading}><ErrorBoundary><DriverPendingPage onApproved={handleDriverEnterApp} /></ErrorBoundary></Suspense>
      }
      if (screen === 'bundle') {
        const v = String((profile as any).verification_status || '').toLowerCase()
        const canBuyBundle = !['', 'not_started', 'rejected'].includes(v)
        if (!canBuyBundle) {
          return <Suspense fallback={pageLoading}><ErrorBoundary><DriverOnboarding profile={profile} onDashboard={handleDriverEnterApp} /></ErrorBoundary></Suspense>
        }
        return <Suspense fallback={<main className="splash splash-intro" style={{ background: appBg, color: appText }}>Loading bundles…</main>}><ErrorBoundary><DriverBundlePurchase profile={profile} onBack={() => navigateDriverPath('/driver', true)} /></ErrorBoundary></Suspense>
      }
      return <DriverDashboardGuard profile={profile} onRequireOnboarding={() => navigateDriverPath('/driver/onboarding', true)}>
        <Suspense fallback={<main className="splash splash-intro" style={{ background: appBg, color: appText }}>Loading driver tools…</main>}>{splashOverlay}<ErrorBoundary><DriverHome profile={profile} /></ErrorBoundary></Suspense>
      </DriverDashboardGuard>
    }
    if (profile.role === 'admin') {
      if (page === 'driver-docs') return <Suspense fallback={pageLoading}><DriverDocuments driverId={profile.id} onBack={() => setPage('home')} /></Suspense>
      if (page === 'admin-docs' || page === 'admin-documents') return <Suspense fallback={pageLoading}><AdminDocuments profile={profile} onBack={() => { setSelectedDriverId(null); setPage('home') }} driverId={selectedDriverId} /></Suspense>
      if (page === 'admin-dashboard') return <Suspense fallback={pageLoading}><AdminDashboard onBack={() => setPage('home')} onDocs={(driverId: string) => { setSelectedDriverId(driverId); setPage('admin-docs') }} /></Suspense>
      if (page === 'admin-rides') return <Suspense fallback={pageLoading}><AdminRides onBack={() => setPage('home')} /></Suspense>
      if (page === 'admin-passengers') return <Suspense fallback={pageLoading}><AdminPassengers onBack={() => setPage('home')} /></Suspense>
      if (page === 'admin-finance') return <Suspense fallback={pageLoading}><AdminFinance onBack={() => setPage('home')} /></Suspense>
      if (page === 'admin-support') return <Suspense fallback={pageLoading}><AdminSupport onBack={() => setPage('home')} /></Suspense>
      if (page === 'admin-zones') return <Suspense fallback={pageLoading}><AdminZones onBack={() => setPage('home')} /></Suspense>
      if (page === 'admin-settings') return <Suspense fallback={pageLoading}><AdminSettings onBack={() => setPage('home')} /></Suspense>
      return <Suspense fallback={pageLoading}><div style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 9999, paddingTop: 'max(6px, env(safe-area-inset-top))', paddingBottom: 6, background: BLUE, color: 'white', textAlign: 'center', fontSize: 12, fontWeight: 700 }}>Admin: {profile.email}</div><AdminHome profile={profile} onDocs={() => { setSelectedDriverId(null); setPage('admin-docs') }} onAdminModule={(m: any) => setPage(m as any)} /></Suspense>
    }
    return <Suspense fallback={<main className="splash splash-intro" style={{ background: appBg, color: appText }}>Loading passenger tools…</main>}>
      {splashOverlay}
      {adminToast && <div role="status" style={{ position: 'fixed', top: 'max(16px, calc(env(safe-area-inset-top) + 16px))', left: '50%', transform: 'translateX(-50%)', zIndex: 10000, padding: '12px 18px', borderRadius: 10, background: '#b91c1c', color: 'white', fontWeight: 700 }}>{adminToast}</div>}
      <ErrorBoundary><PassengerHome profile={profile} /></ErrorBoundary>
    </Suspense>
  }

  if (showLanding) return <><LandingPage
    onLogin={() => {
      try { localStorage.removeItem('buddyride_pending_role') } catch {}
      ;(window as any).__buddyride_role = undefined
      setRole(null)
      setMode('login')
      setShowLanding(false)
      setMessage('')
      setOtpStep('details'); setOtpSent(false); setOtpCode('')
    }}
    onDriverLogin={() => {
      try { localStorage.removeItem('buddyride_pending_role') } catch {}
      ;(window as any).__buddyride_role = undefined
      setRole(null)
      setMode('login')
      setShowLanding(false)
      setMessage('')
      setOtpStep('details'); setOtpSent(false); setOtpCode('')
    }}
  />{splashOverlay}</>

  return <><main className="auth-page" style={{ background: appBg, color: appText }}>
    <section className="auth-card" style={{ position: 'relative', background: appCard, color: appText, border: `1px solid ${appBorder}` }}>
      <button onClick={() => setShowLanding(true)} style={{ marginBottom: '10px', background: 'none', border: 'none', fontSize: '14px', color: BLUE, fontWeight: 700, cursor: 'pointer' }}>← Back to Home</button>
      <Brand /><h1 style={{ color: appText }}>{mode === 'login' ? 'Welcome back' : 'Create your account'}</h1>
      {mode === 'signup' && (
        <>
          <p style={{ fontSize: '14px', fontWeight: 700, marginBottom: '8px', color: role ? appText : '#b91c1c' }}>{role ? `You selected: ${role === 'driver' ? '🚗 Driver' : '👤 Passenger'}` : '⚠️ Step 1: Choose your role'}</p>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '16px' }}>
            <button type="button" onClick={() => { setRole('passenger'); (window as any).__buddyride_role = 'passenger'; try { localStorage.setItem('buddyride_pending_role', 'passenger') } catch {} }} style={{ padding: '12px', borderRadius: '10px', fontWeight: 700, border: role === 'passenger' ? `2px solid ${BLUE}` : `1px solid ${appBorder}`, background: role === 'passenger' ? BLUE : appInputBg, color: role === 'passenger' ? 'white' : appText, cursor: 'pointer' }}>👤 Passenger</button>
            <button type="button" onClick={() => { setRole('driver'); (window as any).__buddyride_role = 'driver'; try { localStorage.setItem('buddyride_pending_role', 'driver') } catch {} }} style={{ padding: '12px', borderRadius: '10px', fontWeight: 700, border: role === 'driver' ? `2px solid ${BLUE}` : `1px solid ${appBorder}`, background: role === 'driver' ? BLUE : appInputBg, color: role === 'driver' ? 'white' : appText, cursor: 'pointer' }}>🚗 Driver</button>
          </div>
        </>
      )}
      <form onSubmit={submit}>
        {mode === 'signup' && <><label style={{ color: appText }}>Full name<input value={fullName} onChange={(e: any) => setFullName(e.target.value)} required style={{ background: appInputBg, color: appText, border: `1px solid ${appBorder}` }} /></label><label style={{ color: appText }}>Phone<input value={phone} onChange={(e: any) => setPhone(e.target.value)} required placeholder="0821234567" style={{ background: appInputBg, color: appText, border: `1px solid ${appBorder}` }} /></label></>}
        <label style={{ color: appText }}>Email<input type="email" value={email} onChange={(e: any) => setEmail(e.target.value)} required style={{ background: appInputBg, color: appText, border: `1px solid ${appBorder}` }} /></label><label style={{ color: appText }}>Password<input type="password" value={password} onChange={(e: any) => setPassword(e.target.value)} required style={{ background: appInputBg, color: appText, border: `1px solid ${appBorder}` }} /></label>
        {mode === 'signup' && otpStep === 'otp' && (
          <>
            <label style={{ color: appText }}>6-Digit SMS Code<input value={otpCode} onChange={(e: any) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="123456" inputMode="numeric" required style={{ letterSpacing: '4px', fontSize: '20px', textAlign: 'center', borderColor: BLUE, background: appInputBg, color: appText }} /></label>
            <button type="button" onClick={handleSendOtp} disabled={busy} style={{ background: 'none', border: 'none', color: BLUE, fontWeight: 700, cursor: 'pointer' }}>Resend SMS Code</button>
          </>
        )}
        <button className="primary full-width" style={{ background: BLUE }} disabled={busy} type="submit">{busy ? 'Wait…' : mode === 'login' ? 'Log in' : otpStep === 'details' ? 'Send SMS Code 📱' : 'Verify & Create account ✅'}</button>
      </form>
      {mode === 'login' && <button className="text-button full-width" type="button" onClick={() => void handleSendPasswordReset()} disabled={busy} style={{ color: BLUE }}>Forgot password?</button>}
      <button className="text-button full-width" type="button" onClick={() => { setMode(mode === 'login' ? 'signup' : 'login'); setMessage(''); setOtpStep('details'); setOtpSent(false); setOtpCode('') }} style={{ color: BLUE }}>{mode === 'login' ? 'No account? Sign up' : 'Already registered? Log in'}</button>
      {message && <div className="notice" style={{ borderColor: BLUE_LIGHT, background: BLUE_LIGHT, color: BLUE_DARK }}>{message}</div>}
      <p style={{ marginTop: 12, fontSize: 11, color: appMuted, textAlign: 'center' }}>By continuing you agree to our <a href="/terms" style={{ color: BLUE, fontWeight: 700 }}>Terms</a> &amp; <a href="/privacy" style={{ color: BLUE, fontWeight: 700 }}>Privacy Policy (POPIA)</a>. Trip data kept 6 months.</p>
    </section>
  </main>{splashOverlay}</>
}