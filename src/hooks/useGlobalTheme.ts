import { useState, useEffect } from 'react'

export function useGlobalTheme() {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    // FIXED: Default light - app is light-only, system dark made hook lie (dark state, light UI)
    // FIXED: Guarded localStorage - was crashing if unavailable (SSR / private mode)
    try {
      const saved = localStorage.getItem('buddy-theme')
      if (saved === 'light' || saved === 'dark') return saved
    } catch {}
    return 'light'
  })
  useEffect(() => {
    try { localStorage.setItem('buddy-theme', theme) } catch {}
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', theme)
      document.documentElement.style.colorScheme = theme
    }
  }, [theme])
  // FIXED: Sync across tabs - was per-tab only
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'buddy-theme' && (e.newValue === 'light' || e.newValue === 'dark')) setTheme(e.newValue)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])
  return { theme, setTheme, isDark: theme === 'dark' } as const
}