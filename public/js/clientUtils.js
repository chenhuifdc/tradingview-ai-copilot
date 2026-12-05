/**
 * Shared client-side utilities:
 * - Quota-safe and private-mode-safe localStorage accessors
 * - Modern Clipboard API helper (no deprecated document.execCommand)
 * - Deterministic numeric clamping
 */

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function safeStorageGet(key, fallback = null) {
  if (typeof localStorage === 'undefined') return fallback;
  try {
    const val = localStorage.getItem(key);
    return val === null ? fallback : val;
  } catch {
    return fallback;
  }
}

export function safeStorageGetJson(key, fallback = null) {
  const raw = safeStorageGet(key, null);
  if (raw === null || raw === '') return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function safeStorageSet(key, value) {
  if (typeof localStorage === 'undefined') return false;
  try {
    localStorage.setItem(key, String(value));
    return true;
  } catch {
    return false;
  }
}

export function safeStorageSetJson(key, value) {
  if (typeof localStorage === 'undefined') return false;
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function safeStorageRemove(key) {
  if (typeof localStorage === 'undefined') return false;
  try {
    localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/**
 * Copy plain text to the system clipboard using the modern Clipboard API.
 * Returns true on success and false when clipboard permission is unavailable.
 */
export async function copyTextToClipboard(text) {
  const content = String(text ?? '');
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(content);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}
