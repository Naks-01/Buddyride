import { supabase, type Profile, type Role } from './supabase'

// === ADMIN LOCK - ONLY THIS EMAIL IS ADMIN ===
// FIXED: From env, typed as string so App.tsx comparison works. No hardcoded email in bundle.
// Set in Vercel > Env Vars + .env.local: VITE_ADMIN_EMAIL=buddyride@outlook.com
export const ADMIN_EMAIL: string = (import.meta.env.VITE_ADMIN_EMAIL as string | undefined)?.toLowerCase().trim() || ''
export const isAdmin = (email?: string | null) => {
  if (!ADMIN_EMAIL) return false
  return email?.toLowerCase().trim() === ADMIN_EMAIL
}

function safeGet(key: string): string | null {
  try { return typeof window !== 'undefined' ? localStorage.getItem(key) : null } catch { return null }
}
function safeRemove(key: string) {
  try { if (typeof window !== 'undefined') localStorage.removeItem(key) } catch {}
}
function safeSet(key: string, val: string) {
  try { if (typeof window !== 'undefined') localStorage.setItem(key, val) } catch {}
}

export async function getProfile(userId: string): Promise<Profile | null> {
  const { data, error } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle()
  if (error) throw error
  return data as Profile | null
}

export async function ensureProfile(userId: string, email: string | null, roleParam?: Role) {
  const normalizedEmail = email?.toLowerCase().trim() || null
  const existing = await getProfile(userId)
  if (existing) {
    // FIXED: Even if profile exists, admin email must have admin role - no email-only bypass
    if (normalizedEmail && isAdmin(normalizedEmail) && existing.role !== 'admin') {
      throw new Error('This account is not provisioned as a BuddyRide administrator. Ask the platform owner to grant admin access securely.')
    }
    safeRemove('buddyride_pending_role')
    return existing
  }

  // FIX GOV: Never auto-create admin via signup - admin must be provisioned by owner
  if (normalizedEmail && isAdmin(normalizedEmail)) {
    throw new Error('This account is not provisioned as a BuddyRide administrator. Ask the platform owner to grant admin access securely.')
  }

  const { data: { user }, error: userError } = await supabase.auth.getUser()
  if (userError) throw userError

  const pendingRole = safeGet('buddyride_pending_role') as Role | null
  
  let selectedRole: Role
  if (roleParam === 'driver' || roleParam === 'passenger') {
    selectedRole = roleParam
  } else if (pendingRole === 'driver' || pendingRole === 'passenger') {
    selectedRole = pendingRole
  } else {
    selectedRole = user?.user_metadata?.role === 'driver' ? 'driver' : 'passenger'
  }

  const fullName = (user?.user_metadata?.full_name as string) || 'User'
  const phoneValue = (user?.user_metadata?.phone_number as string) || (user?.user_metadata?.phone as string) || ''
  
  // FIXED: Minimal insert - only columns guaranteed to exist.
  // Old code inserted wallet_balance / trips_completed / is_online / id_verified - if any missing, signup failed.
  const { data, error } = await supabase
   .from('profiles')
   .insert({
      id: userId,
      email: normalizedEmail,
      full_name: fullName,
      phone_number: phoneValue,
      phone: phoneValue,
      role: selectedRole,
      verification_status: 'not_started',
      is_verified: false,
    } as any)
   .select()
   .single()

  if (error) {
    if ((error as any).code === '23505') {
      safeRemove('buddyride_pending_role')
      const retry = await getProfile(userId)
      if (retry) return retry
    }
    throw error
  }
  safeRemove('buddyride_pending_role')
  return data as Profile
}

export async function signIn(email: string, password: string) {
  safeRemove('buddyride_pending_role')
  const { data, error } = await supabase.auth.signInWithPassword({ email: email.trim().toLowerCase(), password })
  if (error) throw error
  return data.user
}

export async function signUp(email: string, password: string, role: Exclude<Role, 'admin'>, fullName: string, phone: string) {
  const normalizedEmail = email.trim().toLowerCase()
  if (isAdmin(normalizedEmail)) {
    throw new Error('This email is reserved for admin. Use login, not signup.')
  }
  safeSet('buddyride_pending_role', role)
  const { data, error } = await supabase.auth.signUp({
    email: normalizedEmail,
    password,
    options: { data: { role, full_name: fullName.trim(), phone: formatSAPhone(phone), phone_number: formatSAPhone(phone) } },
  })
  if (error) {
    safeRemove('buddyride_pending_role')
    throw error
  }
  if (data.user) {
    try {
      const { data: { session } } = await supabase.auth.getSession()
      if (session?.user) await ensureProfile(data.user.id, normalizedEmail, role)
    } catch (e) {
      console.error('ensureProfile failed after signup:', e)
    }
  }
  return data.user
}

export async function checkSelfieLock(userId: string): Promise<boolean> {
  try {
    const { data } = await supabase.from('profiles').select('last_selfie_date').eq('id', userId).maybeSingle()
    if (!data?.last_selfie_date) return false
    const today = new Date()
    const todayStr = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0')
    return String((data as any).last_selfie_date).slice(0, 10) === todayStr
  } catch {
    return false
  }
}

export async function updateSelfieDate(userId: string, selfieUrl: string) {
  const now = new Date()
  const today = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0')
  const { error } = await supabase.from('profiles').update({
    last_selfie_date: today,
    last_selfie_url: selfieUrl
  } as any).eq('id', userId)
  if (error) throw error
}

export function formatSAPhone(phone: string): string {
  let p = phone.trim().replace(/[\s-]/g, '')
  if (p.startsWith('+')) return p
  if (p.startsWith('0')) return '+27' + p.slice(1)
  if (p.startsWith('27')) return '+' + p
  return p
}

export async function sendSmsOtp(phone: string): Promise<void> {
  const cleanPhone = formatSAPhone(phone)
  if (!/^\+27[0-9]{9}$/.test(cleanPhone)) throw new Error('Enter a valid South African mobile number.')
  const { data, error } = await supabase.functions.invoke('send-sms-otp', { body: { phone: cleanPhone } })
  if (error) throw new Error(error.message)
  if ((data as any)?.error) throw new Error((data as any).error)
}

export async function verifySmsOtp(phone: string, code: string): Promise<boolean> {
  const cleanPhone = formatSAPhone(phone)
  if (!/^\+27[0-9]{9}$/.test(cleanPhone) || !/^\d{6}$/.test(code.trim())) return false
  const { data, error } = await supabase.functions.invoke('verify-sms-otp', { body: { phone: cleanPhone, code: code.trim() } })
  if (error) throw new Error(error.message)
  if ((data as any)?.error) throw new Error((data as any).error)
  return (data as any)?.verified === true
}