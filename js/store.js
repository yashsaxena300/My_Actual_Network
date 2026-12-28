// ============================================================================
// Personal Network — Unified Data Store (Supabase Postgres + Demo Mode)
// Enforces owner-scoped RLS when connected to Supabase, and persists cleanly
// to localStorage in Demo Mode so the entire app works immediately.
// ============================================================================

import { CONFIG, isSupabaseConfigured } from "../config.js";
import { createDemoSeed } from "./demo-data.js";
import {
  generateId,
  normalizeInstagramHandle,
  normalizeLinkedInUrl,
  normalizeName,
} from "./utils.js";

const DEMO_STORAGE_KEY = "personal_network_demo_v1";
const THEME_STORAGE_KEY = "personal_network_theme_pref";
const MODE_STORAGE_KEY = "personal_network_mode_pref";

export class NetworkStore {
  constructor() {
    this.mode = "demo"; // "demo" | "supabase"
    this.supabase = null;
    this.user = null;

    this.contacts = [];
    this.notes = [];
    this.candidates = [];
    this.deckState = null;

    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    for (const fn of this.listeners) fn(this);
  }

  getThemePref() {
    return localStorage.getItem(THEME_STORAGE_KEY) || "system";
  }

  setThemePref(pref) {
    localStorage.setItem(THEME_STORAGE_KEY, pref);
    if (pref === "system") {
      document.documentElement.removeAttribute("data-theme");
    } else {
      document.documentElement.setAttribute("data-theme", pref);
    }
  }

  isConfigured() {
    return isSupabaseConfigured();
  }

  async initSupabaseClient() {
    if (this.supabase || !isSupabaseConfigured()) return this.supabase;
    const { createClient } = await import("https://esm.sh/@supabase/supabase-js@2");
    this.supabase = createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
    return this.supabase;
  }

  /**
   * Returns { ready: true, mode } if already authenticated or in demo mode,
   * or { ready: false, configured: boolean } if the auth screen should be shown.
   */
  async bootstrap() {
    const savedMode = localStorage.getItem(MODE_STORAGE_KEY);

    if (isSupabaseConfigured()) {
      try {
        await this.initSupabaseClient();
        const { data, error } = await this.supabase.auth.getSession();
        if (!error && data?.session?.user) {
          this.mode = "supabase";
          this.user = data.session.user;
          await this.loadAll();
          return { ready: true, mode: "supabase" };
        }
      } catch (err) {
        console.warn("Supabase init failed, offering Demo Mode:", err);
      }

      if (savedMode === "demo") {
        this.enterDemoMode();
        return { ready: true, mode: "demo" };
      }

      return { ready: false, configured: true };
    }

    // No Supabase keys configured yet: launch smoothly into Demo Mode if chosen,
    // or auto-enter Demo Mode on first visit so the 3D globe shines immediately!
    this.enterDemoMode();
    return { ready: true, mode: "demo" };
  }

  enterDemoMode() {
    this.mode = "demo";
    this.user = { id: "demo-user", email: "demo@local.preview" };
    localStorage.setItem(MODE_STORAGE_KEY, "demo");
    this.loadDemoFromStorage();
    this.refreshAddDeckIfNeeded({ force: false });
    this.emit();
  }

  resetDemoData() {
    const seed = createDemoSeed();
    this.contacts = seed.contacts;
    this.notes = seed.contact_notes;
    this.candidates = seed.candidate_pool;
    this.deckState = seed.add_deck_state;
    this.saveDemoToStorage();
    this.emit();
  }

  getDemoCounts() {
    const isDemoId = (id) => typeof id === "string" && id.startsWith("demo-");
    return {
      contacts: this.contacts.filter((c) => isDemoId(c.id)).length,
      notes: this.notes.filter((n) => isDemoId(n.id)).length,
      candidates: this.candidates.filter((p) => isDemoId(p.id)).length,
    };
  }

  hasDemoData() {
    if (this.mode !== "demo") return false;
    const { contacts, notes, candidates } = this.getDemoCounts();
    return contacts > 0 || notes > 0 || candidates > 0;
  }

