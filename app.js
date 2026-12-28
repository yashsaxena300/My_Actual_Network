// ============================================================================
// Personal Network — Main App Controller (ES Module)
// ============================================================================

import { geocodeCity } from "./js/geocoder.js";
import { GlobeController } from "./js/globe.js";
import { BottomSheetController } from "./js/bottom-sheet.js";
import {
  parseInstagramFiles,
  parseLinkedInCsv,
  validateBackupPayload,
} from "./js/importers.js";
import { NetworkStore } from "./js/store.js";
import {
  computeStatus,
  debounce,
  escapeHtml,
  formatCountdown,
  formatDateTime,
  formatDateWithTime,
  formatSourceLabel,
  getAvatarColor,
  getInitials,
  hasCoordinates,
  refreshIcons,
  renderMarkdownLite,
  safeUrl,
  toDatetimeLocalValue,
} from "./js/utils.js";

class PersonalNetworkApp {
  constructor() {
    this.store = new NetworkStore();
    this.globe = null;
    this.sheet = null;

    this.activeFilter = "all";
    this.selectedContactId = null;
    this.openDrawerId = null;
    this.scratchpadMode = "edit"; // "edit" | "preview"
    this.selectedNoteType = "note";
    this.pendingDeleteContactId = null;
    this.countdownTimer = null;
    this.searchQuery = "";

    this.saveScratchpadDebounced = debounce(async (contactId, value, statusEl) => {
      try {
        await this.store.updateContact(contactId, { scratchpad_md: value });
        if (statusEl) {
          statusEl.textContent = "Saved just now";
          statusEl.classList.add("is-saved");
        }
      } catch {
        if (statusEl) {
          statusEl.textContent = "Save failed";
          statusEl.classList.remove("is-saved");
        }
      }
    }, 480);
  }

  async init() {
    // Apply theme immediately to avoid flash
    this.store.setThemePref(this.store.getThemePref());

    // Register service worker for installable PWA experience
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }

    // Wait briefly for deferred CDN globals (maplibre-gl, lucide)
    await this.waitForGlobals();

    // Initialize 3D Globe
    this.globe = new GlobeController("globe-container", {
      onSelectContact: (id) => this.openContactSheet(id, "peek"),
      onSelectCluster: (contacts, cityTitle) => this.openClusterModal(contacts, cityTitle),
    });

    try {
      this.globe.init();
    } catch (err) {
      console.error(err);
      this.showToast("Could not initialize 3D globe.");
    }

    // Initialize Bottom Sheet controller
    this.sheet = new BottomSheetController(
      document.getElementById("profile-sheet"),
      document.getElementById("sheet-drag-zone"),
      document.getElementById("sheet-backdrop"),
      {
        onStateChange: (state, peekHeight) => {
          this.handleSheetStateChange(state, peekHeight);
        },
      }
    );

    // Subscribe to data updates
    this.store.subscribe(() => this.onStoreChange());

    // Bind static UI listeners
    this.bindUI();

    // Bootstrap Auth or Demo Mode
    const boot = await this.store.bootstrap();
    if (boot.ready) {
      this.hideAuthOverlay();
      this.onStoreChange();
      this.startDeckCountdown();
      this.syncDemoCleanupPopup({ allowOpen: true });
    } else {
      this.globe?.startIdleSpin();
      this.showAuthOverlay({ configured: boot.configured });
    }

