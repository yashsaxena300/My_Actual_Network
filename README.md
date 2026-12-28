# Personal Network — iPad-First 3D Globe CRM

A zero-build, static-exportable personal CRM PWA built with Vanilla HTML, CSS, ES Modules, MapLibre GL JS (v5 3D globe), Lucide Icons, OpenStreetMap Nominatim geocoding, and Supabase Postgres with Row-Level Security (RLS).

## Features
- **Interactive 3D Globe:** MapLibre GL JS v5 globe projection with clustered city pins zoomed out, individual initials avatars with automatic status indicators zoomed in, and a same-city picker modal for overlapping pins.
- **Bottom Sheet → Full-Screen Profile Card:** Pointer/touch-draggable sheet with 3 snap states (closed, ~42% peek, ~96% full screen), auto-saving markdown scratchpad, chronological dated notes log (auto-updates `last_contacted_at`), tags, social links, follow-up cadence, and location pin editor.
- **Automatic Status Calculation:** Active (`<= 0.6× cadence`), Check In Soon (`0.6×–1.0× cadence`), and Overdue (`> cadence` or never contacted).
- **24-Hour Rotating Add Deck:** Deals 10 candidates at a time with a live `HH:MM:SS` countdown timer. Unactioned cards automatically cycle to the back of the queue when the timer resets.
- **Unmapped Tray & Rate-Limited Geocoding:** Assign cities via OpenStreetMap Nominatim on explicit submit only (strictly rate-limited to max 1 req/sec, never autocomplete on keystroke).
- **Client-Side Archive Importers:** LinkedIn `Connections.csv` parser (handles Notes preamble and quoted fields) + multi-file Instagram JSON parser (`followers*.json` & `following.json` cross-referenced for mutuals) + full JSON backup export/import.
- **Adaptive Light / Dark Mode:** Mirrors system `@media (prefers-color-scheme: dark)` with an optional override in Settings.
- **Demo Mode & Supabase Auth:** Works immediately out of the box with `localStorage` mock data until Supabase credentials are configured.

## Local Preview
Serve the directory with any static HTTP server (ES modules require HTTP rather than `file://`):

```bash
python3 -m http.server 8080
```

Then open `http://localhost:8080`.

## Connecting Supabase (Live Sync + RLS)
1. Create a free Supabase project.
2. Open the **SQL Editor** and run [`supabase_schema.sql`](./supabase_schema.sql).
3. Copy your **Project URL** and **anon public key** from **Project Settings → API** into [`config.js`](./config.js).
4. In **Authentication → URL Configuration**, add your deployed site URL (and `http://localhost:8080` for local testing) to Redirect URLs so Email Magic Links work.

## Deploying
The app has no build step and deploys directly to **GitHub Pages** or **Cloudflare Pages** as static files.
