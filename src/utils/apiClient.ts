import type {
  AlertLogEntry,
  LiveEventOutcome,
  LiveEventSummary,
  MarketSide,
  OddsAlarm,
  ServerStatus,
  SportInfo,
  TriggerDirection,
} from '../types';
import { apiUrl, getActiveApiBaseUrl } from './api';
import {
  hasNativeBackgroundPlugin,
  pullNativeBackgroundState,
  stopNativeAlarmSound,
  syncNativeBackgroundState,
} from './nativeBackground';

const ODDS_API_BASE = 'https://raspy-mud-6530.cineandseries360.workers.dev';
const CREX_EXCHANGE_BOOKMAKERS = 'betfair_ex_uk,betfair_ex_eu,betfair_ex_au';
const NTFY_BASE = 'https://ntfy.sh';

const ODDS_KEY_REGEX = /^[A-Za-z0-9_-]{8,128}$/;
const NTFY_TOPIC_REGEX = /^[A-Za-z0-9_-]{3,64}$/;
const SPORT_KEY_REGEX = /^[a-z0-9_]{2,64}$/;
const EVENT_ID_REGEX = /^[A-Za-z0-9_-]{1,80}$/;

function normalizeOddsApiKeyInput(raw: string): string {
  let cleaned = raw.trim();
  if (/^ODDS_API_KEY\s*=/i.test(cleaned)) {
    cleaned = cleaned.replace(/^ODDS_API_KEY\s*=/i, '').trim();
  }
  cleaned = cleaned.replace(/^['"`]+|['"`]+$/g, '').trim();
  return cleaned;
}

const STANDALONE_ALARMS_KEY = 'oddsbell_alarms_v1';
const STANDALONE_HISTORY_KEY = 'oddsbell_history_v1';
const SAVED_ODDS_API_KEY_STORAGE = 'oddsbell_odds_api_key_v1';
const SAVED_NTFY_TOPIC_STORAGE = 'oddsbell_ntfy_topic_v1';

function loadSavedOddsApiKey(): string | null {
  try {
    const raw = localStorage.getItem(SAVED_ODDS_API_KEY_STORAGE);
    if (!raw) return null;
    const cleaned = normalizeOddsApiKeyInput(raw);
    return ODDS_KEY_REGEX.test(cleaned) ? cleaned : null;
  } catch {
    return null;
  }
}

function persistSavedOddsApiKey(key: string | null): void {
  try {
    if (key) {
      localStorage.setItem(SAVED_ODDS_API_KEY_STORAGE, key);
    } else {
      localStorage.removeItem(SAVED_ODDS_API_KEY_STORAGE);
    }
  } catch {
    // Ignore storage errors
  }
}

function loadSavedNtfyTopic(): string {
  try {
    const raw = (localStorage.getItem(SAVED_NTFY_TOPIC_STORAGE) || '').trim();
    return NTFY_TOPIC_REGEX.test(raw) ? raw : '';
  } catch {
    return '';
  }
}

function persistSavedNtfyTopic(topic: string | null): void {
  try {
    if (topic) {
      localStorage.setItem(SAVED_NTFY_TOPIC_STORAGE, topic);
    } else {
      localStorage.removeItem(SAVED_NTFY_TOPIC_STORAGE);
    }
  } catch {
    // Ignore storage errors
  }
}

export function hasSavedManualOddsKey(): boolean {
  return Boolean(loadSavedOddsApiKey());
}

// Persisted locally so the API key never expires after exiting the app; only removed when user clears it manually
let standaloneOddsApiKey: string | null = loadSavedOddsApiKey();
let standaloneNtfyTopic = loadSavedNtfyTopic();
let standaloneCreditsRemaining: number | null = null;
let standaloneCreditsUsed: number | null = null;
let lastDetectedMode: 'server' | 'standalone' = 'server';

const ODDS_CACHE_TTL_MS = 800;
const directOddsCache = new Map<string, { ts: number; events: OddsApiEvent[] }>();

interface OddsApiEvent {
  id: string;
  sport_key: string;
  sport_title: string;
  commence_time: string;
  home_team: string;
  away_team: string;
  is_live?: boolean;
  has_active_odds?: boolean;
  bookmakers?: Array<{
    key: string;
    title: string;
    markets?: Array<{
      key: string;
      outcomes?: Array<{
        name: string;
        price: number;
      }>;
    }>;
  }>;
}

type FetchResult<T> =
  | { kind: 'ok'; data: T }
  | { kind: 'http_error'; status: number; error: string }
  | { kind: 'not_json_backend' }
  | { kind: 'network_error'; error: string };

export function getBackendMode(): 'server' | 'standalone' {
  return lastDetectedMode;
}

async function safeBackendFetch<T>(path: string, init?: RequestInit): Promise<FetchResult<T>> {
  try {
    const res = await fetch(apiUrl(path), init);
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const rawText = await res.text();
    const trimmed = rawText.trimStart();

    // Detect HTML fallback (e.g., Capacitor Android APK dist/index.html or static host)
    const looksLikeHtml =
      contentType.includes('text/html') ||
      trimmed.startsWith('<!doctype') ||
      trimmed.startsWith('<!DOCTYPE') ||
      trimmed.startsWith('<html') ||
      trimmed.startsWith('<');

    if (looksLikeHtml) {
      return { kind: 'not_json_backend' };
    }

    let parsed: unknown = null;
    if (trimmed) {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return { kind: 'not_json_backend' };
      }
    }

    lastDetectedMode = 'server';

    if (!res.ok) {
      const msg =
        parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error?: unknown }).error === 'string'
          ? (parsed as { error: string }).error
          : `Server returned HTTP ${res.status}`;
      return { kind: 'http_error', status: res.status, error: msg };
    }

    return { kind: 'ok', data: parsed as T };
  } catch (err) {
    return {
      kind: 'network_error',
      error: err instanceof Error ? err.message : 'Network error',
    };
  }
}

// --- Standalone local store & direct API helpers (for Android APK / static mode) ---

function getSavedSoundEnabled(): boolean {
  try {
    const raw = localStorage.getItem('oddsbell_prefs_v1');
    if (!raw) return true;
    const parsed = JSON.parse(raw) as { soundEnabled?: unknown };
    return parsed.soundEnabled !== false;
  } catch {
    return true;
  }
}

function getSavedPrefNtfyTopic(): string {
  try {
    const raw = localStorage.getItem('oddsbell_prefs_v1');
    if (!raw) return '';
    const parsed = JSON.parse(raw) as { ntfyTopic?: unknown };
    return typeof parsed.ntfyTopic === 'string' ? validateTopic(parsed.ntfyTopic) : '';
  } catch {
    return '';
  }
}

