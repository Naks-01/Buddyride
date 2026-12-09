import { supabase, RIDE_SELECT_COLUMNS, type Ride } from './supabase'

type RideUpdate = Partial<Pick<
  Ride,
  | 'driver_id'
  | 'status'
  | 'accepted_at'
  | 'offered_driver_id'
  | 'offer_expires_at'
  | 'driver_lat'
  | 'driver_lng'
  | 'cancel_reason'
  | 'cancelled_at'
  | 'cancelled_by'
>>

const VALID_STATUSES = ['pending', 'requested', 'offered', 'accepted', 'arriving', 'arrived', 'in_progress', 'completed', 'cancelled', 'no_driver'] as const

// FIXED: Was no state machine - "completed" from "requested", "accepted" from "completed" silently saved, broke UI + earnings
const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  pending: ['requested', 'offered', 'accepted', 'cancelled', 'no_driver'],
  requested: ['offered', 'accepted', 'cancelled', 'no_driver'],
  offered: ['accepted', 'requested', 'cancelled', 'no_driver'],
  accepted: ['arriving', 'arrived', 'cancelled'],
  arriving: ['arrived', 'cancelled'],
  arrived: ['in_progress', 'cancelled'],
  in_progress: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
  no_driver: ['requested', 'pending', 'cancelled'],
}

export async function updateRide(rideId: string, values: RideUpdate) {
  if (!rideId) throw new Error('updateRide: rideId is required')
  if (!values || Object.keys(values).length === 0) throw new Error('updateRide: no values to update')

  if (values.status && !(VALID_STATUSES as readonly string[]).includes(values.status)) {
    throw new Error(`updateRide: invalid status "${values.status}"`)
  }

  // FIXED: Validate transition against current status - was any status -> any status
  if (values.status) {
    const { data: existing } = await supabase.from('rides').select('status').eq('id', rideId).single()
    if (!existing) throw new Error('updateRide: ride not found - it may have been cancelled')
    const current = String((existing as any).status || '')
    const allowed = ALLOWED_TRANSITIONS[current]
    // Unknown current status (legacy data) - allow, don't brick old rides. Known status + illegal transition - block.
    if (allowed && !allowed.includes(values.status) && current !== values.status) {
      throw new Error(`updateRide: cannot go from "${current}" to "${values.status}"`)
    }
  }

  if ((values.driver_lat != null || values.driver_lng != null) && !values.driver_id) {
    const { data: existing } = await supabase.from('rides').select('driver_id').eq('id', rideId).single()
    if (!existing?.driver_id) throw new Error('updateRide: cannot set driver location without driver_id')
  }

  // FIXED: cancelled requires who cancelled - was saving cancelled with no cancelled_by, support couldn't tell who cancelled
  if (values.status === 'cancelled' && !values.cancelled_by) {
    const { data: { user } } = await supabase.auth.getUser()
    if (user?.id) (values as any).cancelled_by = user.id
  }

  const withTimestamps: RideUpdate = { ...values }
  if (values.status === 'accepted' && !values.accepted_at) withTimestamps.accepted_at = new Date().toISOString()
  if (values.status === 'cancelled' && !values.cancelled_at) withTimestamps.cancelled_at = new Date().toISOString()

  const { data, error } = await supabase.from('rides').update(withTimestamps as any).eq('id', rideId).select(RIDE_SELECT_COLUMNS).single()

  if (error) throw new Error(error.message)
  if (!data) throw new Error('updateRide: ride not found - it may have been cancelled')
  return data as Ride
}

export async function acceptRideAtomic(rideId: string, driverId: string) {
  if (!rideId || !driverId) throw new Error('acceptRideAtomic: rideId and driverId required')
  const { data, error } = await supabase.from('rides')
    .update({ driver_id: driverId, status: 'accepted', accepted_at: new Date().toISOString(), offered_driver_id: null, offer_expires_at: null } as any)
    .eq('id', rideId)
    // FIXED: Was only ['requested','offered'] - new rides are created as 'pending' (see realtime), so accept always failed with "already taken"
    .in('status', ['pending', 'requested', 'offered'])
    // FIXED: Was any driver could accept an offer meant for another driver (offer steal). Now: if status=offered, offered_driver_id must be null or this driver.
    .or(`status.neq.offered,offered_driver_id.eq.${driverId},offered_driver_id.is.null`)
    .select(RIDE_SELECT_COLUMNS).single()
  if (error || !data) throw new Error('Ride already taken by another driver')
  return data as Ride
}