  async removeDemoData() {
    const isDemoId = (id) => typeof id === "string" && id.startsWith("demo-");
    const removed = this.getDemoCounts();

    this.contacts = this.contacts.filter((c) => !isDemoId(c.id));
    const remainingContactIds = new Set(this.contacts.map((c) => c.id));
    this.notes = this.notes.filter(
      (n) => !isDemoId(n.id) && remainingContactIds.has(n.contact_id)
    );
    this.candidates = this.candidates.filter((p) => !isDemoId(p.id));

    this.saveDemoToStorage();

    // If clearing demo cards leaves the Add Deck empty while real imports are queued, deal them right away.
    const deckCount = this.getDeckCandidates().length;
    const queuedCount = this.candidates.filter((p) => p.status === "queued").length;
    if (deckCount === 0 && queuedCount > 0) {
      await this.refreshAddDeckIfNeeded({ force: true });
    } else {
      this.emit();
    }

    return removed;
  }

  loadDemoFromStorage() {
    try {
      const raw = localStorage.getItem(DEMO_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.contacts)) {
          this.contacts = parsed.contacts;
          this.notes = Array.isArray(parsed.contact_notes) ? parsed.contact_notes : [];
          this.candidates = Array.isArray(parsed.candidate_pool) ? parsed.candidate_pool : [];
          this.deckState = parsed.add_deck_state || {
            user_id: "demo-user",
            last_refreshed_at: new Date().toISOString(),
            next_refresh_at: new Date(Date.now() + CONFIG.ADD_DECK_INTERVAL_MS).toISOString(),
          };
          return;
        }
      }
    } catch {
      // Fall through to seed
    }
    this.resetDemoData();
  }

  saveDemoToStorage() {
    if (this.mode !== "demo") return;
    localStorage.setItem(
      DEMO_STORAGE_KEY,
      JSON.stringify({
        contacts: this.contacts,
        contact_notes: this.notes,
        candidate_pool: this.candidates,
        add_deck_state: this.deckState,
      })
    );
  }

  // ---------------------------------------------------------------------------
  // Supabase Auth
  // ---------------------------------------------------------------------------
  async signInWithMagicLink(email) {
    await this.initSupabaseClient();
    const { error } = await this.supabase.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: window.location.origin + window.location.pathname },
    });
    if (error) throw error;
  }

  async signInWithPassword(email, password) {
    await this.initSupabaseClient();
    const { data, error } = await this.supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;
    this.mode = "supabase";
    this.user = data.user;
    localStorage.setItem(MODE_STORAGE_KEY, "supabase");
    await this.loadAll();
  }

  async signUpWithPassword(email, password) {
    await this.initSupabaseClient();
    const { data, error } = await this.supabase.auth.signUp({ email, password });
    if (error) throw error;
    if (data.session?.user) {
      this.mode = "supabase";
      this.user = data.session.user;
      localStorage.setItem(MODE_STORAGE_KEY, "supabase");
      await this.loadAll();
      return { signedIn: true };
    }
    return { signedIn: false };
  }

  async signOut() {
    if (this.mode === "supabase" && this.supabase) {
      await this.supabase.auth.signOut();
    }
    localStorage.removeItem(MODE_STORAGE_KEY);
    this.user = null;
    this.contacts = [];
    this.notes = [];
    this.candidates = [];
    this.deckState = null;
    this.emit();
  }

  // ---------------------------------------------------------------------------
  // Full Load (Supabase)
  // ---------------------------------------------------------------------------
  async loadAll() {
    if (this.mode === "demo") {
      this.loadDemoFromStorage();
      await this.refreshAddDeckIfNeeded({ force: false });
      this.emit();
      return;
    }

    const [cRes, nRes, pRes, dRes] = await Promise.all([
      this.supabase.from("contacts").select("*").order("full_name", { ascending: true }),
      this.supabase.from("contact_notes").select("*").order("occurred_at", { ascending: false }),
      this.supabase.from("candidate_pool").select("*").order("created_at", { ascending: true }),
      this.supabase.from("add_deck_state").select("*").eq("user_id", this.user.id).maybeSingle(),
    ]);

    if (cRes.error) throw cRes.error;
    if (nRes.error) throw nRes.error;
    if (pRes.error) throw pRes.error;
    if (dRes.error) throw dRes.error;

    this.contacts = cRes.data || [];
    this.notes = nRes.data || [];
    this.candidates = pRes.data || [];
    this.deckState = dRes.data || null;

    await this.refreshAddDeckIfNeeded({ force: !this.deckState });
    this.emit();
  }

  // ---------------------------------------------------------------------------
  // Selectors
  // ---------------------------------------------------------------------------
  getContactById(id) {
    return this.contacts.find((c) => c.id === id) || null;
  }

  getNotesForContact(contactId) {
    return this.notes
      .filter((n) => n.contact_id === contactId)
      .sort((a, b) => new Date(b.occurred_at).getTime() - new Date(a.occurred_at).getTime());
  }

  getUnmappedContacts() {
    return this.contacts
      .filter((c) => c.lat === null || c.lat === undefined || c.lng === null || c.lng === undefined)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  getDeckCandidates() {
    return this.candidates
      .filter((c) => c.status === "in_deck")
      .sort((a, b) => {
        if (Boolean(a.is_mutual) !== Boolean(b.is_mutual)) {
          return a.is_mutual ? -1 : 1;
        }
        return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
      });
  }

  getPoolStats() {
    const counts = { queued: 0, in_deck: 0, added: 0, removed: 0 };
    for (const c of this.candidates) {
      if (counts[c.status] !== undefined) counts[c.status]++;
    }
    return counts;
  }

  // ---------------------------------------------------------------------------
  // Contacts CRUD
  // ---------------------------------------------------------------------------
  async createContact(input) {
    const now = new Date().toISOString();
    const record = {
      id: generateId(),
      user_id: this.user.id,
      full_name: String(input.full_name || "").trim(),
      headline_role: String(input.headline_role || "").trim() || null,
      organization: String(input.organization || "").trim() || null,
      city_label: String(input.city_label || "").trim() || null,
      lat: input.lat ?? null,
      lng: input.lng ?? null,
      linkedin_url: String(input.linkedin_url || "").trim() || null,
      instagram_handle: normalizeInstagramHandle(input.instagram_handle) || null,
      email: String(input.email || "").trim() || null,
      source: input.source || "manual",
      is_mutual: Boolean(input.is_mutual),
      how_we_met: String(input.how_we_met || "").trim() || null,
      scratchpad_md: input.scratchpad_md || "",
      tags: Array.isArray(input.tags) ? input.tags : [],
      follow_up_days: Number(input.follow_up_days) || 90,
      last_contacted_at: input.last_contacted_at || null,
      created_at: now,
      updated_at: now,
    };

    if (this.mode === "demo") {
      this.contacts.push(record);
      this.saveDemoToStorage();
      this.emit();
      return record;
    }

    const { data, error } = await this.supabase
      .from("contacts")
      .insert(record)
      .select()
      .single();
    if (error) throw error;
    this.contacts.push(data);
    this.emit();
    return data;
  }

  async updateContact(id, patch) {
    const now = new Date().toISOString();
    const normalizedPatch = { ...patch, updated_at: now };
    if ("instagram_handle" in normalizedPatch) {
      normalizedPatch.instagram_handle =
        normalizeInstagramHandle(normalizedPatch.instagram_handle) || null;
    }

    if (this.mode === "demo") {
      const idx = this.contacts.findIndex((c) => c.id === id);
      if (idx === -1) return null;
      this.contacts[idx] = { ...this.contacts[idx], ...normalizedPatch };
      this.saveDemoToStorage();
      this.emit();
      return this.contacts[idx];
    }

    const { data, error } = await this.supabase
      .from("contacts")
      .update(normalizedPatch)
      .eq("id", id)
      .select()
      .single();
    if (error) throw error;
    const idx = this.contacts.findIndex((c) => c.id === id);
    if (idx !== -1) this.contacts[idx] = data;
    this.emit();
    return data;
  }

  async deleteContact(id) {
    if (this.mode === "demo") {
      this.contacts = this.contacts.filter((c) => c.id !== id);
      this.notes = this.notes.filter((n) => n.contact_id !== id);
      this.saveDemoToStorage();
      this.emit();
      return;
    }

    const { error } = await this.supabase.from("contacts").delete().eq("id", id);
    if (error) throw error;
    this.contacts = this.contacts.filter((c) => c.id !== id);
    this.notes = this.notes.filter((n) => n.contact_id !== id);
    this.emit();
  }

  // ---------------------------------------------------------------------------
  // Chronological Notes Log (automatically updates last_contacted_at!)
  // ---------------------------------------------------------------------------
  async addNote({ contact_id, note_type = "note", body, occurred_at }) {
    const ts = occurred_at ? new Date(occurred_at).toISOString() : new Date().toISOString();
    const note = {
      id: generateId(),
      user_id: this.user.id,
      contact_id,
      note_type,
      body: String(body || "").trim(),
      occurred_at: ts,
    };

    if (this.mode === "demo") {
      this.notes.unshift(note);
      const contact = this.getContactById(contact_id);
      if (contact) {
        contact.last_contacted_at = ts;
        contact.updated_at = new Date().toISOString();
      }
      this.saveDemoToStorage();
      this.emit();
      return note;
    }

    const { data, error } = await this.supabase
      .from("contact_notes")
      .insert(note)
      .select()
      .single();
    if (error) throw error;
    this.notes.unshift(data);

    // Spec: adding an entry updates last_contacted_at to occurred_at automatically
    await this.updateContact(contact_id, { last_contacted_at: ts });
    return data;
  }

  async deleteNote(noteId) {
    if (this.mode === "demo") {
      this.notes = this.notes.filter((n) => n.id !== noteId);
      this.saveDemoToStorage();
      this.emit();
      return;
    }
    const { error } = await this.supabase.from("contact_notes").delete().eq("id", noteId);
    if (error) throw error;
    this.notes = this.notes.filter((n) => n.id !== noteId);
    this.emit();
  }

  // ---------------------------------------------------------------------------
  // 24-Hour Rotating Add Deck
  // ---------------------------------------------------------------------------
  async refreshAddDeckIfNeeded({ force = false } = {}) {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const nextIso = new Date(nowMs + CONFIG.ADD_DECK_INTERVAL_MS).toISOString();

    const nextRefreshMs = this.deckState?.next_refresh_at
      ? new Date(this.deckState.next_refresh_at).getTime()
      : 0;

    if (!force && this.deckState && nowMs < nextRefreshMs) {
      return false;
    }

    if (this.mode === "demo") {
      // 1. Return remaining in_deck candidates to the back of the queue
      for (const c of this.candidates) {
        if (c.status === "in_deck") {
          c.status = "queued";
          c.last_shown_at = nowIso;
        }
      }

      // 2. Select up to 10 queued ordered by last_shown_at ASC NULLS FIRST, is_mutual DESC, created_at ASC
      const queued = this.candidates
        .filter((c) => c.status === "queued")
        .sort((a, b) => {
          const aNull = !a.last_shown_at;
          const bNull = !b.last_shown_at;
          if (aNull !== bNull) return aNull ? -1 : 1;
          if (a.last_shown_at && b.last_shown_at) {
            const diff =
              new Date(a.last_shown_at).getTime() - new Date(b.last_shown_at).getTime();
            if (diff !== 0) return diff;
          }
          if (Boolean(a.is_mutual) !== Boolean(b.is_mutual)) {
            return a.is_mutual ? -1 : 1;
          }
          return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
        });

      const batch = queued.slice(0, CONFIG.ADD_DECK_SIZE);
      for (const item of batch) {
        item.status = "in_deck";
      }

      this.deckState = {
        user_id: "demo-user",
        last_refreshed_at: nowIso,
        next_refresh_at: nextIso,
      };
      this.saveDemoToStorage();
      this.emit();
      return true;
    }

    // Supabase: prefer atomic RPC, with fallback client logic if RPC wasn't run
    const rpcRes = await this.supabase.rpc("refresh_add_deck", {
      p_deck_size: CONFIG.ADD_DECK_SIZE,
      p_force: force,
    });

    if (!rpcRes.error && rpcRes.data) {
      this.deckState = rpcRes.data;
      const pRes = await this.supabase
        .from("candidate_pool")
        .select("*")
        .order("created_at", { ascending: true });
      if (!pRes.error) this.candidates = pRes.data || [];
      this.emit();
      return true;
    }

    // Client fallback
    const remainingIds = this.candidates
      .filter((c) => c.status === "in_deck")
      .map((c) => c.id);

    if (remainingIds.length > 0) {
      await this.supabase
        .from("candidate_pool")
        .update({ status: "queued", last_shown_at: nowIso })
        .in("id", remainingIds);
    }

    const qRes = await this.supabase
      .from("candidate_pool")
      .select("id")
      .eq("status", "queued")
      .order("last_shown_at", { ascending: true, nullsFirst: true })
      .order("is_mutual", { ascending: false })
      .order("created_at", { ascending: true })
      .limit(CONFIG.ADD_DECK_SIZE);

    const pickIds = (qRes.data || []).map((r) => r.id);
    if (pickIds.length > 0) {
      await this.supabase
        .from("candidate_pool")
        .update({ status: "in_deck" })
        .in("id", pickIds);
    }

    const sRes = await this.supabase
      .from("add_deck_state")
      .upsert({
        user_id: this.user.id,
        last_refreshed_at: nowIso,
        next_refresh_at: nextIso,
      })
      .select()
      .single();

    if (!sRes.error) this.deckState = sRes.data;
    const pRes = await this.supabase
      .from("candidate_pool")
      .select("*")
      .order("created_at", { ascending: true });
    if (!pRes.error) this.candidates = pRes.data || [];
    this.emit();
    return true;
  }

  async addCandidateToGlobe(candidateId) {
    const candidate = this.candidates.find((c) => c.id === candidateId);
    if (!candidate) return null;

    // Insert into contacts with lat = NULL, lng = NULL (lands in Unmapped tray)
    const contact = await this.createContact({
      full_name: candidate.full_name,
      headline_role: candidate.headline_role,
      organization: candidate.organization,
      city_label: "",
      lat: null,
      lng: null,
      linkedin_url: candidate.linkedin_url,
      instagram_handle: candidate.instagram_handle,
      email: candidate.email,
      source: candidate.source || "linkedin",
      is_mutual: Boolean(candidate.is_mutual),
      how_we_met: candidate.connected_on
        ? `Connected on ${candidate.connected_on}`
        : `Imported via Add Deck`,
      follow_up_days: 90,
      last_contacted_at: null,
    });

    if (this.mode === "demo") {
      candidate.status = "added";
      this.saveDemoToStorage();
      this.emit();
      return contact;
    }

    await this.supabase
      .from("candidate_pool")
      .update({ status: "added" })
      .eq("id", candidateId);
    candidate.status = "added";
    this.emit();
    return contact;
  }

  async removeCandidate(candidateId) {
    const candidate = this.candidates.find((c) => c.id === candidateId);
    if (!candidate) return;

    if (this.mode === "demo") {
      candidate.status = "removed";
      this.saveDemoToStorage();
      this.emit();
      return;
    }

    const { error } = await this.supabase
      .from("candidate_pool")
      .update({ status: "removed" })
      .eq("id", candidateId);
    if (error) throw error;
    candidate.status = "removed";
    this.emit();
  }

  // ---------------------------------------------------------------------------
  // Upsert Imported Candidates (LinkedIn CSV / Instagram JSON)
  // Deduplicates by linkedin_url, instagram_handle, or normalized full_name.
  // ---------------------------------------------------------------------------
  async upsertCandidates(incomingList) {
    let inserted = 0;
    let merged = 0;
    let skipped = 0;

    const byLi = new Map();
    const byIg = new Map();
    const byName = new Map();

    const indexCandidate = (c) => {
      const li = normalizeLinkedInUrl(c.linkedin_url);
      const ig = normalizeInstagramHandle(c.instagram_handle);
      const nm = normalizeName(c.full_name);
      if (li) byLi.set(li, c);
      if (ig) byIg.set(ig, c);
      if (nm) byName.set(nm, c);
    };

    for (const c of this.candidates) indexCandidate(c);

    // Also avoid re-adding people already on the globe if exact match
    const existingContactLi = new Set(
      this.contacts.map((c) => normalizeLinkedInUrl(c.linkedin_url)).filter(Boolean)
    );
    const existingContactIg = new Set(
      this.contacts.map((c) => normalizeInstagramHandle(c.instagram_handle)).filter(Boolean)
    );

    const toInsert = [];
    const toUpdate = [];

    for (const raw of incomingList) {
      const li = normalizeLinkedInUrl(raw.linkedin_url);
      const ig = normalizeInstagramHandle(raw.instagram_handle);
      const nm = normalizeName(raw.full_name);

      if ((li && existingContactLi.has(li)) || (ig && existingContactIg.has(ig))) {
        skipped++;
        continue;
      }

      const match =
        (li && byLi.get(li)) ||
        (ig && byIg.get(ig)) ||
        (nm && !nm.startsWith(" ") && byName.get(nm));

      if (match) {
        const nextSource =
          match.source && match.source !== raw.source && raw.source
            ? "both"
            : match.source || raw.source;
        const patch = {
          source: nextSource,
          is_mutual: Boolean(match.is_mutual || raw.is_mutual),
          headline_role: match.headline_role || raw.headline_role || null,
          organization: match.organization || raw.organization || null,
          linkedin_url: match.linkedin_url || raw.linkedin_url || null,
          instagram_handle: match.instagram_handle || ig || null,
          email: match.email || raw.email || null,
          connected_on: match.connected_on || raw.connected_on || null,
        };
        Object.assign(match, patch);
        indexCandidate(match);
        toUpdate.push({ id: match.id, patch });
        merged++;
      } else {
        const rec = {
          id: generateId(),
          user_id: this.user.id,
          full_name: String(raw.full_name || "").trim(),
          headline_role: raw.headline_role || null,
          organization: raw.organization || null,
          linkedin_url: raw.linkedin_url || null,
          instagram_handle: ig || null,
          email: raw.email || null,
          source: raw.source || "linkedin",
          is_mutual: Boolean(raw.is_mutual),
          connected_on: raw.connected_on || null,
          status: "queued",
          last_shown_at: null,
          created_at: new Date().toISOString(),
        };
        this.candidates.push(rec);
        indexCandidate(rec);
        toInsert.push(rec);
        inserted++;
      }
    }

    if (this.mode === "demo") {
      this.saveDemoToStorage();
      // If deck currently has fewer than 10 cards, top it up gently
      const deckCount = this.getDeckCandidates().length;
      if (deckCount === 0 && inserted > 0) {
        await this.refreshAddDeckIfNeeded({ force: true });
      } else {
        this.emit();
      }
      return { inserted, merged, skipped };
    }

    // Batch inserts for Supabase
    if (toInsert.length > 0) {
      const CHUNK = 200;
      for (let i = 0; i < toInsert.length; i += CHUNK) {
        const { error } = await this.supabase
          .from("candidate_pool")
          .insert(toInsert.slice(i, i + CHUNK));
        if (error) throw error;
      }
    }

    for (const item of toUpdate) {
      await this.supabase.from("candidate_pool").update(item.patch).eq("id", item.id);
    }

    if (this.getDeckCandidates().length === 0 && inserted > 0) {
      await this.refreshAddDeckIfNeeded({ force: true });
    } else {
      this.emit();
    }

    return { inserted, merged, skipped };
  }

  // ---------------------------------------------------------------------------
  // Full JSON Backup Export / Import
  // ---------------------------------------------------------------------------
  exportBackup() {
    return {
      app: "personal-network",
      version: 1,
      exported_at: new Date().toISOString(),
      contacts: this.contacts,
      contact_notes: this.notes,
      candidate_pool: this.candidates,
      add_deck_state: this.deckState,
    };
  }

  async importBackup(backup) {
    const userId = this.user.id;
    const contacts = backup.contacts.map((c) => ({
      ...c,
      id: c.id || generateId(),
      user_id: userId,
    }));
    const contactIds = new Set(contacts.map((c) => c.id));
    const notes = backup.contact_notes
      .filter((n) => contactIds.has(n.contact_id))
      .map((n) => ({
        ...n,
        id: n.id || generateId(),
        user_id: userId,
      }));
    const candidates = backup.candidate_pool.map((p) => ({
      ...p,
      id: p.id || generateId(),
      user_id: userId,
    }));
    const deckState = backup.add_deck_state
      ? { ...backup.add_deck_state, user_id: userId }
      : {
          user_id: userId,
          last_refreshed_at: new Date().toISOString(),
          next_refresh_at: new Date(Date.now() + CONFIG.ADD_DECK_INTERVAL_MS).toISOString(),
        };

    if (this.mode === "demo") {
      this.contacts = contacts;
      this.notes = notes;
      this.candidates = candidates;
      this.deckState = deckState;
      this.saveDemoToStorage();
      this.emit();
      return {
        contacts: contacts.length,
        notes: notes.length,
        candidates: candidates.length,
      };
    }

    if (contacts.length > 0) {
      const { error } = await this.supabase.from("contacts").upsert(contacts);
      if (error) throw error;
    }
    if (notes.length > 0) {
      const { error } = await this.supabase.from("contact_notes").upsert(notes);
      if (error) throw error;
    }
    if (candidates.length > 0) {
      const { error } = await this.supabase.from("candidate_pool").upsert(candidates);
      if (error) throw error;
    }
    await this.supabase.from("add_deck_state").upsert(deckState);
    await this.loadAll();

    return {
      contacts: contacts.length,
      notes: notes.length,
      candidates: candidates.length,
    };
  }
}