export async function syncBackgroundAlarmService(alarmsOverride?: OddsAlarm[]): Promise<void> {
  if (!hasNativeBackgroundPlugin()) return;
  const alarms = alarmsOverride ?? loadLocalAlarms();
  const apiKey = standaloneOddsApiKey || loadSavedOddsApiKey() || '';
  const ntfyTopic = standaloneNtfyTopic || loadSavedNtfyTopic() || getSavedPrefNtfyTopic();
  await syncNativeBackgroundState({
    apiKey,
    ntfyTopic,
    alarms,
    soundEnabled: getSavedSoundEnabled(),
  });
}

let lastAppliedBgUpdateTs = 0;

export async function pullNativeBackgroundUpdates(): Promise<{
  changed: boolean;
  running: boolean;
  ringing: boolean;
}> {
  if (!hasNativeBackgroundPlugin()) {
    return { changed: false, running: false, ringing: false };
  }

  const bg = await pullNativeBackgroundState();
  if (!bg) {
    return { changed: false, running: false, ringing: false };
  }

  let changed = false;

  if (bg.history.length > 0) {
    const currentHistory = loadLocalHistory();
    const seen = new Set(currentHistory.map((h) => h.id));
    const additions = bg.history.filter((h) => h && h.id && !seen.has(h.id));
    if (additions.length > 0) {
      const merged = [...additions, ...currentHistory]
        .sort((a, b) => b.ts - a.ts)
        .slice(0, 200);
      saveLocalHistory(merged);
      changed = true;
    }
  }

  if (bg.alarms && bg.alarms.length > 0 && bg.lastBgUpdateTs > lastAppliedBgUpdateTs) {
    lastAppliedBgUpdateTs = bg.lastBgUpdateTs;
    const localList = loadLocalAlarms();
    if (localList.length === 0) {
      saveLocalAlarmsRaw(bg.alarms);
      changed = true;
    } else {
      const bgById = new Map(bg.alarms.map((a) => [a.id, a]));
      const merged = localList.map((localAlarm) => {
        const bgAlarm = bgById.get(localAlarm.id);
        if (!bgAlarm) return localAlarm;
        const bgFresh =
          (bgAlarm.lastCheckedAt ?? 0) > (localAlarm.lastCheckedAt ?? 0) ||
          (bgAlarm.triggeredAt ?? 0) > (localAlarm.triggeredAt ?? 0) ||
          (localAlarm.status === 'scheduled' && bgAlarm.status !== 'scheduled') ||
          (localAlarm.status === 'watching' &&
            (bgAlarm.status === 'triggered' || bgAlarm.status === 'expired' || bgAlarm.status === 'error'));
        if (!bgFresh) return localAlarm;
        changed = true;
        return {
          ...localAlarm,
          status: bgAlarm.status,
          currentPrice: bgAlarm.currentPrice,
          bestBookmaker: bgAlarm.bestBookmaker,
          lastCheckedAt: bgAlarm.lastCheckedAt,
          nextCheckAt: bgAlarm.nextCheckAt,
          triggeredAt: bgAlarm.triggeredAt,
          triggeredPrice: bgAlarm.triggeredPrice,
          lastError: bgAlarm.lastError,
          priceHistory: bgAlarm.priceHistory?.length ? bgAlarm.priceHistory : localAlarm.priceHistory,
          resolvedSportKey: bgAlarm.resolvedSportKey ?? localAlarm.resolvedSportKey,
          resolvedSportTitle: bgAlarm.resolvedSportTitle ?? localAlarm.resolvedSportTitle,
          resolvedDirection: bgAlarm.resolvedDirection ?? localAlarm.resolvedDirection,
          eventId: bgAlarm.eventId ?? localAlarm.eventId,
          matchLabel: bgAlarm.matchLabel ?? localAlarm.matchLabel,
          commenceTime: bgAlarm.commenceTime ?? localAlarm.commenceTime,
        };
      });
      if (changed) {
        saveLocalAlarmsRaw(merged);
      }
    }
  }

  return { changed, running: bg.running, ringing: bg.ringing };
}

function loadLocalAlarms(): OddsAlarm[] {
  try {
    const raw = localStorage.getItem(STANDALONE_ALARMS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OddsAlarm[]) : [];
  } catch {
    return [];
  }
}

function saveLocalAlarmsRaw(list: OddsAlarm[]): void {
  try {
    localStorage.setItem(STANDALONE_ALARMS_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota
  }
}

function saveLocalAlarms(list: OddsAlarm[]): void {
  saveLocalAlarmsRaw(list);
  void syncBackgroundAlarmService(list);
}

function loadLocalHistory(): AlertLogEntry[] {
  try {
    const raw = localStorage.getItem(STANDALONE_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AlertLogEntry[]) : [];
  } catch {
    return [];
  }
}

function saveLocalHistory(list: AlertLogEntry[]): void {
  try {
    localStorage.setItem(STANDALONE_HISTORY_KEY, JSON.stringify(list.slice(0, 200)));
  } catch {
    // Ignore storage quota
  }
}

function appendLocalHistory(entry: Omit<AlertLogEntry, 'id' | 'ts'>): AlertLogEntry {
  const full: AlertLogEntry = {
    ...entry,
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    ts: Date.now(),
  };
  const list = [full, ...loadLocalHistory()].slice(0, 200);
  saveLocalHistory(list);
  return full;
}

function safeHttpsUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    return u.protocol === 'https:' ? u.toString() : '';
  } catch {
    return '';
  }
}

function validateTopic(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  return NTFY_TOPIC_REGEX.test(trimmed) ? trimmed : '';
}

