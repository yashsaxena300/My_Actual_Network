// ============================================================================
// Personal Network — MapLibre GL JS v5 3D Globe Controller
// Features:
//  - True 3D globe projection (map.setProjection({ type: 'globe' }) on style.load)
//  - Adaptive Light / Dark basemap synced with prefers-color-scheme & theme override
//  - Free OSM-backed OpenFreeMap vector tiles with fallback to CARTO raster tiles
//  - GeoJSON clustering (count pins zoomed out -> initials avatars zoomed in)
//  - Same-city cluster picker callback when contacts share identical coordinates
//  - Smooth flyTo with bottom-sheet padding offset
// ============================================================================

import { CONFIG } from "../config.js";
import {
  computeStatus,
  escapeHtml,
  getAvatarColor,
  getInitials,
  hasCoordinates,
} from "./utils.js";

const SOURCE_ID = "contacts-source";

function buildRasterFallbackStyle(isDark) {
  const tileBase = isDark
    ? "https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png"
    : "https://basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png";
  return {
    version: 8,
    sources: {
      "carto-raster": {
        type: "raster",
        tiles: [tileBase],
        tileSize: 256,
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> &copy; <a href="https://carto.com/attributions" target="_blank" rel="noopener">CARTO</a>',
      },
    },
    layers: [
      {
        id: "carto-raster-layer",
        type: "raster",
        source: "carto-raster",
        minzoom: 0,
        maxzoom: 19,
      },
    ],
  };
}

export class GlobeController {
  constructor(containerId, callbacks = {}) {
    this.containerId = containerId;
    this.onSelectContact = callbacks.onSelectContact || (() => {});
    this.onSelectCluster = callbacks.onSelectCluster || (() => {});

    this.map = null;
    this.contacts = [];
    this.selectedId = null;
    this.currentIsDark = this.detectIsDark();
    this.usingFallback = false;
    this.styleReady = false;
    this.markers = new Map();
    this.syncQueued = false;
    this.idleSpinActive = false;
    this.idleSpinRaf = null;
  }

  detectIsDark() {
    const explicit = document.documentElement.getAttribute("data-theme");
    if (explicit === "dark") return true;
    if (explicit === "light") return false;
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  }

  init() {
    if (!window.maplibregl) {
      throw new Error("MapLibre GL JS failed to load.");
    }

    const styleUrl = this.currentIsDark ? CONFIG.MAP_STYLES.dark : CONFIG.MAP_STYLES.light;

    this.map = new window.maplibregl.Map({
      container: this.containerId,
      style: styleUrl,
      center: [-38, 28],
      zoom: 1.75,
      minZoom: 0.9,
      maxZoom: 16,
      attributionControl: false,
      pitchWithRotate: true,
      dragRotate: true,
    });

    this.map.addControl(
      new window.maplibregl.AttributionControl({
        compact: true,
      }),
      "bottom-right"
    );

    this.map.on("style.load", () => {
      this.applyGlobeProjection();
      this.ensureDataSource();
      this.styleReady = true;
      this.scheduleMarkerSync();
    });

    this.map.on("error", (e) => {
      // If primary vector style cannot load (e.g., transient CDN block), switch cleanly to CARTO raster
      if (!this.usingFallback && !this.styleReady && e?.error) {
        this.usingFallback = true;
        this.map.setStyle(buildRasterFallbackStyle(this.currentIsDark));
      }
    });

    this.map.on("sourcedata", (e) => {
      if (e.sourceId === SOURCE_ID && e.isSourceLoaded) {
        this.scheduleMarkerSync();
      }
    });

    this.map.on("move", () => this.scheduleMarkerSync());
    this.map.on("moveend", () => this.scheduleMarkerSync());
    this.map.on("zoomend", () => this.scheduleMarkerSync());
    this.map.on("idle", () => this.scheduleMarkerSync());

    // Stop ambient rotation as soon as user interacts
    const stopSpin = () => this.stopIdleSpin();
    this.map.on("mousedown", stopSpin);
    this.map.on("touchstart", stopSpin);
    this.map.on("wheel", stopSpin);

    // Watch system color scheme changes
    if (window.matchMedia) {
      const mq = window.matchMedia("(prefers-color-scheme: dark)");
      mq.addEventListener?.("change", () => this.syncTheme());
    }
  }

  applyGlobeProjection() {
    try {
      this.map.setProjection({ type: "globe" });
    } catch (err) {
      console.warn("Globe projection not supported:", err);
    }

    // Subtle atmospheric horizon for depth
    try {
      if (typeof this.map.setSky === "function") {
        if (this.currentIsDark) {
          this.map.setSky({
            "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 0.9, 5, 0.7, 7, 0],
            "sky-color": "#0b1a2c",
            "horizon-color": "#134e4a",
          });
        } else {
          this.map.setSky({
            "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 0.85, 5, 0.55, 7, 0],
            "sky-color": "#8ec5e8",
            "horizon-color": "#eaf4fb",
          });
        }
      }
    } catch {
      // Optional visual enhancement
    }
  }

