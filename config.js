// =============================================================================
// Personal Network — Configuration
// =============================================================================
// Replace the placeholder values below with your Supabase project credentials
// (Project Settings -> API -> Project URL & anon public key).
//
// Leave these as placeholders to launch directly in Demo Mode (localStorage),
// or configure them anytime to enable live Auth + Postgres sync with RLS.
// =============================================================================

export const CONFIG = {
  SUPABASE_URL: "YOUR_SUPABASE_URL",
  SUPABASE_ANON_KEY: "YOUR_SUPABASE_ANON_KEY",

  // Optional contact identifier sent only as a query parameter hint if needed.
  // Nominatim is invoked solely on explicit user submit and rate-limited to 1 req/sec.
  NOMINATIM_ENDPOINT: "https://nominatim.openstreetmap.org/search",

  // MapLibre GL v5 free vector map styles (OpenStreetMap data via OpenFreeMap)
  // Fallback raster styles are also configured in js/globe.js if vector styles fail.
  MAP_STYLES: {
    light: "https://tiles.openfreemap.org/styles/positron",
    dark: "https://tiles.openfreemap.org/styles/fiord",
  },

  // Number of cards dealt in each 24-hour rotating Add Deck
  ADD_DECK_SIZE: 10,

  // Deck rotation window in milliseconds (24 hours)
  ADD_DECK_INTERVAL_MS: 24 * 60 * 60 * 1000,
};

export function isSupabaseConfigured() {
  return Boolean(
    CONFIG.SUPABASE_URL &&
      CONFIG.SUPABASE_ANON_KEY &&
      CONFIG.SUPABASE_URL.startsWith("https://") &&
      !CONFIG.SUPABASE_URL.includes("YOUR_SUPABASE_URL") &&
      !CONFIG.SUPABASE_ANON_KEY.includes("YOUR_SUPABASE_ANON_KEY")
  );
}