    refreshIcons();
  }

  syncDemoCleanupPopup({ allowOpen = false } = {}) {
    const modal = document.getElementById("demo-cleanup-modal");
    if (!modal) return;

    if (!this.store.hasDemoData()) {
      modal.classList.add("hidden");
      modal.remove();
      return;
    }

    const counts = this.store.getDemoCounts();
    const desc = document.getElementById("demo-cleanup-desc");
    if (desc) {
      desc.textContent = `Found ${counts.contacts} demo contacts and ${counts.candidates} demo Add Deck cards. Remove them cleanly while keeping all of your real imported connections, notes, and pins.`;
    }

    if (allowOpen && !this.demoCleanupDismissed) {
      modal.classList.remove("hidden");
      refreshIcons();
    }
  }

  async waitForGlobals(timeoutMs = 6000) {
    const start = Date.now();
    while (!window.maplibregl && Date.now() - start < timeoutMs) {
      await new Promise((r) => setTimeout(r, 40));
    }
  }

  // ---------------------------------------------------------------------------
  // Reactive Rendering
  // ---------------------------------------------------------------------------
  onStoreChange() {
    this.updateTopChrome();
    this.updateGlobeData();

    if (this.openDrawerId === "drawer-deck") this.renderDeckDrawer();
    if (this.openDrawerId === "drawer-unmapped") this.renderUnmappedDrawer();
    if (this.openDrawerId === "drawer-settings") this.renderSettingsDrawer();

    // Keep selected contact sheet status badges in sync without clobbering active typing
    if (this.selectedContactId && this.sheet.state !== "closed") {
      const contact = this.store.getContactById(this.selectedContactId);
      if (!contact) {
        this.sheet.close();
        this.selectedContactId = null;
      } else {
        this.syncSheetBadges(contact);
      }
    }

    this.syncDemoCleanupPopup({ allowOpen: false });
  }

  getFilteredContacts() {
    return this.store.contacts.filter((c) => {
      if (this.activeFilter === "all") return true;
      if (this.activeFilter === "mutuals") return Boolean(c.is_mutual);
      const status = computeStatus(c);
      return status.key === this.activeFilter;
    });
  }

  updateTopChrome() {
    const contacts = this.store.contacts;
    let active = 0;
    let soon = 0;
    let overdue = 0;
    let mutuals = 0;
    let mapped = 0;

    for (const c of contacts) {
      const s = computeStatus(c);
      if (s.key === "active") active++;
      else if (s.key === "soon") soon++;
      else overdue++;
      if (c.is_mutual) mutuals++;
      if (hasCoordinates(c)) mapped++;
    }

    const deckCount = this.store.getDeckCandidates().length;
    const unmappedCount = this.store.getUnmappedContacts().length;

    const setText = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(val);
    };

    setText("count-all", contacts.length);
    setText("count-active", active);
    setText("count-soon", soon);
    setText("count-overdue", overdue);
    setText("count-mutuals", mutuals);
    setText("globe-stats-text", `${mapped} mapped`);

    const deckBadge = document.getElementById("badge-deck-count");
    if (deckBadge) {
      deckBadge.textContent = String(deckCount);
      deckBadge.classList.toggle("is-zero", deckCount === 0);
    }

    const unmappedBadge = document.getElementById("badge-unmapped-count");
    if (unmappedBadge) {
      unmappedBadge.textContent = String(unmappedCount);
      unmappedBadge.classList.toggle("is-zero", unmappedCount === 0);
      unmappedBadge.classList.toggle("is-amber", unmappedCount > 0);
    }

    const demoBadge = document.getElementById("demo-badge");
    if (demoBadge) {
      demoBadge.classList.toggle("hidden", this.store.mode !== "demo");
    }
  }

  updateGlobeData() {
    if (!this.globe) return;
    const filtered = this.getFilteredContacts();
    this.globe.setContacts(filtered);
    this.globe.setSelectedContact(this.selectedContactId);
  }

  // ---------------------------------------------------------------------------
  // Event Binding
  // ---------------------------------------------------------------------------
  bindUI() {
    // Filter chips
    document.querySelectorAll("#filter-row .filter-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        this.activeFilter = chip.dataset.filter || "all";
        document.querySelectorAll("#filter-row .filter-chip").forEach((el) => {
          el.classList.toggle("is-active", el === chip);
        });
        this.updateGlobeData();
      });
    });

    // Search input + Cmd/Ctrl+K
    const searchInput = document.getElementById("search-input");
    const searchClear = document.getElementById("search-clear");
    const searchResults = document.getElementById("search-results");

    searchInput?.addEventListener("input", () => {
      this.searchQuery = searchInput.value;
      searchClear?.classList.toggle("hidden", !this.searchQuery);
      this.renderSearchResults();
    });

    searchInput?.addEventListener("focus", () => {
      if (searchInput.value.trim()) this.renderSearchResults();
    });

    searchClear?.addEventListener("click", () => {
      searchInput.value = "";
      this.searchQuery = "";
      searchClear.classList.add("hidden");
      searchResults?.classList.add("hidden");
      searchInput.focus();
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest("#search-wrap")) {
        searchResults?.classList.add("hidden");
      }
    });

    // Keyboard shortcuts
    document.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchInput?.focus();
        searchInput?.select();
      } else if (e.key === "Escape") {
        if (!document.getElementById("cluster-modal").classList.contains("hidden")) {
          this.closeClusterModal();
        } else if (!document.getElementById("add-contact-modal").classList.contains("hidden")) {
          this.closeAddContactModal();
        } else if (this.openDrawerId) {
          this.closeDrawers();
        } else if (this.sheet.state !== "closed") {
          this.sheet.close();
        } else {
          searchResults?.classList.add("hidden");
        }
      }
    });

    // Top Action Buttons
    document.getElementById("btn-open-deck")?.addEventListener("click", () => {
      this.openDrawer("drawer-deck");
    });
    document.getElementById("btn-open-unmapped")?.addEventListener("click", () => {
      this.openDrawer("drawer-unmapped");
    });
    document.getElementById("btn-open-settings")?.addEventListener("click", () => {
      this.openDrawer("drawer-settings");
    });
    document.getElementById("btn-open-add-contact")?.addEventListener("click", () => {
      this.openAddContactModal();
    });

    // Globe zoom/reset controls
    document.getElementById("btn-zoom-in")?.addEventListener("click", () => this.globe?.zoomIn());
    document.getElementById("btn-zoom-out")?.addEventListener("click", () => this.globe?.zoomOut());
    document.getElementById("btn-reset-globe")?.addEventListener("click", () => this.globe?.resetView());

    // Sheet header buttons
    document.getElementById("btn-sheet-expand")?.addEventListener("click", () => {
      this.sheet.toggleExpand();
    });
    document.getElementById("btn-sheet-close")?.addEventListener("click", () => {
      this.sheet.close();
    });

    // Drawer close buttons & backdrop
    document.querySelectorAll("[data-close-drawer]").forEach((btn) => {
      btn.addEventListener("click", () => this.closeDrawers());
    });
    document.getElementById("drawer-backdrop")?.addEventListener("click", () => {
      this.closeDrawers();
    });

    // Cluster modal
    document.getElementById("btn-close-cluster-modal")?.addEventListener("click", () => {
      this.closeClusterModal();
    });
    document.getElementById("cluster-modal")?.addEventListener("click", (e) => {
      if (e.target.id === "cluster-modal") this.closeClusterModal();
    });

    // Manual Add Contact Modal
    document.getElementById("btn-close-add-modal")?.addEventListener("click", () => {
      this.closeAddContactModal();
    });
    document.getElementById("btn-cancel-add-modal")?.addEventListener("click", () => {
      this.closeAddContactModal();
    });
    document.getElementById("add-contact-modal")?.addEventListener("click", (e) => {
      if (e.target.id === "add-contact-modal") this.closeAddContactModal();
    });
    document.getElementById("add-contact-form")?.addEventListener("submit", (e) => {
      this.handleCreateManualContact(e);
    });

    // Demo Cleanup Popup (auto-removes when no demo contacts remain)
    const hideDemoCleanup = () => {
      this.demoCleanupDismissed = true;
      document.getElementById("demo-cleanup-modal")?.classList.add("hidden");
    };
    document.getElementById("btn-dismiss-demo-cleanup")?.addEventListener("click", hideDemoCleanup);
    document.getElementById("btn-keep-demo-cleanup")?.addEventListener("click", hideDemoCleanup);
    document.getElementById("demo-cleanup-modal")?.addEventListener("click", (e) => {
      if (e.target.id === "demo-cleanup-modal") hideDemoCleanup();
    });
    document.getElementById("btn-confirm-demo-cleanup")?.addEventListener("click", async () => {
      const removed = await this.store.removeDemoData();
      this.demoCleanupDismissed = true;
      const modal = document.getElementById("demo-cleanup-modal");
      if (modal) {
        modal.classList.add("hidden");
        modal.remove();
      }
      this.showToast(
        `Removed ${removed.contacts} demo contacts & ${removed.candidates} demo deck cards`
      );
    });

    // Auth overlay events
    this.bindAuthEvents();
  }

  bindAuthEvents() {
    document.querySelectorAll("[data-auth-tab]").forEach((tab) => {
      tab.addEventListener("click", () => {
        const target = tab.dataset.authTab;
        document.querySelectorAll("[data-auth-tab]").forEach((t) => {
          const active = t === tab;
          t.classList.toggle("is-active", active);
          t.setAttribute("aria-selected", active ? "true" : "false");
        });
        document.getElementById("auth-magic-form")?.classList.toggle("hidden", target !== "magic");
        document
          .getElementById("auth-password-form")
          ?.classList.toggle("hidden", target !== "password");
      });
    });

    document.getElementById("auth-magic-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = document.getElementById("auth-magic-email").value.trim();
      const msg = document.getElementById("auth-message");
      try {
        await this.store.signInWithMagicLink(email);
        this.setAuthMessage("Magic link sent! Check your email to sign in.", "info");
      } catch (err) {
        this.setAuthMessage(err.message || "Could not send magic link.", "error");
        if (msg) msg.classList.remove("hidden");
      }
    });

    let pwAction = "signin";
    document.querySelectorAll("[data-auth-action]").forEach((btn) => {
      btn.addEventListener("click", () => {
        pwAction = btn.dataset.authAction;
      });
    });

    document.getElementById("auth-password-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const email = document.getElementById("auth-pw-email").value.trim();
      const pw = document.getElementById("auth-pw-input").value;
      try {
        if (pwAction === "signup") {
          const res = await this.store.signUpWithPassword(email, pw);
          if (res.signedIn) {
            this.finishAuthLogin();
          } else {
            this.setAuthMessage("Account created! Confirm your email, then sign in.", "info");
          }
        } else {
          await this.store.signInWithPassword(email, pw);
          this.finishAuthLogin();
        }
      } catch (err) {
        this.setAuthMessage(err.message || "Authentication failed.", "error");
      }
    });

    document.getElementById("btn-enter-demo")?.addEventListener("click", () => {
      this.store.enterDemoMode();
      this.globe?.stopIdleSpin();
      this.hideAuthOverlay();
      this.startDeckCountdown();
      this.showToast("Exploring Demo Mode (saved locally)");
    });
  }

  finishAuthLogin() {
    this.globe?.stopIdleSpin();
    this.hideAuthOverlay();
    this.onStoreChange();
    this.startDeckCountdown();
    this.showToast("Signed in & synced with Supabase");
  }

  showAuthOverlay({ configured }) {
    document.getElementById("auth-overlay")?.classList.remove("hidden");
    document
      .getElementById("auth-supabase-section")
      ?.classList.toggle("hidden", !configured);
    document
      .getElementById("auth-unconfigured-note")
      ?.classList.toggle("hidden", configured);
    document.getElementById("auth-message")?.classList.add("hidden");
    refreshIcons();
  }

  hideAuthOverlay() {
    document.getElementById("auth-overlay")?.classList.add("hidden");
  }

  setAuthMessage(text, kind = "info") {
    const el = document.getElementById("auth-message");
    if (!el) return;
    el.textContent = text;
    el.className = `auth-message is-${kind}`;
    el.classList.remove("hidden");
  }

  // ---------------------------------------------------------------------------
  // Search Dropdown
  // ---------------------------------------------------------------------------
  renderSearchResults() {
    const container = document.getElementById("search-results");
    if (!container) return;
    const q = this.searchQuery.trim().toLowerCase();

    if (!q) {
      container.classList.add("hidden");
      return;
    }

    const matches = this.store.contacts
      .filter((c) => {
        const hay = [
          c.full_name,
          c.headline_role,
          c.organization,
          c.city_label,
          c.instagram_handle,
          c.email,
          ...(c.tags || []),
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        return hay.includes(q);
      })
      .slice(0, 12);

    if (matches.length === 0) {
      container.innerHTML = `<div class="search-empty">No contacts matching "${escapeHtml(this.searchQuery)}"</div>`;
      container.classList.remove("hidden");
      return;
    }

    container.innerHTML = matches
      .map((c) => {
        const status = computeStatus(c);
        const mappedText = hasCoordinates(c) ? c.city_label || "Mapped" : "Unmapped";
        return `
          <button type="button" class="search-result-item" data-pick-contact="${escapeHtml(c.id)}">
            <span class="avatar-circle sm" style="background:${escapeHtml(getAvatarColor(c.full_name))};">
              ${escapeHtml(getInitials(c.full_name))}
            </span>
            <span style="flex:1;min-width:0;">
              <span style="display:block;font-weight:650;font-size:14px;color:var(--text-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                ${escapeHtml(c.full_name)}
              </span>
              <span style="display:block;font-size:12px;color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                ${escapeHtml([c.headline_role, c.organization].filter(Boolean).join(" · ") || mappedText)}
              </span>
            </span>
            <span class="badge badge-${status.key}" style="flex-shrink:0;font-size:11px;padding:3px 8px;">
              ${escapeHtml(mappedText)}
            </span>
          </button>
        `;
      })
      .join("");

    container.querySelectorAll("[data-pick-contact]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.pickContact;
        container.classList.add("hidden");
        document.getElementById("search-input")?.blur();
        this.openContactSheet(id, "peek");
      });
    });

    container.classList.remove("hidden");
  }

  // ---------------------------------------------------------------------------
  // Cluster Modal (Same-city contacts picker)
  // ---------------------------------------------------------------------------
  openClusterModal(contacts, cityTitle) {
    const modal = document.getElementById("cluster-modal");
    const title = document.getElementById("cluster-modal-title");
    const body = document.getElementById("cluster-modal-body");
    if (!modal || !title || !body) return;

    title.textContent = `${cityTitle} (${contacts.length})`;
    body.innerHTML = contacts
      .map((c) => {
        const status = computeStatus(c);
        return `
          <button type="button" class="search-result-item" data-cluster-contact="${escapeHtml(c.id)}" style="margin-bottom:4px;border:1px solid var(--border-subtle);background:var(--surface-subtle);">
            <span class="avatar-circle md" style="background:${escapeHtml(getAvatarColor(c.full_name))};">
              ${escapeHtml(getInitials(c.full_name))}
            </span>
            <span style="flex:1;min-width:0;">
              <span style="display:block;font-weight:680;font-size:15px;">${escapeHtml(c.full_name)}</span>
              <span style="display:block;font-size:13px;color:var(--text-secondary);">
                ${escapeHtml([c.headline_role, c.organization].filter(Boolean).join(" · ") || "No role yet")}
              </span>
            </span>
            <span class="badge badge-${status.key}">
              <span class="dot"></span>${escapeHtml(status.label)}
            </span>
          </button>
        `;
      })
      .join("");

    body.querySelectorAll("[data-cluster-contact]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.clusterContact;
        this.closeClusterModal();
        this.openContactSheet(id, "peek");
      });
    });

    modal.classList.remove("hidden");
    refreshIcons();
  }

  closeClusterModal() {
    document.getElementById("cluster-modal")?.classList.add("hidden");
  }

  // ---------------------------------------------------------------------------
  // Bottom Sheet → Full-Screen Profile Card
  // ---------------------------------------------------------------------------
  openContactSheet(contactId, initialState = "peek") {
    const contact = this.store.getContactById(contactId);
    if (!contact) return;

    this.closeDrawers();
    this.selectedContactId = contactId;
    this.pendingDeleteContactId = null;
    this.scratchpadMode = "edit";
    this.selectedNoteType = "note";

    this.renderProfileSheet(contact);
    this.sheet.setState(initialState);
    this.globe?.setSelectedContact(contactId);

    if (hasCoordinates(contact) && initialState === "peek") {
      this.globe?.flyToContact(contact, {
        bottomPadding: this.sheet.getPeekVisibleHeight(),
      });
    }
  }

  handleSheetStateChange(state, peekHeight) {
    const label = document.getElementById("sheet-mode-label");
    const expandBtn = document.getElementById("btn-sheet-expand");
    const globeControls = document.getElementById("globe-controls");

    if (label) {
      label.textContent =
        state === "full" ? "Full Profile" : state === "peek" ? "Swipe up for full card" : "Profile";
    }

    if (expandBtn) {
      expandBtn.innerHTML =
        state === "full"
          ? '<i data-lucide="minimize-2" aria-hidden="true"></i>'
          : '<i data-lucide="maximize-2" aria-hidden="true"></i>';
      refreshIcons();
    }

    if (globeControls) {
      globeControls.style.opacity = state === "closed" ? "1" : "0";
      globeControls.style.pointerEvents = state === "closed" ? "auto" : "none";
    }

    if (state === "closed") {
      this.selectedContactId = null;
      this.globe?.setSelectedContact(null);
      this.globe?.setBottomPadding(0);
    } else if (state === "peek") {
      this.globe?.setBottomPadding(peekHeight);
    }
  }

  syncSheetBadges(contact) {
    const status = computeStatus(contact);
    const badgeEl = document.getElementById("profile-status-badge");
    if (badgeEl) {
      badgeEl.className = `badge badge-${status.key}`;
      badgeEl.innerHTML = `<span class="dot"></span>${escapeHtml(status.label)} · ${escapeHtml(status.detail)}`;
    }
    const cityEl = document.getElementById("profile-city-text");
    if (cityEl) {
      cityEl.textContent = contact.city_label || "Unmapped (no city pin)";
    }
  }

  renderProfileSheet(contact) {
    const host = document.getElementById("profile-sheet-content");
    if (!host) return;

    const status = computeStatus(contact);
    const notes = this.store.getNotesForContact(contact.id);
    const liUrl = safeUrl(contact.linkedin_url);
    const igHandle = contact.instagram_handle ? String(contact.instagram_handle).replace(/^@+/, "") : "";
    const igUrl = igHandle ? `https://instagram.com/${encodeURIComponent(igHandle)}` : "";
    const emailHref = contact.email ? `mailto:${encodeURIComponent(contact.email)}` : "";

    const sourceBadgeClass =
      contact.source === "linkedin"
        ? "badge-linkedin"
        : contact.source === "instagram"
        ? "badge-instagram"
        : contact.source === "both"
        ? "badge-mutual"
        : "badge-neutral";

    const roleOrg = [contact.headline_role, contact.organization].filter(Boolean).join(" · ");

    host.innerHTML = `
      <!-- Header visible in both Peek & Full states -->
      <div class="profile-top">
        <span class="avatar-circle" style="background:${escapeHtml(getAvatarColor(contact.full_name))};">
          ${escapeHtml(getInitials(contact.full_name))}
        </span>
        <div class="profile-identity">
          <h2 class="profile-name">${escapeHtml(contact.full_name)}</h2>
          <p class="profile-role">${escapeHtml(roleOrg || "No role or organization yet")}</p>
          <div class="profile-meta-row">
            <span class="badge badge-${status.key}" id="profile-status-badge">
              <span class="dot"></span>${escapeHtml(status.label)} · ${escapeHtml(status.detail)}
            </span>
            <span class="badge ${sourceBadgeClass}">${escapeHtml(formatSourceLabel(contact.source))}</span>
            ${contact.is_mutual ? '<span class="badge badge-mutual">Mutual</span>' : ""}
          </div>
          <div class="profile-meta-row" style="margin-top:8px;">
            <span class="profile-city-line">
              <i data-lucide="map-pin" aria-hidden="true"></i>
              <span id="profile-city-text">${escapeHtml(contact.city_label || "Unmapped (no city pin)")}</span>
            </span>
          </div>
        </div>
      </div>

      <!-- Quick Action Bar -->
      <div class="quick-actions">
        <button type="button" class="btn btn-primary" id="btn-quick-log-contacted">
          <i data-lucide="check-circle-2" aria-hidden="true"></i>
          Log Contacted
        </button>
        <button type="button" class="btn" id="btn-quick-edit-location">
          <i data-lucide="map-pin" aria-hidden="true"></i>
          Edit Location
        </button>
        <button type="button" class="btn" id="btn-quick-expand">
          <i data-lucide="chevrons-up" aria-hidden="true"></i>
          ${this.sheet.state === "full" ? "Compact" : "Expand"}
        </button>
      </div>

      <p class="sheet-peek-hint">Swipe up or tap Expand for scratchpad, notes log &amp; profile details</p>

      <!-- Full Screen Details -->
      <div class="sheet-full-only">
        <!-- Social & Direct Links -->
        ${
          liUrl || igUrl || emailHref
            ? `
            <div class="sheet-section" style="margin-top:18px;padding-top:16px;">
              <div class="social-links-row" style="margin-bottom:0;">
                ${
                  liUrl
                    ? `<a href="${escapeHtml(liUrl)}" target="_blank" rel="noopener noreferrer" class="social-pill">
                        <i data-lucide="linkedin" aria-hidden="true"></i> LinkedIn
                      </a>`
                    : ""
                }
                ${
                  igUrl
                    ? `<a href="${escapeHtml(igUrl)}" target="_blank" rel="noopener noreferrer" class="social-pill">
                        <i data-lucide="instagram" aria-hidden="true"></i> @${escapeHtml(igHandle)}
                      </a>`
                    : ""
                }
                ${
                  emailHref
                    ? `<a href="${escapeHtml(emailHref)}" class="social-pill">
                        <i data-lucide="mail" aria-hidden="true"></i> ${escapeHtml(contact.email)}
                      </a>`
                    : ""
                }
              </div>
            </div>
          `
            : ""
        }

        <!-- Location Geocoder -->
        <div class="sheet-section" id="sheet-location-section">
          <div class="section-header">
            <h3 class="section-title">Location Pin</h3>
            <span class="save-status">${hasCoordinates(contact) ? `${Number(contact.lat).toFixed(2)}, ${Number(contact.lng).toFixed(2)}` : "Not pinned"}</span>
          </div>
          <form id="sheet-geocode-form" class="inline-input-btn">
            <input
              type="text"
              id="sheet-city-input"
              class="input"
              placeholder="City or region (e.g. Austin, TX)"
              value="${escapeHtml(contact.city_label || "")}"
            />
            <button type="submit" class="btn btn-primary" id="btn-sheet-set-pin">
              <i data-lucide="map-pin" aria-hidden="true"></i>
              Set Pin
            </button>
          </form>
          <div id="sheet-geocode-feedback" class="geocode-feedback" style="margin-top:6px;">
            Geocoded on submit via OpenStreetMap Nominatim (max 1 req/sec).
          </div>
        </div>

        <!-- Persistent Scratchpad -->
        <div class="sheet-section">
          <div class="section-header">
            <h3 class="section-title">Scratchpad</h3>
            <div style="display:flex;align-items:center;gap:10px;">
              <span class="save-status" id="scratchpad-save-status">Auto-saves</span>
              <button type="button" class="btn btn-sm" id="btn-toggle-scratchpad-mode">
                ${this.scratchpadMode === "edit" ? "Preview" : "Edit"}
              </button>
            </div>
          </div>
          <textarea
            id="scratchpad-textarea"
            class="textarea scratchpad-editor ${this.scratchpadMode === "preview" ? "hidden" : ""}"
            placeholder="Freeform persistent notes, topics, intros, markdown supported…"
          >${escapeHtml(contact.scratchpad_md || "")}</textarea>
          <div
            id="scratchpad-preview"
            class="scratchpad-preview ${this.scratchpadMode === "preview" ? "" : "hidden"}"
          >${renderMarkdownLite(contact.scratchpad_md || "")}</div>
        </div>

        <!-- Chronological Notes Log -->
        <div class="sheet-section">
          <div class="section-header">
            <h3 class="section-title">Notes Log (${notes.length})</h3>
            <span class="save-status">Updates last contacted</span>
          </div>

          <form id="note-composer-form" class="note-composer">
            <div class="note-type-pills" id="note-type-pills">
              ${["note", "call", "coffee", "event", "message"]
                .map(
                  (t) => `
                <button type="button" class="note-type-pill ${this.selectedNoteType === t ? "is-active" : ""}" data-note-type="${t}">
                  ${escapeHtml(t.charAt(0).toUpperCase() + t.slice(1))}
                </button>`
                )
                .join("")}
            </div>
            <textarea
              id="note-body-input"
              class="textarea"
              style="min-height:84px;"
              required
              placeholder="What did you talk about?"
            ></textarea>
            <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;">
              <input
                type="datetime-local"
                id="note-date-input"
                class="input"
                style="width:auto;flex:1 1 190px;min-height:40px;"
                value="${escapeHtml(toDatetimeLocalValue())}"
              />
              <button type="submit" class="btn btn-primary">
                <i data-lucide="plus" aria-hidden="true"></i>
                Add Entry
              </button>
            </div>
          </form>

          <div class="notes-list" id="notes-list">
            ${this.renderNotesListHtml(notes)}
          </div>
        </div>

        <!-- Editable Profile Fields & Tags -->
        <div class="sheet-section">
          <div class="section-header">
            <h3 class="section-title">Profile Details &amp; Cadence</h3>
            <span class="save-status" id="profile-fields-status"></span>
          </div>

          <div class="field" style="margin-bottom:12px;">
            <label>Tags</label>
            <div class="tags-wrap" id="profile-tags-wrap">
              ${this.renderTagsHtml(contact.tags || [])}
            </div>
            <form id="add-tag-form" class="inline-input-btn">
              <input type="text" id="new-tag-input" class="input" placeholder="Add a tag (e.g. miami, founder)" />
              <button type="submit" class="btn">Add</button>
            </form>
          </div>

          <form id="profile-edit-form" class="form-grid">
            <div class="field span-2">
              <label for="edit-full-name">Full Name</label>
              <input type="text" id="edit-full-name" class="input" required value="${escapeHtml(contact.full_name)}" />
            </div>
            <div class="field">
              <label for="edit-role">Role / Headline</label>
              <input type="text" id="edit-role" class="input" value="${escapeHtml(contact.headline_role || "")}" />
            </div>
            <div class="field">
              <label for="edit-org">Organization</label>
              <input type="text" id="edit-org" class="input" value="${escapeHtml(contact.organization || "")}" />
            </div>
            <div class="field">
              <label for="edit-cadence">Follow-up Cadence</label>
              <select id="edit-cadence" class="select">
                ${[30, 60, 90, 180]
                  .map(
                    (d) =>
                      `<option value="${d}" ${Number(contact.follow_up_days) === d ? "selected" : ""}>Every ${d} days</option>`
                  )
                  .join("")}
              </select>
            </div>
            <div class="field">
              <label for="edit-email">Email</label>
              <input type="email" id="edit-email" class="input" value="${escapeHtml(contact.email || "")}" />
            </div>
            <div class="field">
              <label for="edit-linkedin">LinkedIn URL</label>
              <input type="url" id="edit-linkedin" class="input" value="${escapeHtml(contact.linkedin_url || "")}" />
            </div>
            <div class="field">
              <label for="edit-instagram">Instagram Handle</label>
              <input type="text" id="edit-instagram" class="input" value="${escapeHtml(contact.instagram_handle || "")}" />
            </div>
            <div class="field span-2">
              <label for="edit-how-met">How we met</label>
              <input type="text" id="edit-how-met" class="input" value="${escapeHtml(contact.how_we_met || "")}" />
            </div>
            <div class="span-2" style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:4px;">
              <label style="display:inline-flex;align-items:center;gap:8px;font-size:13.5px;color:var(--text-secondary);cursor:pointer;">
                <input type="checkbox" id="edit-is-mutual" ${contact.is_mutual ? "checked" : ""} style="width:18px;height:18px;accent-color:var(--accent);" />
                Mutual connection
              </label>
              <button type="submit" class="btn btn-primary">Save Details</button>
            </div>
          </form>
        </div>

        <!-- Remove / Delete Actions -->
        <div class="sheet-section">
          <div class="danger-zone">
            <div>
              <div style="font-size:13.5px;font-weight:650;">Manage Globe Placement</div>
              <div style="font-size:12px;color:var(--text-secondary);">Unmap keeps notes &amp; scratchpad intact.</div>
            </div>
            <div class="btn-row">
              ${
                hasCoordinates(contact)
                  ? `<button type="button" class="btn btn-sm" id="btn-unmap-contact">Remove from Globe</button>`
                  : ""
              }
              <button type="button" class="btn btn-sm btn-danger" id="btn-delete-contact">
                Delete Contact
              </button>
            </div>
          </div>
        </div>
      </div>
    `;

    this.bindProfileSheetEvents(contact);
    refreshIcons();
  }

  renderTagsHtml(tags) {
    if (!tags || tags.length === 0) {
      return '<span style="font-size:12.5px;color:var(--text-tertiary);">No tags yet</span>';
    }
    return tags
      .map(
        (tag) => `
        <span class="tag-chip">
          #${escapeHtml(tag)}
          <button type="button" data-remove-tag="${escapeHtml(tag)}" aria-label="Remove tag ${escapeHtml(tag)}">×</button>
        </span>
      `
      )
      .join("");
  }

  renderNotesListHtml(notes) {
    if (!notes || notes.length === 0) {
      return `<div class="empty-state" style="padding:18px;"><p>No logged interactions yet. Add a note above to update last contacted.</p></div>`;
    }
    return notes
      .map(
        (n) => `
        <article class="note-item">
          <div class="note-item-head">
            <div class="note-meta">
              <span class="badge badge-neutral" style="text-transform:capitalize;padding:2px 8px;">${escapeHtml(n.note_type)}</span>
              <span>${escapeHtml(formatDateWithTime(n.occurred_at))}</span>
            </div>
            <button type="button" class="icon-btn" style="width:32px;height:32px;" data-delete-note="${escapeHtml(n.id)}" aria-label="Delete note">
              <i data-lucide="trash-2" style="width:14px;height:14px;"></i>
            </button>
          </div>
          <p class="note-body">${escapeHtml(n.body)}</p>
        </article>
      `
      )
      .join("");
  }

  bindProfileSheetEvents(contact) {
    // Quick Action: Log Contacted
    document.getElementById("btn-quick-log-contacted")?.addEventListener("click", async () => {
      const nowIso = new Date().toISOString();
      await this.store.updateContact(contact.id, { last_contacted_at: nowIso });
      this.showToast(`Logged check-in with ${contact.full_name}`);
    });

    // Quick Action: Edit Location
    document.getElementById("btn-quick-edit-location")?.addEventListener("click", () => {
      this.sheet.setState("full");
      setTimeout(() => {
        const input = document.getElementById("sheet-city-input");
        input?.scrollIntoView({ behavior: "smooth", block: "center" });
        input?.focus();
      }, 240);
    });

    // Quick Action: Expand / Compact
    document.getElementById("btn-quick-expand")?.addEventListener("click", () => {
      this.sheet.toggleExpand();
      const btn = document.getElementById("btn-quick-expand");
      if (btn) {
        btn.innerHTML = `<i data-lucide="${this.sheet.state === "full" ? "chevrons-down" : "chevrons-up"}" aria-hidden="true"></i> ${
          this.sheet.state === "full" ? "Compact" : "Expand"
        }`;
        refreshIcons();
      }
    });

    // Location Geocoder Form (Nominatim ONLY on explicit submit)
    document.getElementById("sheet-geocode-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = document.getElementById("sheet-city-input");
      const btn = document.getElementById("btn-sheet-set-pin");
      const feedback = document.getElementById("sheet-geocode-feedback");
      const query = input.value.trim();
      if (!query) return;

      btn.disabled = true;
      btn.textContent = "Locating…";
      feedback.className = "geocode-feedback";
      feedback.textContent = "Querying OpenStreetMap Nominatim…";

      try {
        const geo = await geocodeCity(query);
        const updated = await this.store.updateContact(contact.id, {
          lat: geo.lat,
          lng: geo.lng,
          city_label: geo.city_label,
        });
        input.value = geo.city_label;
        feedback.textContent = `Pinned to ${geo.city_label} (${geo.lat.toFixed(3)}, ${geo.lng.toFixed(3)})`;
        this.showToast(`Pinned ${contact.full_name} to ${geo.city_label}`);
        this.sheet.setState("peek");
        this.globe?.flyToContact(updated, {
          bottomPadding: this.sheet.getPeekVisibleHeight(),
          zoom: 5.5,
        });
      } catch (err) {
        feedback.className = "geocode-feedback is-error";
        feedback.textContent = err.message || "Could not find that city.";
      } finally {
        btn.disabled = false;
        btn.innerHTML = '<i data-lucide="map-pin" aria-hidden="true"></i> Set Pin';
        refreshIcons();
      }
    });

    // Scratchpad auto-save & preview toggle
    const scratchpadArea = document.getElementById("scratchpad-textarea");
    const scratchpadPreview = document.getElementById("scratchpad-preview");
    const scratchpadStatus = document.getElementById("scratchpad-save-status");

    scratchpadArea?.addEventListener("input", () => {
      if (scratchpadStatus) {
        scratchpadStatus.textContent = "Saving…";
        scratchpadStatus.classList.remove("is-saved");
      }
      this.saveScratchpadDebounced(contact.id, scratchpadArea.value, scratchpadStatus);
    });

    scratchpadArea?.addEventListener("blur", () => {
      this.saveScratchpadDebounced.flush(contact.id, scratchpadArea.value, scratchpadStatus);
    });

    document.getElementById("btn-toggle-scratchpad-mode")?.addEventListener("click", (e) => {
      this.scratchpadMode = this.scratchpadMode === "edit" ? "preview" : "edit";
      const isPreview = this.scratchpadMode === "preview";
      scratchpadArea?.classList.toggle("hidden", isPreview);
      if (scratchpadPreview) {
        scratchpadPreview.innerHTML = renderMarkdownLite(scratchpadArea?.value || "");
        scratchpadPreview.classList.toggle("hidden", !isPreview);
      }
      e.currentTarget.textContent = isPreview ? "Edit" : "Preview";
    });

    // Note Type Selector Pills
    document.querySelectorAll("#note-type-pills [data-note-type]").forEach((pill) => {
      pill.addEventListener("click", () => {
        this.selectedNoteType = pill.dataset.noteType;
        document.querySelectorAll("#note-type-pills [data-note-type]").forEach((el) => {
          el.classList.toggle("is-active", el === pill);
        });
      });
    });

    // Add Chronological Note
    document.getElementById("note-composer-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const bodyEl = document.getElementById("note-body-input");
      const dateEl = document.getElementById("note-date-input");
      const body = bodyEl.value.trim();
      if (!body) return;

      const occurredAt = dateEl.value ? new Date(dateEl.value).toISOString() : new Date().toISOString();
      await this.store.addNote({
        contact_id: contact.id,
        note_type: this.selectedNoteType,
        body,
        occurred_at: occurredAt,
      });

      const refreshed = this.store.getContactById(contact.id);
      this.renderProfileSheet(refreshed);
      this.showToast("Note added — status updated");
    });

    // Delete Note buttons
    document.querySelectorAll("[data-delete-note]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const noteId = btn.dataset.deleteNote;
        await this.store.deleteNote(noteId);
        const refreshed = this.store.getContactById(contact.id);
        const listEl = document.getElementById("notes-list");
        if (listEl && refreshed) {
          listEl.innerHTML = this.renderNotesListHtml(this.store.getNotesForContact(refreshed.id));
          this.bindNoteDeleteHandlers(refreshed);
          refreshIcons();
        }
      });
    });

    // Tags add / remove
    document.getElementById("add-tag-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = document.getElementById("new-tag-input");
      const rawTag = input.value.trim().toLowerCase().replace(/^#+/, "");
      if (!rawTag) return;

      const latest = this.store.getContactById(contact.id);
      const nextTags = Array.from(new Set([...(latest.tags || []), rawTag]));
      await this.store.updateContact(contact.id, { tags: nextTags });
      input.value = "";
      this.refreshTagsUi(contact.id, nextTags);
    });

    this.bindTagRemoveHandlers(contact.id);

    // Profile Fields Edit Form
    document.getElementById("profile-edit-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const statusEl = document.getElementById("profile-fields-status");
      const patch = {
        full_name: document.getElementById("edit-full-name").value.trim(),
        headline_role: document.getElementById("edit-role").value.trim() || null,
        organization: document.getElementById("edit-org").value.trim() || null,
        follow_up_days: Number(document.getElementById("edit-cadence").value) || 90,
        email: document.getElementById("edit-email").value.trim() || null,
        linkedin_url: document.getElementById("edit-linkedin").value.trim() || null,
        instagram_handle: document.getElementById("edit-instagram").value.trim() || null,
        how_we_met: document.getElementById("edit-how-met").value.trim() || null,
        is_mutual: document.getElementById("edit-is-mutual").checked,
      };
      if (!patch.full_name) return;

      const updated = await this.store.updateContact(contact.id, patch);
      this.renderProfileSheet(updated);
      if (statusEl) statusEl.textContent = "Saved";
      this.showToast("Profile updated");
    });

    // Remove from Globe (sets lat/lng = NULL, moves to Unmapped tray)
    document.getElementById("btn-unmap-contact")?.addEventListener("click", async () => {
      await this.store.updateContact(contact.id, { lat: null, lng: null });
      this.showToast(`${contact.full_name} moved to Unmapped tray`, {
        label: "Open Tray",
        onClick: () => {
          this.sheet.close();
          this.openDrawer("drawer-unmapped");
        },
      });
      const updated = this.store.getContactById(contact.id);
      if (updated) this.renderProfileSheet(updated);
    });

    // Delete Contact (inline two-tap confirmation)
    document.getElementById("btn-delete-contact")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      if (this.pendingDeleteContactId !== contact.id) {
        this.pendingDeleteContactId = contact.id;
        btn.textContent = "Tap Again to Delete";
        return;
      }
      await this.store.deleteContact(contact.id);
      this.sheet.close();
      this.showToast(`Removed ${contact.full_name}`);
    });
  }

  bindNoteDeleteHandlers(contact) {
    document.querySelectorAll("[data-delete-note]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await this.store.deleteNote(btn.dataset.deleteNote);
        const listEl = document.getElementById("notes-list");
        if (listEl) {
          listEl.innerHTML = this.renderNotesListHtml(this.store.getNotesForContact(contact.id));
          this.bindNoteDeleteHandlers(contact);
          refreshIcons();
        }
      });
    });
  }

  bindTagRemoveHandlers(contactId) {
    document.querySelectorAll("[data-remove-tag]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const tag = btn.dataset.removeTag;
        const latest = this.store.getContactById(contactId);
        const nextTags = (latest.tags || []).filter((t) => t !== tag);
        await this.store.updateContact(contactId, { tags: nextTags });
        this.refreshTagsUi(contactId, nextTags);
      });
    });
  }

  refreshTagsUi(contactId, tags) {
    const wrap = document.getElementById("profile-tags-wrap");
    if (!wrap) return;
    wrap.innerHTML = this.renderTagsHtml(tags);
    this.bindTagRemoveHandlers(contactId);
  }

  // ---------------------------------------------------------------------------
  // Drawers Management
  // ---------------------------------------------------------------------------
  openDrawer(drawerId) {
    if (this.sheet?.state !== "closed") this.sheet.close();
    this.closeDrawers();
    this.openDrawerId = drawerId;

    document.getElementById("drawer-backdrop")?.classList.add("is-open");
    const el = document.getElementById(drawerId);
    if (el) {
      el.classList.add("is-open");
      el.setAttribute("aria-hidden", "false");
    }

    if (drawerId === "drawer-deck") this.renderDeckDrawer();
    if (drawerId === "drawer-unmapped") this.renderUnmappedDrawer();
    if (drawerId === "drawer-settings") this.renderSettingsDrawer();
    refreshIcons();
  }

  closeDrawers() {
    this.openDrawerId = null;
    document.getElementById("drawer-backdrop")?.classList.remove("is-open");
    document.querySelectorAll(".drawer").forEach((d) => {
      d.classList.remove("is-open");
      d.setAttribute("aria-hidden", "true");
    });
  }

  // ---------------------------------------------------------------------------
  // 24-Hour Add Deck Drawer
  // ---------------------------------------------------------------------------
  startDeckCountdown() {
    if (this.countdownTimer) clearInterval(this.countdownTimer);
    this.countdownTimer = setInterval(async () => {
      const nextIso = this.store.deckState?.next_refresh_at;
      if (!nextIso) return;
      const remaining = new Date(nextIso).getTime() - Date.now();
      const timerEl = document.getElementById("deck-countdown-timer");
      if (timerEl) timerEl.textContent = formatCountdown(remaining);

      if (remaining <= 0) {
        const refreshed = await this.store.refreshAddDeckIfNeeded({ force: false });
        if (refreshed) {
          this.showToast("Add Deck refreshed with 10 fresh connections!");
        }
      }
    }, 1000);
  }

  renderDeckDrawer() {
    const body = document.getElementById("deck-drawer-body");
    if (!body) return;

    const cards = this.store.getDeckCandidates();
    const stats = this.store.getPoolStats();
    const nextIso = this.store.deckState?.next_refresh_at;
    const remainingMs = nextIso ? Math.max(0, new Date(nextIso).getTime() - Date.now()) : 0;

    body.innerHTML = `
      <div class="deck-banner">
        <div>
          <div style="font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:var(--text-secondary);">Next Rotation</div>
          <div class="countdown-readout" id="deck-countdown-timer">${formatCountdown(remainingMs)}</div>
        </div>
        <button type="button" class="btn btn-sm" id="btn-force-refresh-deck">
          <i data-lucide="refresh-cw" aria-hidden="true"></i>
          Refresh Now
        </button>
      </div>

      <div class="deck-stats">
        <span><strong>${stats.in_deck}</strong> in deck</span>
        <span>·</span>
        <span><strong>${stats.queued}</strong> queued</span>
        <span>·</span>
        <span><strong>${stats.added}</strong> added</span>
        <span>·</span>
        <span><strong>${stats.removed}</strong> removed</span>
      </div>

      ${
        cards.length === 0
          ? `
          <div class="empty-state">
            <i data-lucide="layers" aria-hidden="true"></i>
            <h4>Deck is clear</h4>
            <p>${
              stats.queued > 0
                ? 'Tap "Refresh Now" or wait for the 24-hour timer to deal the next 10 connections.'
                : "Import a LinkedIn Connections.csv or Instagram JSON export in Settings to fill your candidate pool."
            }</p>
            <div style="margin-top:16px;">
              <button type="button" class="btn btn-primary" id="btn-deck-open-import">
                <i data-lucide="upload" aria-hidden="true"></i>
                Open Archive Importer
              </button>
            </div>
          </div>
        `
          : cards
              .map((c) => {
                const liUrl = safeUrl(c.linkedin_url);
                const igHandle = c.instagram_handle ? c.instagram_handle.replace(/^@+/, "") : "";
                const sourceClass =
                  c.source === "linkedin"
                    ? "badge-linkedin"
                    : c.source === "instagram"
                    ? "badge-instagram"
                    : "badge-mutual";
                const roleOrg = [c.headline_role, c.organization].filter(Boolean).join(" · ");
                return `
                  <article class="deck-card">
                    <div class="deck-card-head">
                      <span class="avatar-circle md" style="background:${escapeHtml(getAvatarColor(c.full_name))};">
                        ${escapeHtml(getInitials(c.full_name))}
                      </span>
                      <div class="deck-card-info">
                        <h3 class="deck-card-name">${escapeHtml(c.full_name)}</h3>
                        <p class="deck-card-role">${escapeHtml(roleOrg || "Imported connection")}</p>
                        <div class="deck-card-meta">
                          <span class="badge ${sourceClass}">${escapeHtml(formatSourceLabel(c.source))}</span>
                          ${c.is_mutual ? '<span class="badge badge-mutual">Mutual</span>' : ""}
                          ${c.connected_on ? `<span style="font-size:11.5px;color:var(--text-tertiary);">Connected ${escapeHtml(c.connected_on)}</span>` : ""}
                        </div>
                        ${
                          liUrl || igHandle
                            ? `
                            <div style="display:flex;gap:10px;margin-top:8px;font-size:12.5px;">
                              ${liUrl ? `<a href="${escapeHtml(liUrl)}" target="_blank" rel="noopener noreferrer">LinkedIn ↗</a>` : ""}
                              ${igHandle ? `<a href="https://instagram.com/${encodeURIComponent(igHandle)}" target="_blank" rel="noopener noreferrer">@${escapeHtml(igHandle)} ↗</a>` : ""}
                            </div>`
                            : ""
                        }
                      </div>
                    </div>
                    <div class="deck-card-actions">
                      <button type="button" class="btn btn-primary" data-deck-add="${escapeHtml(c.id)}">
                        <i data-lucide="plus" aria-hidden="true"></i>
                        Add to Globe
                      </button>
                      <button type="button" class="btn" data-deck-remove="${escapeHtml(c.id)}">
                        Remove
                      </button>
                    </div>
                  </article>
                `;
              })
              .join("")
      }

      <p class="attribution-note">
        Untouched cards automatically cycle to the back of the queue when the 24-hour countdown resets.
      </p>
    `;

    document.getElementById("btn-force-refresh-deck")?.addEventListener("click", async () => {
      await this.store.refreshAddDeckIfNeeded({ force: true });
      this.showToast("Dealt a fresh batch from your queue");
    });

    document.getElementById("btn-deck-open-import")?.addEventListener("click", () => {
      this.openDrawer("drawer-settings");
    });

    body.querySelectorAll("[data-deck-add]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.deckAdd;
        btn.disabled = true;
        const contact = await this.store.addCandidateToGlobe(id);
        if (contact) {
          this.showToast(`Added ${contact.full_name} to Unmapped tray`, {
            label: "Pin City",
            onClick: () => this.openDrawer("drawer-unmapped"),
          });
        }
      });
    });

    body.querySelectorAll("[data-deck-remove]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        await this.store.removeCandidate(btn.dataset.deckRemove);
        this.showToast("Removed from future decks");
      });
    });

    refreshIcons();
  }

  // ---------------------------------------------------------------------------
  // Unmapped Tray Drawer & Nominatim Geocoder
  // ---------------------------------------------------------------------------
  renderUnmappedDrawer() {
    const body = document.getElementById("unmapped-drawer-body");
    if (!body) return;

    const unmapped = this.store.getUnmappedContacts();

    body.innerHTML =
      unmapped.length === 0
        ? `
        <div class="empty-state">
          <i data-lucide="map-pin-check" aria-hidden="true"></i>
          <h4>Everyone is pinned!</h4>
          <p>Every contact in your network currently has a location on the 3D globe.</p>
        </div>
      `
        : unmapped
            .map(
              (c) => `
          <div class="unmapped-row" data-unmapped-row="${escapeHtml(c.id)}">
            <div class="unmapped-row-head">
              <span class="avatar-circle md" style="background:${escapeHtml(getAvatarColor(c.full_name))};">
                ${escapeHtml(getInitials(c.full_name))}
              </span>
              <div class="unmapped-row-info">
                <h3 class="unmapped-row-name">${escapeHtml(c.full_name)}</h3>
                <p class="unmapped-row-sub">${escapeHtml([c.headline_role, c.organization].filter(Boolean).join(" · ") || formatSourceLabel(c.source))}</p>
              </div>
              <button type="button" class="icon-btn" data-open-unmapped-profile="${escapeHtml(c.id)}" aria-label="Open profile">
                <i data-lucide="external-link" aria-hidden="true"></i>
              </button>
            </div>
            <form class="inline-input-btn" data-geocode-form="${escapeHtml(c.id)}">
              <input
                type="text"
                class="input"
                placeholder="City / Region (e.g. Miami, FL)"
                value="${escapeHtml(c.city_label || "")}"
                aria-label="City or region for ${escapeHtml(c.full_name)}"
              />
              <button type="submit" class="btn btn-primary">
                <i data-lucide="map-pin" aria-hidden="true"></i>
                Set Pin
              </button>
            </form>
            <div class="geocode-feedback hidden" data-feedback-for="${escapeHtml(c.id)}"></div>
          </div>
        `
            )
            .join("") +
          `
          <p class="attribution-note">
            Geocoding powered by <a href="https://nominatim.openstreetmap.org/" target="_blank" rel="noopener noreferrer">OpenStreetMap Nominatim</a>.
            Requests fire only when you tap <strong>Set Pin</strong> and are rate-limited to 1 req/sec.
          </p>
        `;

    body.querySelectorAll("[data-open-unmapped-profile]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.openContactSheet(btn.dataset.openUnmappedProfile, "full");
      });
    });

    body.querySelectorAll("[data-geocode-form]").forEach((form) => {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const id = form.dataset.geocodeForm;
        const contact = this.store.getContactById(id);
        const input = form.querySelector("input");
        const btn = form.querySelector("button[type='submit']");
        const feedback = body.querySelector(`[data-feedback-for="${id}"]`);
        const query = input.value.trim();

        if (!query) {
          feedback.textContent = "Enter a city or region first.";
          feedback.className = "geocode-feedback is-error";
          feedback.classList.remove("hidden");
          return;
        }

        btn.disabled = true;
        btn.textContent = "Pinning…";
        feedback.textContent = "Looking up coordinates…";
        feedback.className = "geocode-feedback";
        feedback.classList.remove("hidden");

        try {
          const geo = await geocodeCity(query);
          const updated = await this.store.updateContact(id, {
            lat: geo.lat,
            lng: geo.lng,
            city_label: geo.city_label,
          });
          this.showToast(`Pinned ${contact?.full_name || "contact"} to ${geo.city_label}`);
          this.closeDrawers();
          this.globe?.flyToContact(updated, { zoom: 5.5 });
        } catch (err) {
          feedback.textContent = err.message || "Could not locate that city.";
          feedback.className = "geocode-feedback is-error";
          btn.disabled = false;
          btn.innerHTML = '<i data-lucide="map-pin" aria-hidden="true"></i> Set Pin';
          refreshIcons();
        }
      });
    });

    refreshIcons();
  }

  // ---------------------------------------------------------------------------
  // Settings & Archive Importer Drawer
  // ---------------------------------------------------------------------------
  renderSettingsDrawer() {
    const body = document.getElementById("settings-drawer-body");
    if (!body) return;

    const themePref = this.store.getThemePref();
    const isDemo = this.store.mode === "demo";
    const configured = this.store.isConfigured();

    body.innerHTML = `
      <!-- Account / Mode -->
      <section class="settings-block">
        <h3>${isDemo ? "Demo Mode (Local Storage)" : "Supabase Cloud Sync"}</h3>
        <p>
          ${
            isDemo
              ? configured
                ? "You are currently previewing with local mock data. Sign in to switch to your RLS-protected Supabase Postgres database."
                : "Running locally with mock data saved in your browser. Add your Supabase URL and anon key in <code>config.js</code> and run <code>supabase_schema.sql</code> to enable cloud sync with RLS."
              : `Signed in as <strong>${escapeHtml(this.store.user?.email || "Owner")}</strong>. All rows are isolated via Postgres Row-Level Security.`
          }
        </p>
        <div class="btn-row">
          ${
            isDemo
              ? `
                <button type="button" class="btn btn-sm" id="btn-reset-demo">
                  <i data-lucide="rotate-ccw" aria-hidden="true"></i>
                  Reset Demo Data
                </button>
                <button type="button" class="btn btn-sm btn-primary" id="btn-open-auth-preview">
                  <i data-lucide="log-in" aria-hidden="true"></i>
                  ${configured ? "Sign In to Supabase" : "Preview Login Screen"}
                </button>
              `
              : `
                <button type="button" class="btn btn-sm btn-danger" id="btn-sign-out">
                  <i data-lucide="log-out" aria-hidden="true"></i>
                  Sign Out
                </button>
              `
          }
        </div>
      </section>

      <!-- Appearance -->
      <section class="settings-block">
        <h3>Appearance</h3>
        <p>Follows your iPadOS / system setting automatically, or pick a preferred globe theme.</p>
        <div class="segmented" role="group" aria-label="Theme selection">
          ${["system", "light", "dark"]
            .map(
              (m) => `
              <button type="button" data-theme-pref="${m}" class="${themePref === m ? "is-active" : ""}">
                ${m.charAt(0).toUpperCase() + m.slice(1)}
              </button>`
            )
            .join("")}
        </div>
      </section>

      <!-- LinkedIn CSV Importer -->
      <section class="settings-block">
        <h3>LinkedIn Archive Importer</h3>
        <p>Select <code>Connections.csv</code> from your LinkedIn data export. Parsed entirely on-device and deduplicated into your Add Deck candidate pool.</p>
        <label class="file-drop" id="drop-linkedin">
          <span style="display:flex;align-items:center;gap:8px;font-size:13.5px;font-weight:600;">
            <i data-lucide="file-spreadsheet" style="width:18px;height:18px;color:var(--linkedin);"></i>
            Choose Connections.csv
          </span>
          <span class="badge badge-linkedin">CSV</span>
          <input type="file" id="input-linkedin-csv" accept=".csv,text/csv" />
        </label>
        <div id="linkedin-import-result" class="import-result hidden"></div>
      </section>

      <!-- Instagram JSON Importer -->
      <section class="settings-block">
        <h3>Instagram Archive Importer</h3>
        <p>Select <code>followers_1.json</code> (and any additional <code>followers*.json</code>) plus <code>following.json</code> from Meta's export to cross-reference mutuals client-side.</p>
        <label class="file-drop" id="drop-instagram">
          <span style="display:flex;align-items:center;gap:8px;font-size:13.5px;font-weight:600;">
            <i data-lucide="file-json" style="width:18px;height:18px;color:var(--instagram);"></i>
            Choose Instagram JSON file(s)
          </span>
          <span class="badge badge-instagram">Multi JSON</span>
          <input type="file" id="input-instagram-json" accept=".json,application/json" multiple />
        </label>
        <div id="instagram-import-result" class="import-result hidden"></div>
      </section>

      <!-- Full JSON Backup -->
      <section class="settings-block">
        <h3>Full JSON Backup</h3>
        <p>Own your data completely. Export contacts, notes, candidate pool, and deck state as a single portable JSON file.</p>
        <div class="btn-row">
          <button type="button" class="btn btn-primary" id="btn-export-backup">
            <i data-lucide="download" aria-hidden="true"></i>
            Export JSON
          </button>
          <label class="btn" style="cursor:pointer;">
            <i data-lucide="upload" aria-hidden="true"></i>
            Import JSON
            <input type="file" id="input-import-backup" accept=".json,application/json" style="display:none;" />
          </label>
        </div>
        <div id="backup-import-result" class="import-result hidden"></div>
      </section>
    `;

    // Theme switcher
    body.querySelectorAll("[data-theme-pref]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pref = btn.dataset.themePref;
        this.store.setThemePref(pref);
        this.globe?.syncTheme();
        this.renderSettingsDrawer();
      });
    });

    // Account actions
    document.getElementById("btn-reset-demo")?.addEventListener("click", () => {
      this.store.resetDemoData();
      this.showToast("Demo data reset to defaults");
    });

    document.getElementById("btn-open-auth-preview")?.addEventListener("click", () => {
      this.closeDrawers();
      this.showAuthOverlay({ configured: this.store.isConfigured() });
    });

    document.getElementById("btn-sign-out")?.addEventListener("click", async () => {
      await this.store.signOut();
      this.closeDrawers();
      this.showAuthOverlay({ configured: this.store.isConfigured() });
    });

    // LinkedIn CSV upload
    const liInput = document.getElementById("input-linkedin-csv");
    const liResult = document.getElementById("linkedin-import-result");
    const handleLinkedInFile = async (file) => {
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = parseLinkedInCsv(text);
        const summary = await this.store.upsertCandidates(parsed);
        liResult.className = "import-result";
        liResult.textContent = `Parsed ${parsed.length} rows: ${summary.inserted} new added to pool, ${summary.merged} merged with existing, ${summary.skipped} already on globe.`;
        liResult.classList.remove("hidden");
        this.showToast(`Imported ${summary.inserted} LinkedIn candidates`);
      } catch (err) {
        liResult.className = "import-result is-error";
        liResult.textContent = err.message || "Could not parse LinkedIn CSV.";
        liResult.classList.remove("hidden");
      }
    };
    liInput?.addEventListener("change", () => handleLinkedInFile(liInput.files?.[0]));
    this.wireDropZone("drop-linkedin", (files) => handleLinkedInFile(files[0]));

    // Instagram JSON multi-upload
    const igInput = document.getElementById("input-instagram-json");
    const igResult = document.getElementById("instagram-import-result");
    const handleIgFiles = async (files) => {
      if (!files || files.length === 0) return;
      try {
        const res = await parseInstagramFiles(files);
        const summary = await this.store.upsertCandidates(res.candidates);
        igResult.className = "import-result";
        igResult.textContent = `Found ${res.followersCount} followers, ${res.followingCount} following (${res.mutualCount} mutuals). Added ${summary.inserted} new, merged ${summary.merged}.`;
        igResult.classList.remove("hidden");
        this.showToast(`Imported Instagram list (${res.mutualCount} mutuals)`);
      } catch (err) {
        igResult.className = "import-result is-error";
        igResult.textContent = err.message || "Could not parse Instagram JSON.";
        igResult.classList.remove("hidden");
      }
    };
    igInput?.addEventListener("change", () => handleIgFiles(igInput.files));
    this.wireDropZone("drop-instagram", (files) => handleIgFiles(files));

    // Export full backup
    document.getElementById("btn-export-backup")?.addEventListener("click", () => {
      const payload = this.store.exportBackup();
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const dateStr = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `personal-network-backup-${dateStr}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      this.showToast("Backup exported as JSON");
    });

    // Import full backup
    const bkInput = document.getElementById("input-import-backup");
    const bkResult = document.getElementById("backup-import-result");
    bkInput?.addEventListener("change", async () => {
      const file = bkInput.files?.[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        const valid = validateBackupPayload(parsed);
        const counts = await this.store.importBackup(valid);
        bkResult.className = "import-result";
        bkResult.textContent = `Restored ${counts.contacts} contacts, ${counts.notes} notes, and ${counts.candidates} pool entries.`;
        bkResult.classList.remove("hidden");
        this.showToast("Backup restored successfully");
      } catch (err) {
        bkResult.className = "import-result is-error";
        bkResult.textContent = err.message || "Invalid backup JSON file.";
        bkResult.classList.remove("hidden");
      }
    });

    refreshIcons();
  }

  wireDropZone(zoneId, onFiles) {
    const zone = document.getElementById(zoneId);
    if (!zone) return;
    ["dragenter", "dragover"].forEach((ev) =>
      zone.addEventListener(ev, (e) => {
        e.preventDefault();
        zone.classList.add("is-dragover");
      })
    );
    ["dragleave", "drop"].forEach((ev) =>
      zone.addEventListener(ev, (e) => {
        e.preventDefault();
        zone.classList.remove("is-dragover");
      })
    );
    zone.addEventListener("drop", (e) => {
      if (e.dataTransfer?.files?.length) onFiles(e.dataTransfer.files);
    });
  }

  // ---------------------------------------------------------------------------
  // Manual Add Contact Modal
  // ---------------------------------------------------------------------------
  openAddContactModal() {
    document.getElementById("add-contact-form")?.reset();
    document.getElementById("add-contact-modal")?.classList.remove("hidden");
    setTimeout(() => document.getElementById("new-full-name")?.focus(), 80);
    refreshIcons();
  }

  closeAddContactModal() {
    document.getElementById("add-contact-modal")?.classList.add("hidden");
  }

  async handleCreateManualContact(e) {
    e.preventDefault();
    const submitBtn = document.getElementById("btn-submit-add-contact");
    const fullName = document.getElementById("new-full-name").value.trim();
    if (!fullName) return;

    const cityQuery = document.getElementById("new-city").value.trim();
    let lat = null;
    let lng = null;
    let cityLabel = cityQuery;

    submitBtn.disabled = true;
    submitBtn.textContent = cityQuery ? "Geocoding…" : "Saving…";

    if (cityQuery) {
      try {
        const geo = await geocodeCity(cityQuery);
        lat = geo.lat;
        lng = geo.lng;
        cityLabel = geo.city_label;
      } catch (err) {
        this.showToast(`Saved to Unmapped (${err.message})`);
      }
    }

    const contact = await this.store.createContact({
      full_name: fullName,
      headline_role: document.getElementById("new-role").value.trim(),
      organization: document.getElementById("new-org").value.trim(),
      city_label: cityLabel,
      lat,
      lng,
      email: document.getElementById("new-email").value.trim(),
      linkedin_url: document.getElementById("new-linkedin").value.trim(),
      instagram_handle: document.getElementById("new-instagram").value.trim(),
      how_we_met: document.getElementById("new-how-met").value.trim(),
      follow_up_days: Number(document.getElementById("new-cadence").value) || 90,
      source: "manual",
      last_contacted_at: new Date().toISOString(),
    });

    submitBtn.disabled = false;
    submitBtn.innerHTML = '<i data-lucide="plus" aria-hidden="true"></i> Save Contact';
    this.closeAddContactModal();
    this.openContactSheet(contact.id, "peek");

    if (!hasCoordinates(contact)) {
      this.showToast(`${contact.full_name} added to Unmapped tray`, {
        label: "Open Tray",
        onClick: () => this.openDrawer("drawer-unmapped"),
      });
    } else {
      this.showToast(`Added ${contact.full_name} in ${contact.city_label}`);
    }
  }

  // ---------------------------------------------------------------------------
  // Toast Notifications
  // ---------------------------------------------------------------------------
  showToast(message, action = null) {
    const stack = document.getElementById("toast-stack");
    if (!stack) return;

    const toast = document.createElement("div");
    toast.className = "toast is-light-action";
    toast.innerHTML = `<span>${escapeHtml(message)}</span>`;

    if (action?.label && typeof action.onClick === "function") {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "toast-action";
      btn.textContent = action.label;
      btn.addEventListener("click", () => {
        action.onClick();
        toast.remove();
      });
      toast.appendChild(btn);
    }

    stack.appendChild(toast);
    setTimeout(() => {
      toast.style.opacity = "0";
      toast.style.transform = "translateY(8px)";
      toast.style.transition = "opacity 200ms ease, transform 200ms ease";
      setTimeout(() => toast.remove(), 220);
    }, action ? 4800 : 3000);
  }
}

window.addEventListener("DOMContentLoaded", () => {
  const app = new PersonalNetworkApp();
  window.__personalNetworkApp = app;
  app.init();
});