  syncTheme() {
    if (!this.map) return;
    const isDark = this.detectIsDark();
    if (isDark === this.currentIsDark) return;
    this.currentIsDark = isDark;
    this.styleReady = false;
    this.clearMarkers();

    const nextStyle = this.usingFallback
      ? buildRasterFallbackStyle(isDark)
      : isDark
      ? CONFIG.MAP_STYLES.dark
      : CONFIG.MAP_STYLES.light;

    this.map.setStyle(nextStyle);
  }

  buildGeoJson() {
    const features = this.contacts.filter(hasCoordinates).map((c) => {
      const status = computeStatus(c);
      return {
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: [Number(c.lng), Number(c.lat)],
        },
        properties: {
          id: c.id,
          full_name: c.full_name,
          initials: getInitials(c.full_name),
          color: getAvatarColor(c.full_name),
          city_label: c.city_label || "",
          status_key: status.key,
          is_mutual: Boolean(c.is_mutual),
        },
      };
    });

    return { type: "FeatureCollection", features };
  }

  ensureDataSource() {
    const data = this.buildGeoJson();
    const existing = this.map.getSource(SOURCE_ID);

    if (existing) {
      existing.setData(data);
      return;
    }

    this.map.addSource(SOURCE_ID, {
      type: "geojson",
      data,
      cluster: true,
      clusterMaxZoom: 11,
      clusterRadius: 50,
    });

    // Invisible anchor circle layer enables MapLibre querySourceFeatures cleanly
    this.map.addLayer({
      id: "contacts-query-layer",
      type: "circle",
      source: SOURCE_ID,
      paint: {
        "circle-radius": 1,
        "circle-opacity": 0,
      },
    });
  }

  setContacts(contacts) {
    this.contacts = Array.isArray(contacts) ? contacts : [];
    if (!this.map || !this.styleReady) return;
    this.ensureDataSource();
    // Wait a tick for cluster worker to recompute
    setTimeout(() => this.scheduleMarkerSync(), 40);
  }

  setSelectedContact(contactId) {
    this.selectedId = contactId || null;
    for (const [key, entry] of this.markers.entries()) {
      if (key.startsWith("pin:")) {
        const id = key.slice(4);
        entry.el.classList.toggle("is-selected", id === this.selectedId);
      }
    }
  }

  scheduleMarkerSync() {
    if (this.syncQueued || !this.map || !this.styleReady) return;
    this.syncQueued = true;
    requestAnimationFrame(() => {
      this.syncQueued = false;
      this.syncMarkers();
    });
  }

  clearMarkers() {
    for (const entry of this.markers.values()) {
      entry.marker.remove();
    }
    this.markers.clear();
  }

  syncMarkers() {
    if (!this.map || !this.styleReady || !this.map.getSource(SOURCE_ID)) return;

    const features = this.map.querySourceFeatures(SOURCE_ID);
    const seen = new Map();

    for (const f of features) {
      if (!f?.geometry?.coordinates) continue;
      const props = f.properties || {};
      const key = props.cluster ? `cluster:${props.cluster_id}` : `pin:${props.id}`;
      if (!seen.has(key)) {
        seen.set(key, f);
      }
    }

    // Remove stale markers
    for (const [key, entry] of this.markers.entries()) {
      if (!seen.has(key)) {
        entry.marker.remove();
        this.markers.delete(key);
      }
    }

    // Add or update active markers
    for (const [key, f] of seen.entries()) {
      const coords = f.geometry.coordinates;
      const props = f.properties || {};

      if (this.markers.has(key)) {
        const existing = this.markers.get(key);
        existing.marker.setLngLat(coords);
        if (key.startsWith("pin:")) {
          const isSelected = props.id === this.selectedId;
          existing.el.classList.toggle("is-selected", isSelected);
          const dot = existing.el.querySelector(".pin-status-dot");
          if (dot) {
            dot.className = `pin-status-dot ${props.status_key}`;
          }
        }
        continue;
      }

      if (props.cluster) {
        const el = this.createClusterElement(props, coords);
        const marker = new window.maplibregl.Marker({
          element: el,
          anchor: "center",
          opacity: "1",
          opacityWhenCovered: "0",
        })
          .setLngLat(coords)
          .addTo(this.map);
        this.markers.set(key, { marker, el });
      } else {
        const el = this.createPinElement(props);
        const marker = new window.maplibregl.Marker({
          element: el,
          anchor: "center",
          opacity: "1",
          opacityWhenCovered: "0",
        })
          .setLngLat(coords)
          .addTo(this.map);
        this.markers.set(key, { marker, el });
      }
    }
  }

  createClusterElement(props, coords) {
    const count = Number(props.point_count) || 2;
    const size = count >= 20 ? 52 : count >= 8 ? 46 : 42;
    const el = document.createElement("button");
    el.type = "button";
    el.className = "globe-marker-outer";
    el.setAttribute("aria-label", `Cluster of ${count} contacts`);
    el.innerHTML = `<span class="globe-marker-cluster-inner" style="width:${size}px;height:${size}px;">${count}</span>`;

    el.addEventListener("click", (e) => {
      e.stopPropagation();
      this.handleClusterClick(props.cluster_id, coords, count);
    });

    return el;
  }

  async handleClusterClick(clusterId, coords, count) {
    const source = this.map.getSource(SOURCE_ID);
    if (!source) return;

    try {
      const leaves = await source.getClusterLeaves(clusterId, Math.min(count, 50), 0);
      const leafContacts = leaves
        .map((l) => this.contacts.find((c) => c.id === l.properties?.id))
        .filter(Boolean);

      // If all contacts in this cluster live at essentially the same coordinate (same city),
      // open the clean city picker modal instead of zooming forever!
      const uniqueCoordKeys = new Set(
        leafContacts.map((c) => `${Number(c.lat).toFixed(2)},${Number(c.lng).toFixed(2)}`)
      );

      if (uniqueCoordKeys.size <= 1 || this.map.getZoom() >= 9.5) {
        const cityTitle =
          leafContacts.find((c) => c.city_label)?.city_label || "Contacts here";
        this.onSelectCluster(leafContacts, cityTitle);
        return;
      }

      const expansionZoom = await source.getClusterExpansionZoom(clusterId);
      this.map.flyTo({
        center: coords,
        zoom: Math.min(Math.max(expansionZoom + 0.6, this.map.getZoom() + 1.8), 11.5),
        duration: 850,
        essential: true,
      });
    } catch {
      this.map.flyTo({
        center: coords,
        zoom: Math.min(this.map.getZoom() + 2, 11),
        duration: 750,
      });
    }
  }

  createPinElement(props) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = "globe-marker-outer";
    if (props.id === this.selectedId) el.classList.add("is-selected");
    el.setAttribute("aria-label", `${props.full_name}${props.city_label ? ", " + props.city_label : ""}`);

    const firstName = String(props.full_name || "").split(/\s+/)[0] || props.full_name;
    el.innerHTML = `
      <span class="globe-marker-pin-inner">
        <span class="pin-avatar" style="background:${escapeHtml(props.color)};">
          ${escapeHtml(props.initials)}
          <span class="pin-status-dot ${escapeHtml(props.status_key)}"></span>
        </span>
        <span class="pin-label">${escapeHtml(firstName)}</span>
      </span>
    `;

    el.addEventListener("click", (e) => {
      e.stopPropagation();
      this.onSelectContact(props.id);
    });

    return el;
  }

  flyToContact(contact, { bottomPadding = 0, zoom = null } = {}) {
    if (!this.map || !hasCoordinates(contact)) return;
    this.stopIdleSpin();
    const targetZoom = zoom ?? Math.max(this.map.getZoom(), 4.2);
    this.map.flyTo({
      center: [Number(contact.lng), Number(contact.lat)],
      zoom: Math.min(targetZoom, 10.5),
      padding: { top: 96, bottom: bottomPadding, left: 20, right: 20 },
      duration: 950,
      essential: true,
    });
  }

  setBottomPadding(bottomPx = 0) {
    if (!this.map) return;
    this.map.easeTo({
      padding: { top: 96, bottom: bottomPx, left: 20, right: 20 },
      duration: 320,
    });
  }

  zoomIn() {
    this.stopIdleSpin();
    this.map?.zoomIn({ duration: 300 });
  }

  zoomOut() {
    this.stopIdleSpin();
    this.map?.zoomOut({ duration: 300 });
  }

  resetView() {
    this.stopIdleSpin();
    this.map?.flyTo({
      center: [-38, 28],
      zoom: 1.75,
      pitch: 0,
      bearing: 0,
      padding: { top: 60, bottom: 0, left: 0, right: 0 },
      duration: 900,
    });
  }

  startIdleSpin() {
    if (this.idleSpinActive || !this.map) return;
    this.idleSpinActive = true;
    const step = () => {
      if (!this.idleSpinActive || !this.map) return;
      const center = this.map.getCenter();
      this.map.jumpTo({ center: [center.lng - 0.08, center.lat] });
      this.idleSpinRaf = requestAnimationFrame(step);
    };
    this.idleSpinRaf = requestAnimationFrame(step);
  }

  stopIdleSpin() {
    this.idleSpinActive = false;
    if (this.idleSpinRaf) {
      cancelAnimationFrame(this.idleSpinRaf);
      this.idleSpinRaf = null;
    }
  }
}