function validateSportKey(raw: unknown): string {
  if (typeof raw !== 'string') return 'auto_cricket';
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === 'auto_cricket') return 'auto_cricket';
  return SPORT_KEY_REGEX.test(trimmed) ? trimmed : 'auto_cricket';
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function buildStandaloneAlarm(
  body: Record<string, unknown>,
  existingId?: string
): OddsAlarm {
  const team = typeof body.team === 'string' ? body.team.trim().slice(0, 80) : '';
  if (!team) throw new Error('Team name is required.');

  const side: MarketSide = body.side === 'lay' ? 'lay' : 'back';
  const direction: TriggerDirection =
    body.direction === 'down' || body.direction === 'up' ? body.direction : 'auto';
  const targetOdds = Number(clamp(body.targetOdds, 1.01, 1000, 1.3).toFixed(2));
  const pollIntervalSec = Math.round(clamp(body.pollIntervalSec, 1, 86400, 5));
  const stake = Number(clamp(body.stake, 0, 1_000_000, 1000).toFixed(2));
  const repeatAlerts = Math.round(clamp(body.repeatAlerts, 1, 3, 3));
  const sportKey = validateSportKey(body.sportKey);
  const ntfyTopic = validateTopic(body.ntfyTopic);
  const bookmakerUrl = safeHttpsUrl(body.bookmakerUrl);
  const exchangeOnly = body.exchangeOnly !== false;
  const now = Date.now();

  const eventId =
    typeof body.eventId === 'string' && EVENT_ID_REGEX.test(body.eventId.trim())
      ? body.eventId.trim()
      : undefined;

  const sStart =
    typeof body.scheduleStartAt === 'number' && Number.isFinite(body.scheduleStartAt)
      ? Math.round(body.scheduleStartAt)
      : null;
  const sEnd =
    typeof body.scheduleEndAt === 'number' && Number.isFinite(body.scheduleEndAt)
      ? Math.round(body.scheduleEndAt)
      : null;

  let watchDurationMin =
    body.watchDurationMin === null || body.watchDurationMin === undefined || body.watchDurationMin === ''
      ? null
      : Math.min(1440, Math.max(1, Math.round(Number(body.watchDurationMin) || 0))) || null;

  if (sStart !== null && sEnd !== null) {
    if (sEnd <= sStart) throw new Error('End time must be after start time.');
    if (sEnd <= now) throw new Error('Scheduled end time must be in the future.');
    watchDurationMin = Math.max(1, Math.round((sEnd - sStart) / 60_000));
  }

  let status: OddsAlarm['status'] = body.status === 'paused' ? 'paused' : 'watching';
  let expiresAt: number | null = null;
  let nextCheckAt: number | null = null;

  if (sStart !== null && sEnd !== null) {
    expiresAt = sEnd;
    if (status !== 'paused') {
      if (sStart > now) {
        status = 'scheduled';
        nextCheckAt = sStart;
      } else {
        status = 'watching';
        nextCheckAt = now + 1500;
      }
    }
  } else {
    expiresAt = watchDurationMin !== null ? now + watchDurationMin * 60_000 : null;
    nextCheckAt = status === 'watching' ? now + 1500 : null;
  }

  return {
    id: existingId || `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    team,
    sportKey,
    eventId,
    resolvedSportKey: sportKey !== 'auto_cricket' ? sportKey : undefined,
    resolvedSportTitle:
      typeof body.resolvedSportTitle === 'string' ? body.resolvedSportTitle.slice(0, 80) : undefined,
    matchLabel:
      typeof body.matchLabel === 'string' ? body.matchLabel.trim().slice(0, 120) || undefined : undefined,
    commenceTime: typeof body.commenceTime === 'string' ? body.commenceTime.slice(0, 40) : undefined,
    targetOdds,
    side,
    direction,
    resolvedDirection: direction === 'auto' ? undefined : direction,
    pollIntervalSec,
    watchDurationMin,
    scheduleStartAt: sStart !== null && sEnd !== null ? sStart : null,
    scheduleEndAt: sStart !== null && sEnd !== null ? sEnd : null,
    expiresAt,
    stake,
    ntfyTopic,
    bookmakerUrl,
    exchangeOnly,
    repeatAlerts,
    status,
    currentPrice: null,
    lastCheckedAt: null,
    nextCheckAt,
    triggeredAt: null,
    triggeredPrice: null,
    lastError: null,
    priceHistory: [],
    createdAt: now,
  };
}

async function directFetchOddsApi<T>(
  endpointPath: string,
  queryParams: Record<string, string> = {}
): Promise<T> {
  if (!standaloneOddsApiKey) {
    throw new Error('Enter ODDS_API_KEY in the Env & Secrets menu to enable live odds polling.');
  }

  const url = new URL(`${ODDS_API_BASE}${endpointPath}`);
  url.searchParams.set('apiKey', standaloneOddsApiKey);
  for (const [k, v] of Object.entries(queryParams)) {
    url.searchParams.set(k, v);
  }

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 18000);
  try {
    const res = await fetch(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });

    const rem = res.headers.get('x-requests-remaining');
    const used = res.headers.get('x-requests-used');
    if (rem !== null && !Number.isNaN(Number(rem))) standaloneCreditsRemaining = Number(rem);
    if (used !== null && !Number.isNaN(Number(used))) standaloneCreditsUsed = Number(used);

    const rawText = await res.text().catch(() => '');

    if (!res.ok) {
      const msg =
        res.status === 401
          ? 'Invalid ODDS_API_KEY (401 Unauthorized).'
          : res.status === 429
            ? 'The Odds API rate limit or monthly quota reached (429).'
            : `The Odds API error (${res.status}): ${rawText.slice(0, 120)}`;
      throw new Error(msg);
    }

    const trimmed = rawText.trimStart();
    if (trimmed.startsWith('<')) {
      throw new Error('The Odds API returned an unexpected HTML response. Please retry shortly.');
    }

    try {
      return JSON.parse(rawText) as T;
    } catch {
      throw new Error('The Odds API returned an invalid response format.');
    }
  } finally {
    window.clearTimeout(timeout);
  }
}

async function directFetchSportOdds(
  sportKey: string,
  exchangeOnly: boolean,
  includeLay: boolean,
  bypassCache = false
): Promise<OddsApiEvent[]> {
  if (!SPORT_KEY_REGEX.test(sportKey)) throw new Error('Invalid sport key.');
  const cacheKey = `${sportKey}:${exchangeOnly ? 'ex' : 'all'}:${includeLay && exchangeOnly ? 'lay' : 'h2h'}`;
  if (!bypassCache) {
    const cached = directOddsCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < ODDS_CACHE_TTL_MS) {
      return cached.events;
    }
  }

  const params: Record<string, string> = {
    markets: includeLay && exchangeOnly ? 'h2h,h2h_lay' : 'h2h',
    oddsFormat: 'decimal',
  };
  if (exchangeOnly) {
    params.bookmakers = CREX_EXCHANGE_BOOKMAKERS;
  } else {
    params.regions = 'uk,eu,au';
  }

  const events = await directFetchOddsApi<OddsApiEvent[]>(`/sports/${sportKey}/odds`, params);
  directOddsCache.set(cacheKey, { ts: Date.now(), events });
  return events;
}

function summarizeEvents(events: OddsApiEvent[]): LiveEventSummary[] {
  return events
    .slice()
    .sort((a, b) => new Date(a.commence_time).getTime() - new Date(b.commence_time).getTime())
    .map((ev) => {
      const teamMap = new Map<string, LiveEventOutcome>();
      const ensure = (name: string): LiveEventOutcome => {
        const existing = teamMap.get(name);
        if (existing) return existing;
        const created: LiveEventOutcome = {
          name,
          backPrice: null,
          backBookmaker: null,
          layPrice: null,
          layBookmaker: null,
        };
        teamMap.set(name, created);
        return created;
      };
      ensure(ev.home_team);
      ensure(ev.away_team);
      for (const b of ev.bookmakers || []) {
        for (const m of b.markets || []) {
          if (m.key !== 'h2h' && m.key !== 'h2h_lay') continue;
          for (const o of m.outcomes || []) {
            const entry = ensure(o.name);
            if (m.key === 'h2h') {
              if (entry.backPrice === null || o.price > entry.backPrice) {
                entry.backPrice = o.price;
                entry.backBookmaker = b.title || b.key;
              }
            } else if (m.key === 'h2h_lay') {
              if (entry.layPrice === null || o.price < entry.layPrice) {
                entry.layPrice = o.price;
                entry.layBookmaker = b.title || b.key;
              }
            }
          }
        }
      }
      return {
        id: ev.id,
        sportKey: ev.sport_key,
        sportTitle: ev.sport_title,
        homeTeam: ev.home_team,
        awayTeam: ev.away_team,
        commenceTime: ev.commence_time,
        ...(typeof ev.is_live === 'boolean' ? { is_live: ev.is_live } : {}),
        ...(typeof ev.has_active_odds === 'boolean'
          ? { has_active_odds: ev.has_active_odds }
          : {}),
        outcomes: Array.from(teamMap.values()),
      };
    });
}

async function directSendNtfy(
  topic: string,
  title: string,
  message: string,
  clickUrl?: string
): Promise<{ ok: boolean; error?: string }> {
  const safeTopic = validateTopic(topic);
  if (!safeTopic) {
    return {
      ok: false,
      error: 'Invalid ntfy topic. Use 3–64 letters, numbers, dashes, or underscores.',
    };
  }
  const headers: Record<string, string> = {
    Title: title.slice(0, 120),
    Priority: '5',
    Tags: 'rotating_light',
    'Content-Type': 'text/plain; charset=utf-8',
  };
  const safeClick = safeHttpsUrl(clickUrl);
  if (safeClick) headers.Click = safeClick;

  try {
    const res = await fetch(`${NTFY_BASE}/${safeTopic}`, {
      method: 'POST',
      headers,
      body: message.slice(0, 500),
    });
    if (!res.ok) return { ok: false, error: `ntfy.sh returned HTTP ${res.status}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error sending ntfy alert' };
  }
}

