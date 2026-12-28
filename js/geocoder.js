// ============================================================================
// Personal Network — Rate-Limited OpenStreetMap Nominatim Geocoder
// Triggered ONLY on explicit user submit (never autocomplete on keystroke).
// Strictly enforces >= 1.1 seconds between outgoing requests.
// ============================================================================

import { CONFIG } from "../config.js";

const MIN_INTERVAL_MS = 1100;
let lastRequestAt = 0;
let queueTail = Promise.resolve();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildCompactLabel(result, fallbackQuery) {
  const addr = result.address || {};
  const locality =
    addr.city ||
    addr.town ||
    addr.village ||
    addr.municipality ||
    addr.county ||
    "";
  const state = addr.state || addr.region || "";
  const countryCode = (addr.country_code || "").toUpperCase();
  const country = addr.country || "";

  if (locality) {
    if (countryCode === "US" && state) {
      return `${locality}, ${abbreviateUsState(state) || state}`;
    }
    if (country) {
      return `${locality}, ${country}`;
    }
    return locality;
  }

  if (result.display_name) {
    const parts = result.display_name.split(",").map((p) => p.trim());
    if (parts.length >= 2) {
      return `${parts[0]}, ${parts[parts.length - 1]}`;
    }
    return parts[0];
  }

  return fallbackQuery.trim();
}

const US_STATES = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA",
  colorado: "CO", connecticut: "CT", delaware: "DE", florida: "FL", georgia: "GA",
  hawaii: "HI", idaho: "ID", illinois: "IL", indiana: "IN", iowa: "IA",
  kansas: "KS", kentucky: "KY", louisiana: "LA", maine: "ME", maryland: "MD",
  massachusetts: "MA", michigan: "MI", minnesota: "MN", mississippi: "MS",
  missouri: "MO", montana: "MT", nebraska: "NE", nevada: "NV",
  "new hampshire": "NH", "new jersey": "NJ", "new mexico": "NM", "new york": "NY",
  "north carolina": "NC", "north dakota": "ND", ohio: "OH", oklahoma: "OK",
  oregon: "OR", pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC",
  "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT", vermont: "VT",
  virginia: "VA", washington: "WA", "west virginia": "WV", wisconsin: "WI",
  wyoming: "WY", "district of columbia": "DC",
};

function abbreviateUsState(name) {
  return US_STATES[String(name || "").toLowerCase()] || "";
}

/**
 * Geocode a city/region string via Nominatim (max 1 req/sec).
 * Returns { lat, lng, city_label, display_name } or throws an Error.
 */
export function geocodeCity(query) {
  const cleaned = String(query || "").trim();
  if (!cleaned) {
    return Promise.reject(new Error("Please enter a city or region."));
  }

  const run = async () => {
    const wait = Math.max(0, lastRequestAt + MIN_INTERVAL_MS - Date.now());
    if (wait > 0) await sleep(wait);
    lastRequestAt = Date.now();

    const params = new URLSearchParams({
      format: "json",
      limit: "1",
      addressdetails: "1",
      q: cleaned,
    });

    const res = await fetch(`${CONFIG.NOMINATIM_ENDPOINT}?${params.toString()}`, {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
    });

    if (res.status === 429) {
      throw new Error("Geocoder rate limit hit. Please wait a second and try again.");
    }
    if (!res.ok) {
      throw new Error(`Geocoding service returned HTTP ${res.status}.`);
    }

    const data = await res.json();
    if (!Array.isArray(data) || data.length === 0) {
      throw new Error(`No location found for "${cleaned}". Try adding a state or country.`);
    }

    const first = data[0];
    const lat = Number(first.lat);
    const lng = Number(first.lon);

    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      throw new Error("Location coordinates could not be parsed.");
    }

    return {
      lat,
      lng,
      city_label: buildCompactLabel(first, cleaned),
      display_name: first.display_name || cleaned,
    };
  };

  // Serialize requests so even rapid clicks stay strictly <= 1 req/sec
  const resultPromise = queueTail.then(run, run);
  queueTail = resultPromise.catch(() => {});
  return resultPromise;
}
