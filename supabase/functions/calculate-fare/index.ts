import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { admin, anon, originAllowed, response, url } from "../_shared/bundle-payments.ts";

function normalizeCategory(raw: unknown): string {
  const value = String(raw || "").toLowerCase().trim();
  if (["buddy_lite", "lite", "go", "economy", "buddy"].includes(value)) return "buddy_lite";
  if (["buddy_plus", "plus", "comfort", "standard"].includes(value)) return "buddy_plus";
  if (["buddy_max", "max", "xl", "family", "buddy_xl", "buddy_family"].includes(value)) return "buddy_max";
  throw new Error("Choose a valid ride category.");
}

function validCoordinate(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function distanceKm(from: [number, number], to: [number, number]): number {
  const toRadians = (degrees: number) => degrees * Math.PI / 180;
  const latitudeDelta = toRadians(to[1] - from[1]);
  const longitudeDelta = toRadians(to[0] - from[0]);
  const a = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(toRadians(from[1])) * Math.cos(toRadians(to[1])) * Math.sin(longitudeDelta / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

Deno.serve(async (req: Request) => {
  const origin = originAllowed(req);
  if (req.method === "OPTIONS") return response({}, 200, origin || "null");
  if (!origin) return response({ error: "Origin not allowed" }, 403, "null");
  if (req.method !== "POST") return response({ error: "Method not allowed" }, 405, origin);

  try {
    const authorization = req.headers.get("Authorization");
    const token = authorization?.replace(/^\s*Bearer\s+/i, "");
    if (!token) return response({ error: "Authentication required" }, 401, origin);

    const userClient = createClient(url, anon, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: { user }, error: authError } = await userClient.auth.getUser(token);
    if (authError || !user) return response({ error: "Authentication required" }, 401, origin);

    const body = await req.json();
    const pickup = body?.pickup;
    const dropoff = body?.dropoff;
    if (
      !validCoordinate(pickup?.lng, -180, 180) ||
      !validCoordinate(pickup?.lat, -90, 90) ||
      !validCoordinate(dropoff?.lng, -180, 180) ||
      !validCoordinate(dropoff?.lat, -90, 90) ||
      (pickup.lng === 0 && pickup.lat === 0) ||
      (dropoff.lng === 0 && dropoff.lat === 0)
    ) {
      return response({ error: "Choose valid pickup and destination coordinates." }, 400, origin);
    }

    const { data: zones, error: zonesError } = await admin
      .from("service_zones")
      .select("latitude,longitude,radius_km")
      .eq("is_active", true);
    if (zonesError) return response({ error: "Service-area coverage is unavailable." }, 503, origin);
    if (!zones?.length) return response({ error: "No active service areas are configured." }, 503, origin);
    const isCovered = (point: [number, number]) => zones.some((zone) => {
      const latitude = Number(zone.latitude);
      const longitude = Number(zone.longitude);
      const radiusKm = Number(zone.radius_km);
      return Number.isFinite(latitude) && Number.isFinite(longitude) && Number.isFinite(radiusKm)
        && radiusKm > 0 && distanceKm(point, [longitude, latitude]) <= radiusKm;
    });
    if (!isCovered([pickup.lng, pickup.lat]) || !isCovered([dropoff.lng, dropoff.lat])) {
      return response({ error: "Pickup and destination must be inside active service areas." }, 400, origin);
    }

    const tomtomKey = Deno.env.get("TOMTOM_API_KEY");
    if (!tomtomKey) throw new Error("The fare service is not configured with a TomTom API key.");

    const routeUrl = new URL(
      `https://api.tomtom.com/routing/1/calculateRoute/${pickup.lat},${pickup.lng}:${dropoff.lat},${dropoff.lng}/json`,
    );
    routeUrl.searchParams.set("key", tomtomKey);
    routeUrl.searchParams.set("routeType", "fastest");
    routeUrl.searchParams.set("traffic", "true");
    const routeResponse = await fetch(routeUrl);
    if (!routeResponse.ok) throw new Error("TomTom could not calculate a route for these locations.");

    const routePayload = await routeResponse.json();
    const route = routePayload.routes?.[0];
    const summary = route?.summary;
    // FIXED: Was legs[0].points only - truncated if TomTom returns multiple legs.
    // Now flatMap ALL legs, dedupe joint point.
    const allPoints: any[] = [];
    for (const leg of route?.legs || []) {
      const pts = leg?.points || [];
      for (const p of pts) {
        const last = allPoints[allPoints.length - 1];
        if (last && last.longitude === p.longitude && last.latitude === p.latitude) continue;
        allPoints.push(p);
      }
    }
    const points = allPoints;
    if (
      !Number.isFinite(summary?.lengthInMeters) ||
      summary.lengthInMeters <= 0 ||
      !Number.isFinite(summary?.travelTimeInSeconds) ||
      !Array.isArray(points) ||
      points.length < 2
    ) {
      throw new Error("TomTom returned an incomplete route.");
    }

    const category = normalizeCategory(body?.category);
    const { data: rule, error: ruleError } = await admin
      .from("fare_rules")
      .select("base_fare,per_km,per_minute,min_fare")
      .eq("category", category)
      .eq("active", true)
      .single();
    if (ruleError) throw ruleError;
    if (!rule) throw new Error(`No active fare rule exists for ${category}.`);

    const distanceKmVal = summary.lengthInMeters / 1000;
    const durationMin = summary.travelTimeInSeconds / 60;
    const fare = Math.round(Math.max(
      Number(rule.base_fare) + Number(rule.per_km) * distanceKmVal + Number(rule.per_minute) * durationMin,
      Number(rule.min_fare),
    ));
    if (!Number.isFinite(fare) || fare <= 0) throw new Error("The fare rule produced an invalid fare.");

    const quoteId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    // FIXED: Was inserting buddyride_commission / commission_rate / driver_earnings -
    // if ANY column missing in fare_quotes, whole quote fails = 0 bookings.
    // Now: try full, auto-retry minimal.
    const fullQuote: any = {
      id: quoteId,
      passenger_id: user.id,
      ride_category: category,
      pickup_lng: pickup.lng,
      pickup_lat: pickup.lat,
      dropoff_lng: dropoff.lng,
      dropoff_lat: dropoff.lat,
      distance_km: distanceKmVal,
      duration_min: durationMin,
      fare,
      booking_fee: 0,
      total_fare: fare,
      commission_rate: 0,
      buddyride_commission: 0,
      driver_earnings: fare,
      expires_at: expiresAt,
    };
    const minimalQuote: any = {
      id: quoteId,
      passenger_id: user.id,
      ride_category: category,
      pickup_lng: pickup.lng,
      pickup_lat: pickup.lat,
      dropoff_lng: dropoff.lng,
      dropoff_lat: dropoff.lat,
      distance_km: distanceKmVal,
      duration_min: durationMin,
      fare,
      total_fare: fare,
      expires_at: expiresAt,
    };
    let quoteError: any = null;
    const first = await admin.from("fare_quotes").insert(fullQuote);
    quoteError = first.error;
    if (quoteError && /Could not find.*column|column.*does not exist/i.test(String(quoteError.message || ""))) {
      const second = await admin.from("fare_quotes").insert(minimalQuote);
      quoteError = second.error;
    }
    if (quoteError) throw quoteError;

    return response({
      success: true,
      quote_id: quoteId,
      category,
      distance_km: distanceKmVal,
      duration_min: durationMin,
      total_fare: fare,
      fare,
      geometry: {
        type: "LineString",
        coordinates: points.map((point: { longitude: number; latitude: number }) => [
          point.longitude,
          point.latitude,
        ]),
      },
      expires_at: expiresAt,
      breakdown: {
        base: Number(rule.base_fare),
        per_km: Number(rule.per_km),
        per_minute: Number(rule.per_minute),
        min_fare: Number(rule.min_fare),
      },
    }, 200, origin);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Fare calculation failed.";
    return response({ error: message }, 400, origin);
  }
});