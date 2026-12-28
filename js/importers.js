// ============================================================================
// Personal Network — Client-Side CSV / JSON Archive Importers
// Supports:
//  - LinkedIn Connections.csv (RFC-4180 CSV, skips optional preamble notes)
//  - Instagram followers*.json & following.json (cross-referenced for mutuals)
//  - Full JSON Backup validation
// ============================================================================

import { normalizeInstagramHandle } from "./utils.js";

/**
 * RFC-4180 compliant CSV parser handling quotes, escaped quotes, embedded
 * commas/newlines, CRLF/LF, and UTF-8 BOM.
 */
export function parseCsv(text) {
  const src = String(text || "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" && next === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i++;
    } else if (ch === "\n" || ch === "\r") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => String(cell).trim() !== ""));
}

/**
 * Parse LinkedIn Connections.csv into normalized candidate objects.
 * Automatically finds the header row containing "First Name" (LinkedIn prepends
 * a 3-line Notes disclaimer at the top of Connections.csv exports).
 */
export function parseLinkedInCsv(csvText) {
  const rows = parseCsv(csvText);
  if (rows.length === 0) {
    throw new Error("The CSV file appears to be empty.");
  }

  const headerIdx = rows.findIndex((r) =>
    r.some((cell) => String(cell).trim().toLowerCase() === "first name")
  );

  if (headerIdx === -1) {
    throw new Error(
      'Could not find a "First Name" header row. Please select a LinkedIn Connections.csv export.'
    );
  }

  const headers = rows[headerIdx].map((h) => String(h).trim().toLowerCase());
  const col = (name) => headers.indexOf(name.toLowerCase());

  const iFirst = col("First Name");
  const iLast = col("Last Name");
  const iUrl = col("URL");
  const iEmail = col("Email Address");
  const iCompany = col("Company");
  const iPosition = col("Position");
  const iConnected = col("Connected On");

  const candidates = [];

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i];
    const first = iFirst >= 0 ? String(r[iFirst] || "").trim() : "";
    const last = iLast >= 0 ? String(r[iLast] || "").trim() : "";
    const fullName = `${first} ${last}`.trim();
    if (!fullName) continue;

    candidates.push({
      full_name: fullName,
      headline_role: iPosition >= 0 ? String(r[iPosition] || "").trim() : "",
      organization: iCompany >= 0 ? String(r[iCompany] || "").trim() : "",
      linkedin_url: iUrl >= 0 ? String(r[iUrl] || "").trim() : "",
      instagram_handle: "",
      email: iEmail >= 0 ? String(r[iEmail] || "").trim() : "",
      source: "linkedin",
      is_mutual: false,
      connected_on: iConnected >= 0 ? String(r[iConnected] || "").trim() : "",
    });
  }

  return candidates;
}

/**
 * Extract Instagram username entries from Meta's followers*.json or following.json formats.
 */
function extractIgHandles(parsed) {
  let list = [];
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && Array.isArray(parsed.relationships_following)) {
    list = parsed.relationships_following;
  } else if (parsed && Array.isArray(parsed.relationships_followers)) {
    list = parsed.relationships_followers;
  } else if (parsed && typeof parsed === "object") {
    // Fallback: locate the first array value whose entries look like Instagram export rows
    const candidateArray = Object.values(parsed).find((v) => Array.isArray(v));
    if (candidateArray) list = candidateArray;
  }

  const out = new Map();

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const sld = Array.isArray(item.string_list_data) ? item.string_list_data[0] : null;
    const rawHandle =
      sld?.value ||
      item.title ||
      (sld?.href ? normalizeInstagramHandle(sld.href) : "");
    const handle = normalizeInstagramHandle(rawHandle);
    if (!handle) continue;

    let connectedOn = "";
    if (sld?.timestamp) {
      const d = new Date(Number(sld.timestamp) * 1000);
      if (!Number.isNaN(d.getTime())) {
        connectedOn = d.toLocaleDateString(undefined, {
          day: "2-digit",
          month: "short",
          year: "numeric",
        });
      }
    }

    if (!out.has(handle)) {
      out.set(handle, { handle, connectedOn });
    }
  }

  return out;
}

/**
 * Parse multiple Instagram JSON files (followers_1.json, followers_2.json, following.json)
 * and cross-reference handles to set is_mutual = true when present in both lists.
 */
export async function parseInstagramFiles(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) {
    throw new Error("Please select at least one Instagram JSON file.");
  }

  const followers = new Map();
  const following = new Map();
  let unclassified = 0;

  for (const file of files) {
    let parsed;
    try {
      const text = await file.text();
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`Could not parse JSON in "${file.name}".`);
    }

    const name = file.name.toLowerCase();
    const entries = extractIgHandles(parsed);

    const isFollowing =
      name.includes("following") ||
      (parsed && Array.isArray(parsed.relationships_following));
    const isFollower =
      name.includes("follower") ||
      (parsed && Array.isArray(parsed.relationships_followers));

    if (isFollowing) {
      for (const [k, v] of entries) following.set(k, v);
    } else if (isFollower) {
      for (const [k, v] of entries) followers.set(k, v);
    } else {
      unclassified += 1;
      for (const [k, v] of entries) followers.set(k, v);
    }
  }

  const allHandles = new Set([...followers.keys(), ...following.keys()]);
  if (allHandles.size === 0) {
    throw new Error("No Instagram handles found in the selected file(s).");
  }

  const candidates = [];
  let mutualCount = 0;

  for (const handle of allHandles) {
    const inFollowers = followers.has(handle);
    const inFollowing = following.has(handle);
    const isMutual = inFollowers && inFollowing;
    if (isMutual) mutualCount++;

    const meta = following.get(handle) || followers.get(handle);
    candidates.push({
      full_name: `@${handle}`,
      headline_role: isMutual
        ? "Instagram Mutual"
        : inFollowing
        ? "Instagram Following"
        : "Instagram Follower",
      organization: "",
      linkedin_url: "",
      instagram_handle: handle,
      email: "",
      source: "instagram",
      is_mutual: isMutual,
      connected_on: meta?.connectedOn || "",
    });
  }

  return {
    candidates,
    followersCount: followers.size,
    followingCount: following.size,
    mutualCount,
    unclassified,
  };
}

/**
 * Validate a full JSON backup payload before import.
 */
export function validateBackupPayload(raw) {
  if (!raw || typeof raw !== "object") {
    throw new Error("Invalid backup file: expected a JSON object.");
  }
  const contacts = Array.isArray(raw.contacts) ? raw.contacts : null;
  if (!contacts) {
    throw new Error('Invalid backup file: missing "contacts" array.');
  }
  return {
    contacts,
    contact_notes: Array.isArray(raw.contact_notes) ? raw.contact_notes : [],
    candidate_pool: Array.isArray(raw.candidate_pool) ? raw.candidate_pool : [],
    add_deck_state:
      raw.add_deck_state && typeof raw.add_deck_state === "object"
        ? raw.add_deck_state
        : null,
  };
}
