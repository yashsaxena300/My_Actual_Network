// ============================================================================
// Personal Network — Shared Utilities
// ============================================================================

const AVATAR_PALETTE = [
  "#0f766e", // teal
  "#0369a1", // sky blue
  "#1d4ed8", // marine blue
  "#047857", // emerald
  "#b45309", // amber ochre
  "#c2410c", // terracotta
  "#be123c", // rose crimson
  "#334155", // slate
  "#0e7490", // cyan slate
  "#4d7c0f", // olive green
  "#9a3412", // burnt sienna
  "#155e75", // deep fjord
];

export function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function safeUrl(raw) {
  if (!raw) return "";
  const trimmed = String(raw).trim();
  if (!trimmed) return "";
  const withScheme =
    /^(https?:\/\/|mailto:)/i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (["http:", "https:", "mailto:"].includes(parsed.protocol)) {
      return parsed.href;
    }
  } catch {
    return "";
  }
  return "";
}

export function getInitials(name) {
  if (!name) return "?";
  const parts = String(name)
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function getAvatarColor(seed) {
  const s = String(seed || "");
  let hash = 0;
  for (let i = 0; i < s.length; i++) {
    hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}

export function normalizeName(name) {
  return String(name || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeInstagramHandle(raw) {
  if (!raw) return "";
  return String(raw)
    .trim()
    .replace(/^@+/, "")
    .replace(/^https?:\/\/(www\.)?instagram\.com\//i, "")
    .replace(/[/?#].*$/, "")
    .toLowerCase();
}

export function normalizeLinkedInUrl(raw) {
  if (!raw) return "";
  const trimmed = String(raw).trim().toLowerCase();
  if (!trimmed) return "";
  return trimmed
    .replace(/^https?:\/\/(www\.)?/, "")
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "");
}

/**
 * Compute automatic relationship status from last_contacted_at and follow_up_days.
 * - Active (green): <= 0.6 * follow_up_days
 * - Check In Soon (amber): between 0.6 * and 1.0 * follow_up_days
 * - Overdue (red): > follow_up_days or null
 */
export function computeStatus(contact) {
  const cadence = Number(contact?.follow_up_days) || 90;
  const rawLast = contact?.last_contacted_at;

  if (!rawLast) {
    return {
      key: "overdue",
      label: "Overdue",
      detail: "Never contacted",
      daysAgo: null,
      cadence,
      ratio: Infinity,
    };
  }

  const lastMs = new Date(rawLast).getTime();
  if (Number.isNaN(lastMs)) {
    return {
      key: "overdue",
      label: "Overdue",
      detail: "Never contacted",
      daysAgo: null,
      cadence,
      ratio: Infinity,
    };
  }

  const daysAgo = Math.max(0, (Date.now() - lastMs) / 86400000);
  const rounded = Math.floor(daysAgo);
  const agoText =
    rounded === 0 ? "Today" : rounded === 1 ? "1d ago" : `${rounded}d ago`;
  const ratio = daysAgo / cadence;

  if (ratio <= 0.6) {
    return {
      key: "active",
      label: "Active",
      detail: agoText,
      daysAgo: rounded,
      cadence,
      ratio,
    };
  }

  if (ratio <= 1.0) {
    return {
      key: "soon",
      label: "Check In Soon",
      detail: agoText,
      daysAgo: rounded,
      cadence,
      ratio,
    };
  }

  return {
    key: "overdue",
    label: "Overdue",
    detail: agoText,
    daysAgo: rounded,
    cadence,
    ratio,
  };
}

export function formatSourceLabel(source) {
  switch (source) {
    case "linkedin":
      return "LinkedIn";
    case "instagram":
      return "Instagram";
    case "both":
      return "LI + IG";
    default:
      return "Manual";
  }
}

export function formatDateTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function formatDateWithTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function toDatetimeLocalValue(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

export function formatCountdown(msRemaining) {
  const totalSec = Math.max(0, Math.floor(msRemaining / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
}

export function generateId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function debounce(fn, waitMs = 400) {
  let timer = null;
  const debounced = (...args) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, waitMs);
  };
  debounced.cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
  debounced.flush = (...args) => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
      fn(...args);
    }
  };
  return debounced;
}

/**
 * Minimal, XSS-safe Markdown renderer for scratchpad preview.
 * Escapes all HTML before applying lightweight formatting rules.
 */
export function renderMarkdownLite(md) {
  if (!md || !String(md).trim()) {
    return '<p style="color:var(--text-tertiary);font-style:italic;">Nothing in the scratchpad yet.</p>';
  }

  const lines = String(md).replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let inList = false;

  const formatInline = (text) => {
    let s = escapeHtml(text);
    // Inline code
    s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
    // Bold
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    // Italic
    s = s.replace(/(^|\W)\*([^*\n]+)\*(?=\W|$)/g, "$1<em>$2</em>");
    // Links [label](url)
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
      const safe = safeUrl(url);
      if (!safe) return label;
      return `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    });
    return s;
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (/^\s*[-*]\s+/.test(line)) {
      if (!inList) {
        out.push("<ul>");
        inList = true;
      }
      out.push(`<li>${formatInline(line.replace(/^\s*[-*]\s+/, ""))}</li>`);
      continue;
    }

    if (inList) {
      out.push("</ul>");
      inList = false;
    }

    if (!line.trim()) continue;
    if (/^###\s+/.test(line)) {
      out.push(`<h3>${formatInline(line.replace(/^###\s+/, ""))}</h3>`);
    } else if (/^##\s+/.test(line)) {
      out.push(`<h2>${formatInline(line.replace(/^##\s+/, ""))}</h2>`);
    } else if (/^#\s+/.test(line)) {
      out.push(`<h1>${formatInline(line.replace(/^#\s+/, ""))}</h1>`);
    } else {
      out.push(`<p>${formatInline(line)}</p>`);
    }
  }

  if (inList) out.push("</ul>");
  return out.join("");
}

export function refreshIcons() {
  if (window.lucide && typeof window.lucide.createIcons === "function") {
    window.lucide.createIcons();
  }
}

export function hasCoordinates(contact) {
  return (
    contact &&
    contact.lat !== null &&
    contact.lat !== undefined &&
    contact.lng !== null &&
    contact.lng !== undefined &&
    Number.isFinite(Number(contact.lat)) &&
    Number.isFinite(Number(contact.lng))
  );
}
