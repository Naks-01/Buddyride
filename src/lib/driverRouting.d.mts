// src/lib/driverEntry.ts

const ONBOARDING_PATHS = [
  '/driver/onboarding',
  '/driver/documents',
  '/driver/verification',
  '/driver/signup',
]

const DASHBOARD_PATHS = [
  '/driver',
  '/driver/home',
  '/driver/dashboard',
  '/driver/rides',
  '/driver/incoming',
  '/driver/navigation',
  '/driver/bundles',
  '/driver/earnings',
]

function normalizePath(path: string): string {
  const p = String(path || '/').split('?')[0].split('#')[0].trim().toLowerCase()
  return p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p
}

function normalizeStatus(status: string | null | undefined): string {
  return String(status || '').toLowerCase().trim()
}

export function isDriverOnboardingPath(path: string): boolean {
  const p = normalizePath(path)
  return ONBOARDING_PATHS.some(prefix => p === prefix || p.startsWith(prefix + '/'))
}

export function isDriverDashboardPath(path: string): boolean {
  const p = normalizePath(path)
  return DASHBOARD_PATHS.some(prefix => p === prefix || p.startsWith(prefix + '/'))
}

export function shouldBlockDriverOnline(
  verificationStatus: string | null | undefined,
  docsOk: boolean,
  vehicleOk: boolean
): boolean {
  const status = normalizeStatus(verificationStatus)
  // FIXED: Identity-complete is INSIDE app but NOT online - was treated as fully approved in some places
  if (!['approved', 'verified'].includes(status)) return true
  if (!docsOk) return true
  if (!vehicleOk) return true
  return false
}

export function getDriverEntryPath(
  role: string,
  verificationStatus: string | null | undefined,
  currentPath: string
): string | null {
  if (String(role || '').toLowerCase() !== 'driver') return null

  const status = normalizeStatus(verificationStatus)
  const current = normalizePath(currentPath)
  const onOnboarding = isDriverOnboardingPath(current)
  const onDashboard = isDriverDashboardPath(current)

  // 1. Never started -> onboarding (only place we force onboarding)
  if (!status || status === 'not_started') {
    if (onOnboarding) return null
    return '/driver/onboarding'
  }

  // 2. Fully approved -> dashboard (don't trap them in onboarding)
  if (['approved', 'verified'].includes(status)) {
    if (onOnboarding) return '/driver'
    return null
  }

  // 3. Identity complete / pending / rejected -> inside app, finish in DriverHome
  // FIXED: Was bouncing pending drivers back to onboarding - they got stuck in a loop
  // Now: only redirect if they're on a non-driver page (e.g. /login, /)
  if (onOnboarding || onDashboard) return null
  if (current === '/' || current === '/login' || current === '/signup' || current === '/auth') {
    return '/driver'
  }
  return null
}