async function directEvaluateAlarm(alarm: OddsAlarm): Promise<OddsAlarm> {
  const now = Date.now();
  alarm.lastCheckedAt = now;
  alarm.nextCheckAt = now + alarm.pollIntervalSec * 1000;

  if (!standaloneOddsApiKey) {
    alarm.lastError = 'Enter ODDS_API_KEY in the Env & Secrets menu to enable live odds polling.';
    return alarm;
  }

  try {
    let sportKey = alarm.resolvedSportKey || (alarm.sportKey !== 'auto_cricket' ? alarm.sportKey : '');
    let events: OddsApiEvent[] | null = null;

    if (!sportKey) {
      const sports = await directFetchOddsApi<SportInfo[]>('/sports');
      const cricketSports = sports.filter(
        (s) => s.active && s.key.startsWith('cricket') && SPORT_KEY_REGEX.test(s.key)
      );
      const needle = alarm.team.toLowerCase();
      for (const s of cricketSports) {
        try {
          const evs = await directFetchSportOdds(s.key, alarm.exchangeOnly, true);
          if (
            evs.some(
              (e) =>
                e.home_team.toLowerCase().includes(needle) ||
                e.away_team.toLowerCase().includes(needle)
            )
          ) {
            sportKey = s.key;
            alarm.resolvedSportKey = s.key;
            alarm.resolvedSportTitle = s.title;
            events = evs;
            break;
          }
        } catch {
          // Continue scanning
        }
      }
      if (!sportKey) {
        alarm.lastError = `No active cricket match found for "${alarm.team}" right now.`;
        return alarm;
      }
    }

    if (!events) {
      events = await directFetchSportOdds(sportKey, alarm.exchangeOnly, alarm.side === 'lay');
    }

    const needle = alarm.team.toLowerCase();
    let liveEvent = alarm.eventId ? events.find((e) => e.id === alarm.eventId) : undefined;
    if (!liveEvent && alarm.matchLabel) {
      const lbl = alarm.matchLabel.toLowerCase();
      liveEvent = events.find(
        (e) =>
          `${e.home_team} vs ${e.away_team}`.toLowerCase() === lbl ||
          `${e.away_team} vs ${e.home_team}`.toLowerCase() === lbl
      );
    }
    if (!liveEvent) {
      liveEvent = events
        .filter(
          (e) =>
            e.home_team.toLowerCase().includes(needle) ||
            e.away_team.toLowerCase().includes(needle)
        )
        .sort((a, b) => new Date(a.commence_time).getTime() - new Date(b.commence_time).getTime())[0];
    }

    if (!liveEvent) {
      alarm.lastError = `No active match listed for "${alarm.team}" right now.`;
      return alarm;
    }

    alarm.eventId = liveEvent.id;
    alarm.matchLabel = `${liveEvent.home_team} vs ${liveEvent.away_team}`;
    alarm.commenceTime = liveEvent.commence_time;
    alarm.resolvedSportTitle = liveEvent.sport_title || alarm.resolvedSportTitle;

    const targetMarket = alarm.side === 'lay' ? 'h2h_lay' : 'h2h';
    const candidates: Array<{ price: number; bookmaker: string }> = [];
    for (const b of liveEvent.bookmakers || []) {
      for (const m of b.markets || []) {
        if (m.key !== targetMarket) continue;
        for (const o of m.outcomes || []) {
          if (o.name.toLowerCase().includes(needle) && typeof o.price === 'number') {
            candidates.push({ price: o.price, bookmaker: b.title || b.key });
          }
        }
      }
    }

    if (candidates.length === 0) {
      alarm.lastError = `No ${alarm.side} price available right now (market suspended or unlisted).`;
      return alarm;
    }

    candidates.sort((a, b) => (alarm.side === 'lay' ? a.price - b.price : b.price - a.price));
    const best = candidates[0];

    alarm.lastError = null;
    alarm.currentPrice = best.price;
    alarm.bestBookmaker = best.bookmaker;
    alarm.priceHistory = [...alarm.priceHistory, { ts: now, price: best.price, source: best.bookmaker }].slice(-48);

    if (alarm.direction === 'down' || alarm.direction === 'up') {
      alarm.resolvedDirection = alarm.direction;
    } else if (!alarm.resolvedDirection) {
      alarm.resolvedDirection = best.price > alarm.targetOdds ? 'down' : 'up';
    }

    const isHit =
      alarm.resolvedDirection === 'down'
        ? best.price <= alarm.targetOdds
        : best.price >= alarm.targetOdds;

    if (isHit && alarm.status === 'watching') {
      alarm.status = 'triggered';
      alarm.triggeredAt = now;
      alarm.triggeredPrice = best.price;
      alarm.nextCheckAt = null;
      const title = `${alarm.team} odds ${best.price.toFixed(2)}`;
      const msg = `${alarm.team} (${alarm.side.toUpperCase()}) reached ${best.price.toFixed(2)} — target ${alarm.targetOdds.toFixed(2)} hit on ${best.bookmaker}.`;
      appendLocalHistory({
        alarmId: alarm.id,
        team: alarm.team,
        type: 'triggered',
        message: msg,
        price: best.price,
        targetOdds: alarm.targetOdds,
      });

      const topic = validateTopic(alarm.ntfyTopic || standaloneNtfyTopic);
      if (topic) {
        const pushRes = await directSendNtfy(topic, title, msg, alarm.bookmakerUrl);
        appendLocalHistory({
          alarmId: alarm.id,
          team: alarm.team,
          type: pushRes.ok ? 'ntfy_sent' : 'ntfy_failed',
          message: pushRes.ok
            ? `Phone push sent to ntfy.sh/${topic}`
            : `Phone push failed: ${pushRes.error}`,
          price: best.price,
          targetOdds: alarm.targetOdds,
        });
      }
    }

    return alarm;
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to fetch live odds';
    alarm.lastError = message;
    if (message.includes('401')) {
      alarm.status = 'error';
      alarm.nextCheckAt = null;
    } else if (message.includes('429')) {
      alarm.nextCheckAt = Date.now() + Math.max(alarm.pollIntervalSec * 1000, 10_000);
    }
    appendLocalHistory({
      alarmId: alarm.id,
      team: alarm.team,
      type: 'api_error',
      message,
      targetOdds: alarm.targetOdds,
    });
    return alarm;
  }
}

