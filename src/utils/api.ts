const STORAGE_KEY = 'oddsbell_api_base_url_v1';
const BUILD_BASE = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');

export function validateApiBaseUrl(raw: string): {
  ok: boolean;
  normalized: string;
  error?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, normalized: '' };
  }

  try {
    const parsed = new URL(trimmed);
    const isLocalHost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocalHost)) {
      return {
        ok: false,
        normalized: '',
        error: 'Backend server URL must use https:// (or http://localhost for local testing).',
      };
    }
    const normalized = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
    return { ok: true, normalized };
  } catch {
    return {
      ok: false,
      normalized: '',
      error: 'Enter a valid server URL (e.g. https://your-app.run.app).',
    };
  }
}

export function getSavedApiBaseUrl(): string {
  try {
    const stored = (localStorage.getItem(STORAGE_KEY) || '').trim();
    if (!stored) return '';
    const check = validateApiBaseUrl(stored);
    return check.ok ? check.normalized : '';
  } catch {
    return '';
  }
}

export function getBuildApiBaseUrl(): string {
  return BUILD_BASE;
}

export function getActiveApiBaseUrl(): string {
  return getSavedApiBaseUrl() || BUILD_BASE;
}

export function saveApiBaseUrl(raw: string): {
  ok: boolean;
  normalized: string;
  error?: string;
} {
  const check = validateApiBaseUrl(raw);
  if (!check.ok) return check;
  try {
    if (check.normalized) {
      localStorage.setItem(STORAGE_KEY, check.normalized);
    } else {
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // Storage unavailable
  }
  return check;
}

export function apiUrl(path: string): string {
  const base = getActiveApiBaseUrl();
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  if (!base) return normalizedPath;
  return `${base}${normalizedPath}`;
}
