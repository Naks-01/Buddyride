export const DRIVER_CANCELLATION_REASONS = [
  'Rider no-show',
  'Rider asked to cancel',
  'Wrong pickup',
  'Other',
] as const

export type DriverCancellationReason = typeof DRIVER_CANCELLATION_REASONS[number]

export function DriverCancelReasonSheet({ open, busy, onClose, onSelect }: {
  open: boolean
  busy: boolean
  onClose: () => void
  onSelect: (reason: DriverCancellationReason) => void
}) {
  if (!open) return null

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="driver-cancel-title" style={{ position: 'fixed', inset: 0, zIndex: 12000, display: 'grid', alignItems: 'end', background: 'rgba(0,0,0,.62)' }}>
      <section style={{ width: '100%', maxWidth: 480, margin: '0 auto', padding: '22px 18px calc(18px + env(safe-area-inset-bottom))', borderRadius: '22px 22px 0 0', background: '#111827', color: '#f8fafc', boxSizing: 'border-box' }}>
        <h2 id="driver-cancel-title" style={{ margin: '0 0 6px', fontSize: 20 }}>Cancel trip</h2>
        <p style={{ margin: '0 0 16px', color: '#aeb9cb', fontSize: 14 }}>Choose a reason for cancelling this trip.</p>
        <div style={{ display: 'grid', gap: 9 }}>
          {DRIVER_CANCELLATION_REASONS.map(reason => (
            <button key={reason} type="button" disabled={busy} onClick={() => onSelect(reason)} style={{ minHeight: 48, padding: '12px 14px', border: '1px solid #29364a', borderRadius: 12, background: '#1e293b', color: '#f8fafc', textAlign: 'left', fontWeight: 700, opacity: busy ? 0.6 : 1 }}>
              {reason}
            </button>
          ))}
          <button type="button" disabled={busy} onClick={onClose} style={{ minHeight: 46, border: 0, borderRadius: 12, background: '#0066FF', color: 'white', fontWeight: 800 }}>
            Keep trip
          </button>
        </div>
      </section>
    </div>
  )
}