function advanceStandaloneSchedules(list: OddsAlarm[]): boolean {
  const now = Date.now();
  let changed = false;
  for (const alarm of list) {
    if (alarm.status === 'scheduled' && alarm.scheduleStartAt !== null && alarm.scheduleStartAt <= now) {
      changed = true;
      if (alarm.expiresAt !== null && alarm.expiresAt <= now) {
        alarm.status = 'expired';
        alarm.nextCheckAt = null;
      } else {
        alarm.status = 'watching';
        alarm.nextCheckAt = now;
        appendLocalHistory({
          alarmId: alarm.id,
          team: alarm.team,
          type: 'started',
          message: 'Scheduled checking window started — watching live odds now.',
          price: alarm.currentPrice,
          targetOdds: alarm.targetOdds,
        });
      }
    }
    if (alarm.status === 'watching' && alarm.expiresAt !== null && alarm.expiresAt <= now) {
      changed = true;
      alarm.status = 'expired';
      alarm.nextCheckAt = null;
      appendLocalHistory({
        alarmId: alarm.id,
        team: alarm.team,
        type: 'expired',
        message: 'Checking window ended — polling stopped automatically.',
        price: alarm.currentPrice,
        targetOdds: alarm.targetOdds,
      });
    }
  }
  return changed;
}

let standalonePollingBusy = false;

export async function tickStandaloneScheduler(): Promise<boolean> {
  if (lastDetectedMode !== 'standalone') return false;

  // When running inside the Android APK with the native foreground service, let native Java poll
  // so alarms keep working identically whether the app is open or closed (without double API calls).
  if (hasNativeBackgroundPlugin()) {
    const pulled = await pullNativeBackgroundUpdates();
    const list = loadLocalAlarms();
    const hasActive = list.some((a) => a.status === 'watching' || a.status === 'scheduled');
    if (hasActive && !pulled.running) {
      await syncBackgroundAlarmService(list);
    }
    return pulled.changed;
  }

  const list = loadLocalAlarms();
  let changed = advanceStandaloneSchedules(list);
  if (changed) saveLocalAlarms(list);

  if (standalonePollingBusy || !standaloneOddsApiKey) return changed;
  const now = Date.now();
  const due = list.filter(
    (a) => a.status === 'watching' && a.nextCheckAt !== null && a.nextCheckAt <= now
  );
  if (due.length === 0) return changed;

  standalonePollingBusy = true;
  try {
    await Promise.allSettled(due.map((a) => directEvaluateAlarm(a)));
    saveLocalAlarms(list);
    return true;
  } finally {
    standalonePollingBusy = false;
  }
}

function getStandaloneStatus(): ServerStatus {
  const list = loadLocalAlarms();
  const activeAlarms = list.filter((a) => a.status === 'watching').length;
  return {
    oddsApiConfigured: Boolean(standaloneOddsApiKey),
    oddsApiKeySource: standaloneOddsApiKey ? 'manual' : 'none',
    oddsApiKeyHint: standaloneOddsApiKey
      ? standaloneOddsApiKey.length >= 8
        ? `••••${standaloneOddsApiKey.slice(-4)}`
        : '••••'
      : null,
    defaultNtfyTopic: standaloneNtfyTopic,
    ntfyTopicSource: standaloneNtfyTopic ? 'manual' : 'none',
    creditsRemaining: standaloneCreditsRemaining,
    creditsUsed: standaloneCreditsUsed,
    activeAlarms,
    serverTime: Date.now(),
  };
}

// --- Public Unified API Functions ---

export async function apiGetStatus(): Promise<ServerStatus> {
  const res = await safeBackendFetch<ServerStatus>('/api/status');
  if (res.kind === 'ok') {
    const savedKey = loadSavedOddsApiKey();
    const savedTopic = loadSavedNtfyTopic();
    const needsKeyRestore = Boolean(savedKey && !res.data.oddsApiConfigured);
    const needsTopicRestore = Boolean(savedTopic && !res.data.defaultNtfyTopic);

    if (needsKeyRestore || needsTopicRestore) {
      const restorePayload: { oddsApiKey?: string; ntfyTopic?: string } = {};
      if (needsKeyRestore && savedKey) restorePayload.oddsApiKey = savedKey;
      if (needsTopicRestore && savedTopic) restorePayload.ntfyTopic = savedTopic;

      const restored = await safeBackendFetch<ServerStatus>('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(restorePayload),
      });
      if (restored.kind === 'ok') {
        return {
          ...res.data,
          ...restored.data,
        };
      }
    }
    return res.data;
  }
  if (res.kind === 'not_json_backend' || res.kind === 'network_error') {
    lastDetectedMode = 'standalone';
    if (!standaloneOddsApiKey) {
      standaloneOddsApiKey = loadSavedOddsApiKey();
    }
    if (!standaloneNtfyTopic) {
      standaloneNtfyTopic = loadSavedNtfyTopic();
    }
    return getStandaloneStatus();
  }
  throw new Error(res.error);
}

export async function apiTestConfiguredServer(): Promise<ServerStatus> {
  const res = await safeBackendFetch<ServerStatus>('/api/status');
  if (res.kind === 'ok') return res.data;
  if (res.kind === 'not_json_backend') {
    const base = getActiveApiBaseUrl();
    throw new Error(
      base
        ? `The URL "${base}" returned an HTML webpage instead of the OddsBell JSON API. Check the server URL or clear it to use Standalone Direct Mode.`
        : 'No backend server detected on this origin — running in Standalone Direct Mode.'
    );
  }
  throw new Error(res.error);
}

