import { useEffect, useState, useCallback, useRef } from 'react'
import { supabase } from '../lib/supabase'
import { REQUIRED_DOCS, normalizeDocType } from '../lib/driverDocuments'

function isApprovedStatus(status: string) {
  const s = String(status || '').toUpperCase().trim()
  return s === 'VERIFIED' || s === 'APPROVED' || s === 'APPROVED_TO_DRIVE' || s === 'VERIFIED_APPROVED' || s === 'ACCEPTED'
}

export function useDocsCheck(driverId: string, requiredCount?: number) {
  const [docsOk, setDocsOk] = useState(false)
  const [verified, setVerified] = useState(false)
  const [approvedCount, setApprovedCount] = useState(0)
  const [totalDocs, setTotalDocs] = useState(REQUIRED_DOCS.length)
  const [missingDocs, setMissingDocs] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const reqIdRef = useRef(0)

  const load = useCallback(async () => {
    if (!driverId) {
      setDocsOk(false); setVerified(false); setApprovedCount(0)
      setTotalDocs(REQUIRED_DOCS.length)
      setMissingDocs(REQUIRED_DOCS.map(d => d.type))
      return
    }
    const reqId = ++reqIdRef.current
    setLoading(true)
    setError('')
    try {
      const { data, error: docsErr } = await supabase
        .from('driver_documents')
        .select('*')
        .eq('driver_id', driverId)
      if (reqId !== reqIdRef.current) return
      if (docsErr) throw docsErr

      const docs = (data || []) as any[]

      // Map: normalized doc_type -> doc (keep latest by updated_at, fallback created_at)
      const map = new Map<string, any>()
      for (const d of docs) {
        const key = normalizeDocType(d.doc_type || d.document_type || d.type || d.name || '')
        if (!key) continue
        const existing = map.get(key)
        // FIXED: Fallback to created_at - was updated_at || 0, tied at epoch when updated_at null
        const dTime = new Date(d.updated_at || d.created_at || 0).getTime()
        const eTime = existing ? new Date(existing.updated_at || existing.created_at || 0).getTime() : -1
        if (!existing || dTime > eTime) {
          map.set(key, d)
        }
      }

      const required = REQUIRED_DOCS
      const total = requiredCount ?? required.length

      const approvedSlots = required.filter(slot => {
        const found = map.get(normalizeDocType(slot.type))
        return found && isApprovedStatus(found.status)
      })

      const missing = required
        .filter(slot => {
          const found = map.get(normalizeDocType(slot.type))
          return !found || !isApprovedStatus(found.status)
        })
        .map(s => s.type)

      const approved = approvedSlots.length

      setApprovedCount(approved)
      setTotalDocs(total)
      setMissingDocs(missing)

      const allApproved = approved >= total
      setVerified(allApproved)
      setDocsOk(allApproved)
    } catch (e: any) {
      if (reqId !== reqIdRef.current) return
      setError(e?.message || 'Could not check documents')
      setDocsOk(false)
      setVerified(false)
      // FIXED: Reset stale counts on error - was showing old approved count when check failed
      setApprovedCount(0)
      setMissingDocs(REQUIRED_DOCS.map(d => d.type))
    } finally {
      if (reqId === reqIdRef.current) setLoading(false)
    }
  }, [driverId, requiredCount])

  useEffect(() => { void load() }, [load])

  useEffect(() => {
    if (!driverId) return
    const ch = supabase.channel(`docs-${driverId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'driver_documents', filter: `driver_id=eq.${driverId}` }, () => { void load() })
      .subscribe()
    return () => { void supabase.removeChannel(ch) }
  }, [driverId, load])

  return { docsOk, verified, approvedCount, totalDocs, missingDocs, loading, error, canGoOnline: docsOk && verified, reloadDocs: load, reload: load }
}
export default useDocsCheck