import { supabase } from './supabase'

const channels = new Map<string, ReturnType<typeof supabase.channel>>()

function findInternalChannel(name: string) {
  try {
    return (supabase as any).getChannels?.()?.find((c: any) => c.topic === `realtime:${name}` || c.topic === name)
  } catch { return undefined }
}

export function createRealtimeChannel(name: string) {
  const old = channels.get(name)
  if (old) {
    try { void supabase.removeChannel(old) } catch {}
    channels.delete(name)
  }
  try {
    const existing = findInternalChannel(name)
    if (existing) void supabase.removeChannel(existing)
  } catch {}
  const channel = supabase.channel(name)
  channels.set(name, channel)
  return channel
}

export function removeRealtimeChannel(name: string) {
  const channel = channels.get(name)
  if (channel) {
    try { void supabase.removeChannel(channel) } catch {}
    channels.delete(name)
  }
  try {
    const existing = findInternalChannel(name)
    if (existing) void supabase.removeChannel(existing)
  } catch {}
}

export function removeAllRealtimeChannels() {
  for (const [name, channel] of [...channels]) {
    try { void supabase.removeChannel(channel) } catch {}
    channels.delete(name)
  }
  // FIXED: Was only removing tracked channels - Supabase-internal channels created elsewhere leaked
  try {
    for (const c of (supabase as any).getChannels?.() ?? []) {
      try { void supabase.removeChannel(c) } catch {}
    }
  } catch {}
}

function subscribeOnce(name: string, setup: (channel: ReturnType<typeof supabase.channel>) => void) {
  removeRealtimeChannel(name)
  const channel = createRealtimeChannel(name)
  setup(channel)
  // FIXED: Was fire-and-forget subscribe() - CHANNEL_ERROR / TIMED_OUT silently left map frozen. Now retry once.
  channel.subscribe((status: string) => {
    if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
      // Only retry if this is still the current channel for this name (not already cleaned up / replaced)
      if (channels.get(name) === channel) {
        try { void supabase.removeChannel(channel) } catch {}
        channels.delete(name)
        const retry = createRealtimeChannel(name)
        setup(retry)
        retry.subscribe()
      }
    }
  })
  let cleaned = false
  return () => {
    if (cleaned) return
    cleaned = true
    // FIXED: Was removing by name - if a new subscriber replaced this channel, cleanup killed the new one. Now only remove if it's still ours.
    if (channels.get(name) === channel) removeRealtimeChannel(name)
    else {
      try { void supabase.removeChannel(channel) } catch {}
    }
  }
}

export function subscribeToRide(
  rideId: string,
  onUpdate: (payload: any) => void,
) {
  if (!rideId) return () => {}
  const name = `ride-${rideId}`
  return subscribeOnce(name, (channel) => {
    channel.on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'rides', filter: `id=eq.${rideId}` },
      onUpdate,
    )
  })
}

export function subscribeToDriverLocation(
  driverId: string,
  onUpdate: (payload: any) => void,
) {
  if (!driverId) return () => {}
  const name = `driver-location-${driverId}`
  return subscribeOnce(name, (channel) => {
    channel.on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'driver_locations', filter: `driver_id=eq.${driverId}` },
      onUpdate,
    )
  })
}

export function subscribeToDriverRequests(
  driverId: string,
  onInsert: (payload: any) => void,
) {
  if (!driverId) return () => {}
  const name = `driver-requests-${driverId}`
  // FIXED: Was filter `driver_id=eq.<driverId>` on INSERT - new requests are created with driver_id = NULL (unassigned), so driver NEVER got new requests and had to poll
  // Now: listen to all new pending requests, caller filters by distance / category / vehicle type
  return subscribeOnce(name, (channel) => {
    channel.on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'rides', filter: 'status=eq.pending' },
      onInsert,
    )
    // Also catch requests assigned directly to this driver (driver_id set at insert)
    channel.on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'rides', filter: `driver_id=eq.${driverId}` },
      onInsert,
    )
    // And requests that become pending/assigned via UPDATE (e.g. re-dispatched)
    channel.on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'rides', filter: `driver_id=eq.${driverId}` },
      onInsert,
    )
  })
}