export async function apiSaveConfig(payload: {
  oddsApiKey?: string;
  clearOddsApiKey?: boolean;
  ntfyTopic?: string;
  clearNtfyTopic?: boolean;
}): Promise<ServerStatus & { mode: 'server' | 'standalone' }> {
  const normalizedPayload = {
    ...payload,
    ...(typeof payload.oddsApiKey === 'string'
      ? { oddsApiKey: normalizeOddsApiKeyInput(payload.oddsApiKey) }
      : {}),
  };

  const res = await safeBackendFetch<ServerStatus>('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(normalizedPayload),
  });

  if (res.kind === 'ok') {
    if (normalizedPayload.clearOddsApiKey) {
      standaloneOddsApiKey = null;
      persistSavedOddsApiKey(null);
    } else if (typeof normalizedPayload.oddsApiKey === 'string' && normalizedPayload.oddsApiKey) {
      standaloneOddsApiKey = normalizedPayload.oddsApiKey;
      persistSavedOddsApiKey(normalizedPayload.oddsApiKey);
    }

    if (normalizedPayload.clearNtfyTopic) {
      standaloneNtfyTopic = '';
      persistSavedNtfyTopic(null);
    } else if (typeof normalizedPayload.ntfyTopic === 'string') {
      const trimmedTopic = normalizedPayload.ntfyTopic.trim();
      standaloneNtfyTopic = trimmedTopic;
      persistSavedNtfyTopic(trimmedTopic || null);
    }

    void syncBackgroundAlarmService();
    return { ...res.data, mode: 'server' };
  }
  if (res.kind === 'http_error') {
    throw new Error(res.error);
  }

  // Fallback to Standalone Direct Mode (e.g., Android APK without hosted backend)
  lastDetectedMode = 'standalone';

  if (normalizedPayload.clearOddsApiKey) {
    standaloneOddsApiKey = null;
    persistSavedOddsApiKey(null);
    directOddsCache.clear();
    standaloneCreditsRemaining = null;
    standaloneCreditsUsed = null;
  } else if (typeof normalizedPayload.oddsApiKey === 'string') {
    const trimmed = normalizedPayload.oddsApiKey;
    if (!trimmed) throw new Error('Enter a valid Odds API key.');
    if (!ODDS_KEY_REGEX.test(trimmed)) {
      throw new Error(
        'API key format looks invalid. Use 8–128 letters, numbers, dashes, or underscores.'
      );
    }
    standaloneOddsApiKey = trimmed;
    persistSavedOddsApiKey(trimmed);
    directOddsCache.clear();
    standaloneCreditsRemaining = null;
    standaloneCreditsUsed = null;
  }

  if (normalizedPayload.clearNtfyTopic) {
    standaloneNtfyTopic = '';
    persistSavedNtfyTopic(null);
  } else if (typeof normalizedPayload.ntfyTopic === 'string') {
    const trimmed = normalizedPayload.ntfyTopic.trim();
    if (!trimmed) {
      standaloneNtfyTopic = '';
      persistSavedNtfyTopic(null);
    } else if (!NTFY_TOPIC_REGEX.test(trimmed)) {
      throw new Error('Invalid ntfy topic. Use 3–64 letters, numbers, dashes, or underscores.');
    } else {
      standaloneNtfyTopic = trimmed;
      persistSavedNtfyTopic(trimmed);
    }
  }

  await syncBackgroundAlarmService();
  return { ...getStandaloneStatus(), mode: 'standalone' };
}

export async function apiGetSports(): Promise<{
  sports: SportInfo[];
  creditsRemaining: number | null;
}> {
  const res = await safeBackendFetch<{ sports: SportInfo[]; creditsRemaining: number | null }>(
    '/api/sports'
  );
  if (res.kind === 'ok') return res.data;
  if (res.kind === 'http_error') throw new Error(res.error);

  lastDetectedMode = 'standalone';
  const sports = await directFetchOddsApi<SportInfo[]>('/sports');
  return {
    sports: sports.filter((s) => s.active),
    creditsRemaining: standaloneCreditsRemaining,
  };
}

export async function apiGetEvents(
  sportKey: string,
  exchangeOnly: boolean,
  bypassCache = false
): Promise<{ events: LiveEventSummary[]; creditsRemaining: number | null }> {
  const qs = new URLSearchParams({ sport: sportKey, exchangeOnly: String(exchangeOnly) });
  if (bypassCache) qs.set('fresh', '1');
  const res = await safeBackendFetch<{ events: LiveEventSummary[]; creditsRemaining: number | null }>(
    `/api/events?${qs.toString()}`
  );
  if (res.kind === 'ok') return res.data;
  if (res.kind === 'http_error') throw new Error(res.error);

  lastDetectedMode = 'standalone';
  const rawEvents = await directFetchSportOdds(sportKey, exchangeOnly, true, bypassCache);
  return {
    events: summarizeEvents(rawEvents),
    creditsRemaining: standaloneCreditsRemaining,
  };
}

export async function apiGetAlarms(): Promise<OddsAlarm[]> {
  const res = await safeBackendFetch<{ alarms: OddsAlarm[] }>('/api/alarms');
  if (res.kind === 'ok') {
    const list = res.data.alarms || [];
    if (hasNativeBackgroundPlugin()) {
      void syncBackgroundAlarmService(list);
    }
    return list;
  }
  if (res.kind === 'http_error') throw new Error(res.error);

  lastDetectedMode = 'standalone';
  const pulled = await pullNativeBackgroundUpdates();
  const list = loadLocalAlarms();
  if (!hasNativeBackgroundPlugin() && advanceStandaloneSchedules(list)) {
    saveLocalAlarms(list);
  } else if (hasNativeBackgroundPlugin()) {
    const hasActive = list.some((a) => a.status === 'watching' || a.status === 'scheduled');
    if (hasActive && !pulled.running) {
      void syncBackgroundAlarmService(list);
    }
  }
  return list.sort((a, b) => b.createdAt - a.createdAt);
}

export async function apiSyncAlarms(saved: OddsAlarm[]): Promise<void> {
  await safeBackendFetch('/api/alarms/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ alarms: saved }),
  });
}

export async function apiCreateAlarm(payload: Record<string, unknown>): Promise<OddsAlarm> {
  const res = await safeBackendFetch<{ alarm: OddsAlarm }>('/api/alarms', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (res.kind === 'ok') return res.data.alarm;
  if (res.kind === 'http_error') throw new Error(res.error);

  lastDetectedMode = 'standalone';
  const alarm = buildStandaloneAlarm(payload);
  if (standaloneOddsApiKey && alarm.status === 'watching') {
    await directEvaluateAlarm(alarm);
  }
  const list = [alarm, ...loadLocalAlarms()];
  saveLocalAlarms(list);
  return alarm;
}

export async function apiCreateAlarmsBatch(
  items: Array<Record<string, unknown>>
): Promise<OddsAlarm[]> {
  const res = await safeBackendFetch<{ alarms: OddsAlarm[] }>('/api/alarms/batch', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ alarms: items }),
  });
  if (res.kind === 'ok') return res.data.alarms || [];
  if (res.kind === 'http_error') throw new Error(res.error);

  lastDetectedMode = 'standalone';
  const created: OddsAlarm[] = [];
  for (const item of items.slice(0, 20)) {
    created.push(buildStandaloneAlarm(item));
  }
  if (standaloneOddsApiKey) {
    await Promise.allSettled(
      created.filter((a) => a.status === 'watching').map((a) => directEvaluateAlarm(a))
    );
  }
  saveLocalAlarms([...created, ...loadLocalAlarms()]);
  return created;
}

