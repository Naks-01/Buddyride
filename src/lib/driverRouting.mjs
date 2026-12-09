// driverRouting.mjs - pure JS, NO TypeScript types allowed in .mjs

function normalizePath(raw) {
  const withoutQuery = String(raw || '/').split('?')[0].split('#')[0]
  const path = withoutQuery.replace(/\/+$/, '') || '/'
  // FIXED: Lowercase - was "/Driver/Dashboard" not matching, caused redirect loop
  return path.toLowerCase()
}

function normalizeStatus(raw) {
  if (raw == null || raw === '') return 'not_started'
  return String(raw).toLowerCase().trim().replace(/\s+/g, '_')
}

export function getDriverEntryPath(role, verificationStatus, currentPath) {
  if (role !== 'driver') return null

  const path = normalizePath(currentPath)
  const status = normalizeStatus(verificationStatus)

  // Already on onboarding - never redirect away (except approved -> dashboard, handled below)
  const onOnboarding = path === '/driver/onboarding' || path.startsWith('/driver/onboarding/')
  const onPending = path === '/driver/pending' || path.startsWith('/driver/pending/')
  const onDriverPage = path === '/driver' || path.startsWith('/driver/')

  // 1. Pending -> /driver/pending, BUT not if already there (was redirect loop: pending -> pending -> pending)
  if (
    status === 'pending' ||
    status === 'pending_verification' ||
    status === 'under_review' ||
    status === 'in_review' ||
    status === 'review' ||
    status === 'submitted'
  ) {
    if (onPending) return null
    return '/driver/pending'
  }

  // 2. Never started / incomplete -> onboarding, even if on another /driver/* page
  // FIXED: Was checked AFTER "any /driver/* is safe" - a not_started driver on /driver/dashboard stayed there, bypassing onboarding
  if (status === 'not_started' || status === 'incomplete' || status === 'draft') {
    if (onOnboarding) return null
    return '/driver/onboarding'
  }

  // 3. Rejected / failed / suspended -> onboarding to fix docs
  if (status === 'rejected' || status === 'failed' || status === 'suspended' || status === 'blocked') {
    if (onOnboarding) return null
    return '/driver/onboarding'
  }

  // 4. Identity complete -> inside app, NOT pending page, NOT onboarding
  // FIXED: Was falling through to "unknown -> onboarding" - identity drivers got bounced out of the app
  if (status === 'identity_complete') {
    if (onDriverPage) return null
    return '/driver'
  }

  // 5. Approved drivers - stay wherever they are on /driver/*, only redirect from outside
  if (
    status === 'verified' ||
    status === 'approved' ||
    status === 'active' ||
    status === 'verified_driver'
  ) {
    if (onDriverPage) return null
    if (onOnboarding) return '/driver/dashboard'
    return '/driver/dashboard'
  }

  // 6. Unknown status -> onboarding is safe default, unless already there
  if (onOnboarding) return null
  return '/driver/onboarding'
}

export function isDriverOnboardingPath(path) {
  const p = normalizePath(path)
  // FIXED: Was exact match only - /driver/onboarding/step2 returned false
  return p === '/driver/onboarding' || p.startsWith('/driver/onboarding/')
}

export function isDriverDashboardPath(path) {
  const p = normalizePath(path)
  // FIXED: Was only /driver/dashboard - /driver, /driver/home, /driver/rides returned false
  return p === '/driver' ||
    p === '/driver/dashboard' ||
    p.startsWith('/driver/dashboard/') ||
    p === '/driver/home' ||
    p.startsWith('/driver/home/') ||
    p === '/driver/rides' ||
    p.startsWith('/driver/rides/')
}

export function shouldBlockDriverOnline(verificationStatus, docsOk, vehicleOk) {
  const status = normalizeStatus(verificationStatus)
  if (!['verified', 'approved', 'active', 'verified_driver'].includes(status)) return true
  if (!docsOk || !vehicleOk) return true
  return false
}