export async function apiUpdateAlarm(
  id: string,
  patch: Record<string, unknown>
): Promise<OddsAlarm> {
  const res = await safeBackendFetch<{ alarm: OddsAlarm }>(`/api/alarms/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (res.kind === 'ok') return res.data.alarm;
  if (res.kind === 'http_error') throw new Error(res.error);

  lastDetectedMode = 'standalone';
  const list = loadLocalAlarms();
  const idx = list.findIndex((a) => a.id === id);
  if (idx < 0) throw new Error('Alarm not found');
  const existing = { ...list[idx] };
  const now = Date.now();

  if (typeof patch.team === 'string' && patch.team.trim()) existing.team = patch.team.trim().slice(0, 80);
  if (typeof patch.matchLabel === 'string') existing.matchLabel = patch.matchLabel.trim().slice(0, 120) || undefined;
  if (patch.eventId !== undefined) {
    existing.eventId =
      typeof patch.eventId === 'string' && EVENT_ID_REGEX.test(patch.eventId.trim())
        ? patch.eventId.trim()
        : undefined;
  }
  if (patch.targetOdds !== undefined) existing.targetOdds = Number(clamp(patch.targetOdds, 1.01, 1000, existing.targetOdds).toFixed(2));
  if (patch.side === 'back' || patch.side === 'lay') existing.side = patch.side;
  if (patch.direction === 'auto' || patch.direction === 'down' || patch.direction === 'up') {
    existing.direction = patch.direction;
    existing.resolvedDirection = patch.direction === 'auto' ? undefined : patch.direction;
  }
  if (patch.sportKey !== undefined) {
    const sk = validateSportKey(patch.sportKey);
    existing.sportKey = sk;
    existing.resolvedSportKey = sk !== 'auto_cricket' ? sk : undefined;
  }
  if (patch.pollIntervalSec !== undefined) {
    existing.pollIntervalSec = Math.round(clamp(patch.pollIntervalSec, 1, 86400, existing.pollIntervalSec));
  }
  if (patch.scheduleStartAt !== undefined || patch.scheduleEndAt !== undefined) {
    const sStart = typeof patch.scheduleStartAt === 'number' ? Math.round(patch.scheduleStartAt) : null;
    const sEnd = typeof patch.scheduleEndAt === 'number' ? Math.round(patch.scheduleEndAt) : null;
    if (sStart !== null && sEnd !== null) {
      if (sEnd <= sStart) throw new Error('End time must be after start time.');
      if (sEnd <= now) throw new Error('Scheduled end time must be in the future.');
      existing.scheduleStartAt = sStart;
      existing.scheduleEndAt = sEnd;
      existing.expiresAt = sEnd;
      existing.watchDurationMin = Math.max(1, Math.round((sEnd - sStart) / 60_000));
      if (existing.status !== 'paused' && existing.status !== 'triggered') {
        existing.status = sStart > now ? 'scheduled' : 'watching';
        existing.nextCheckAt = sStart > now ? sStart : now + 1000;
      }
    } else {
      existing.scheduleStartAt = null;
      existing.scheduleEndAt = null;
      const dur =
        patch.watchDurationMin === null || patch.watchDurationMin === undefined
          ? null
          : Math.min(1440, Math.max(1, Math.round(Number(patch.watchDurationMin) || 0))) || null;
      existing.watchDurationMin = dur;
      existing.expiresAt = dur !== null ? now + dur * 60_000 : null;
      if (existing.status === 'scheduled' || existing.status === 'expired') {
        existing.status = 'watching';
        existing.nextCheckAt = now + 1000;
      }
    }
  } else if (patch.watchDurationMin !== undefined) {
    const dur =
      patch.watchDurationMin === null || patch.watchDurationMin === ''
        ? null
        : Math.min(1440, Math.max(1, Math.round(Number(patch.watchDurationMin) || 0))) || null;
    existing.watchDurationMin = dur;
    existing.expiresAt = dur !== null ? now + dur * 60_000 : null;
    if (existing.status === 'expired' && existing.expiresAt !== null) {
      existing.status = 'watching';
      existing.nextCheckAt = now + 1000;
    }
  }
  if (patch.stake !== undefined) existing.stake = Number(clamp(patch.stake, 0, 1_000_000, existing.stake).toFixed(2));
  if (patch.ntfyTopic !== undefined) existing.ntfyTopic = validateTopic(patch.ntfyTopic);
  if (patch.bookmakerUrl !== undefined) existing.bookmakerUrl = safeHttpsUrl(patch.bookmakerUrl);
  if (typeof patch.exchangeOnly === 'boolean') existing.exchangeOnly = patch.exchangeOnly;
  if (patch.repeatAlerts !== undefined) existing.repeatAlerts = Math.round(clamp(patch.repeatAlerts, 1, 3, existing.repeatAlerts));

  if (patch.status === 'paused' || patch.status === 'watching') {
    existing.lastError = null;
    if (patch.status === 'paused') {
      existing.status = 'paused';
      existing.nextCheckAt = null;
    } else {
      existing.triggeredAt = null;
      existing.triggeredPrice = null;
      if (existing.scheduleStartAt && existing.scheduleEndAt && existing.scheduleStartAt > now) {
        existing.status = 'scheduled';
        existing.expiresAt = existing.scheduleEndAt;
        existing.nextCheckAt = existing.scheduleStartAt;
      } else {
        existing.status = 'watching';
        existing.nextCheckAt = now + 1000;
      }
    }
  }

  list[idx] = existing;
  saveLocalAlarms(list);
  return existing;
}

export async function apiDeleteAlarm(id: string): Promise<void> {
  const res = await safeBackendFetch<{ deleted: boolean }>(`/api/alarms/${id}`, {
    method: 'DELETE',
  });
  if (res.kind === 'ok') return;
  if (res.kind === 'http_error') throw new Error(res.error);

  lastDetectedMode = 'standalone';
  saveLocalAlarms(loadLocalAlarms().filter((a) => a.id !== id));
}

export async function apiCheckAlarm(id: string): Promise<OddsAlarm> {
  const res = await safeBackendFetch<{ alarm: OddsAlarm }>(`/api/alarms/${id}/check`, {
    method: 'POST',
  });
  if (res.kind === 'ok') return res.data.alarm;
  if (res.kind === 'http_error') throw new Error(res.error);

  lastDetectedMode = 'standalone';
  const list = loadLocalAlarms();
  const alarm = list.find((a) => a.id === id);
  if (!alarm) throw new Error('Alarm not found');
  if (alarm.status === 'paused' || alarm.status === 'error') alarm.status = 'watching';
  await directEvaluateAlarm(alarm);
  saveLocalAlarms(list);
  return alarm;
}

export async function apiCheckAllAlarms(): Promise<{ checkedCount: number }> {
  const res = await safeBackendFetch<{ checkedCount: number }>('/api/alarms/check-all', {
    method: 'POST',
  });
  if (res.kind === 'ok') return { checkedCount: res.data.checkedCount ?? 0 };
  if (res.kind === 'http_error') throw new Error(res.error);

  lastDetectedMode = 'standalone';
  const list = loadLocalAlarms();
  const watching = list.filter((a) => a.status === 'watching' || a.status === 'error');
  for (const a of watching) {
    if (a.status === 'error') a.status = 'watching';
  }
  await Promise.allSettled(watching.map((a) => directEvaluateAlarm(a)));
  saveLocalAlarms(list);
  return { checkedCount: watching.length };
}

export async function apiBulkStatus(status: 'watching' | 'paused'): Promise<void> {
  const res = await safeBackendFetch('/api/alarms/bulk-status', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status }),
  });
  if (res.kind === 'ok') return;
  if (res.kind === 'http_error') throw new Error(res.error);

  lastDetectedMode = 'standalone';
  const now = Date.now();
  const list = loadLocalAlarms();
  for (const a of list) {
    if (a.status === 'triggered') continue;
    if (status === 'paused') {
      a.status = 'paused';
      a.nextCheckAt = null;
    } else if (a.scheduleStartAt && a.scheduleEndAt && a.scheduleStartAt > now) {
      a.status = 'scheduled';
      a.nextCheckAt = a.scheduleStartAt;
    } else {
      a.status = 'watching';
      a.nextCheckAt = now + 1000;
    }
  }
  saveLocalAlarms(list);
}

export async function apiAcknowledgeAlarm(id: string): Promise<void> {
  const localList = loadLocalAlarms();
  const localTarget = localList.find((a) => a.id === id);
  if (localTarget) {
    localTarget.status = 'paused';
    localTarget.nextCheckAt = null;
    localTarget.lastError = null;
    saveLocalAlarmsRaw(localList);
  }
  await stopNativeAlarmSound();
  await syncBackgroundAlarmService(localList);

  const res = await safeBackendFetch(`/api/alarms/${id}/acknowledge`, { method: 'POST' });
  if (res.kind === 'ok') return;
  if (res.kind === 'http_error') throw new Error(res.error);

  lastDetectedMode = 'standalone';
}

export async function apiResendNtfy(alarmId: string, ntfyTopic: string): Promise<void> {
  const res = await safeBackendFetch(`/api/alarms/${alarmId}/resend-ntfy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ntfyTopic }),
  });
  if (res.kind === 'ok') return;
  if (res.kind === 'http_error') throw new Error(res.error);

  lastDetectedMode = 'standalone';
  const alarm = loadLocalAlarms().find((a) => a.id === alarmId);
  if (!alarm) throw new Error('Alarm not found');
  const topic = validateTopic(ntfyTopic || alarm.ntfyTopic || standaloneNtfyTopic);
  if (!topic) throw new Error('Set a valid ntfy.sh topic first in Env & Secrets.');
  const price = alarm.triggeredPrice ?? alarm.currentPrice ?? alarm.targetOdds;
  const result = await directSendNtfy(
    topic,
    `${alarm.team} odds ${price.toFixed(2)}`,
    `Reminder: ${alarm.team} (${alarm.side.toUpperCase()}) hit ${price.toFixed(2)} (target ${alarm.targetOdds.toFixed(2)}).`,
    alarm.bookmakerUrl
  );
  if (!result.ok) throw new Error(result.error || 'Phone push failed');
}

export async function apiDrillHit(
  alarmId: string,
  payload: { price: number; sendPhonePush: boolean; ntfyTopic: string }
): Promise<void> {
  const res = await safeBackendFetch(`/api/alarms/${alarmId}/drill-hit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (res.kind === 'ok') return;
  if (res.kind === 'http_error') throw new Error(res.error);

  lastDetectedMode = 'standalone';
  const list = loadLocalAlarms();
  const alarm = list.find((a) => a.id === alarmId);
  if (!alarm) return;
  const now = Date.now();
  alarm.currentPrice = payload.price;
  alarm.triggeredPrice = payload.price;
  alarm.triggeredAt = now;
  alarm.status = 'triggered';
  alarm.nextCheckAt = null;
  alarm.priceHistory = [...alarm.priceHistory, { ts: now, price: payload.price, source: 'Alarm Drill' }].slice(-48);
  saveLocalAlarms(list);

  appendLocalHistory({
    alarmId: alarm.id,
    team: alarm.team,
    type: 'drill',
    message: `Alarm drill hit ${payload.price.toFixed(2)} (target ${alarm.targetOdds.toFixed(2)}).`,
    price: payload.price,
    targetOdds: alarm.targetOdds,
  });

  const topic = validateTopic(payload.ntfyTopic || alarm.ntfyTopic || standaloneNtfyTopic);
  if (payload.sendPhonePush && topic) {
    await directSendNtfy(
      topic,
      `[TEST] ${alarm.team} odds ${payload.price.toFixed(2)}`,
      `Alarm drill: ${alarm.team} reached ${payload.price.toFixed(2)} (target ${alarm.targetOdds.toFixed(2)}).`,
      alarm.bookmakerUrl
    );
  }
}

export async function apiTestNtfy(topic: string, bookmakerUrl: string): Promise<void> {
  const res = await safeBackendFetch('/api/ntfy/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ topic, bookmakerUrl }),
  });
  if (res.kind === 'ok') return;
  if (res.kind === 'http_error') throw new Error(res.error);

  lastDetectedMode = 'standalone';
  const result = await directSendNtfy(
    topic,
    'OddsBell Test Alert',
    'Your phone alarm is connected. You will receive priority alerts the second your team hits target odds.',
    bookmakerUrl
  );
  appendLocalHistory({
    alarmId: 'system',
    team: 'Phone Test',
    type: result.ok ? 'ntfy_sent' : 'ntfy_failed',
    message: result.ok ? `Test push delivered to ntfy.sh/${topic}` : `Test push failed: ${result.error}`,
  });
  if (!result.ok) throw new Error(result.error || 'Could not send test push');
}

export async function apiGetHistory(): Promise<AlertLogEntry[]> {
  const res = await safeBackendFetch<{ history: AlertLogEntry[] }>('/api/history');
  if (res.kind === 'ok') return res.data.history || [];
  if (res.kind === 'http_error') throw new Error(res.error);

  lastDetectedMode = 'standalone';
  return loadLocalHistory();
}

export async function apiClearHistory(): Promise<void> {
  const res = await safeBackendFetch('/api/history', { method: 'DELETE' });
  if (res.kind === 'ok') return;
  if (res.kind === 'http_error') throw new Error(res.error);

  lastDetectedMode = 'standalone';
  saveLocalHistory([]);
}
