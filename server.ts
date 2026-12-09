import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type {
  AlertLogEntry,
  LiveEventOutcome,
  LiveEventSummary,
  MarketSide,
  OddsAlarm,
  SportInfo,
  TriggerDirection,
} from './src/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ODDS_API_BASE = 'https://raspy-mud-6530.cineandseries360.workers.dev';
const CREX_EXCHANGE_BOOKMAKERS = 'betfair_ex_uk,betfair_ex_eu,betfair_ex_au';
const NTFY_BASE = 'https://ntfy.sh';

const SPORT_KEY_REGEX = /^[a-z0-9_]{2,64}$/;
const NTFY_TOPIC_REGEX = /^[A-Za-z0-9_-]{3,64}$/;
const EVENT_ID_REGEX = /^[A-Za-z0-9_-]{1,80}$/;

const ODDS_KEY_REGEX = /^[A-Za-z0-9_-]{8,128}$/;

function normalizeOddsApiKeyInput(raw: string): string {
  let cleaned = raw.trim();
  if (/^ODDS_API_KEY\s*=/i.test(cleaned)) {
    cleaned = cleaned.replace(/^ODDS_API_KEY\s*=/i, '').trim();
  }
  cleaned = cleaned.replace(/^['"`]+|['"`]+$/g, '').trim();
  return cleaned;
}

// Runtime manual overrides persisted locally until explicitly cleared by the user
const RUNTIME_CONFIG_PATH = path.resolve(__dirname, '.oddsbell-runtime.json');
let runtimeOddsApiKey: string | null = null;
let runtimeNtfyTopic: string | null = null;

function loadPersistedRuntimeConfig(): void {
  try {
    if (!fs.existsSync(RUNTIME_CONFIG_PATH)) return;
    const raw = fs.readFileSync(RUNTIME_CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(raw) as { oddsApiKey?: unknown; ntfyTopic?: unknown };
    if (typeof parsed.oddsApiKey === 'string') {
      const cleaned = normalizeOddsApiKeyInput(parsed.oddsApiKey);
      if (ODDS_KEY_REGEX.test(cleaned)) {
        runtimeOddsApiKey = cleaned;
      }
    }
    if (typeof parsed.ntfyTopic === 'string') {
      const cleanedTopic = parsed.ntfyTopic.trim();
      if (!cleanedTopic || NTFY_TOPIC_REGEX.test(cleanedTopic)) {
        runtimeNtfyTopic = cleanedTopic;
      }
    }
  } catch {
    // Ignore unreadable runtime config file
  }
}

function savePersistedRuntimeConfig(): void {
  try {
    if (runtimeOddsApiKey === null && runtimeNtfyTopic === null) {
      if (fs.existsSync(RUNTIME_CONFIG_PATH)) {
        fs.unlinkSync(RUNTIME_CONFIG_PATH);
      }
      return;
    }
    fs.writeFileSync(
      RUNTIME_CONFIG_PATH,
      JSON.stringify({ oddsApiKey: runtimeOddsApiKey, ntfyTopic: runtimeNtfyTopic }),
      { encoding: 'utf8', mode: 0o600 }
    );
  } catch {
    // Read-only filesystem fallback: stays active in server memory
  }
}

loadPersistedRuntimeConfig();

function getEnvOddsApiKey(): string | null {
  const raw = (process.env.ODDS_API_KEY || '').trim();
  if (!raw || raw === 'MY_ODDS_API_KEY') return null;
  return raw;
}

function getOddsApiKey(): string | null {
  if (runtimeOddsApiKey) return runtimeOddsApiKey;
  return getEnvOddsApiKey();
}

function getOddsApiKeySource(): 'manual' | 'env' | 'none' {
  if (runtimeOddsApiKey) return 'manual';
  if (getEnvOddsApiKey()) return 'env';
  return 'none';
}

function getOddsApiKeyHint(): string | null {
  const key = getOddsApiKey();
  if (!key) return null;
  return key.length >= 8 ? `••••${key.slice(-4)}` : '••••';
}

function getEnvNtfyTopic(): string {
  const raw = (process.env.NTFY_TOPIC || '').trim();
  return NTFY_TOPIC_REGEX.test(raw) ? raw : '';
}

function getDefaultNtfyTopic(): string {
  if (runtimeNtfyTopic !== null) return runtimeNtfyTopic;
  return getEnvNtfyTopic();
}

function getNtfyTopicSource(): 'manual' | 'env' | 'none' {
  if (runtimeNtfyTopic !== null) {
    return runtimeNtfyTopic ? 'manual' : 'none';
  }
  return getEnvNtfyTopic() ? 'env' : 'none';
}

function validateSafeHttpsUrl(input: unknown): string {
  if (typeof input !== 'string') return '';
  const trimmed = input.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

function validateTopic(input: unknown): string {
  if (typeof input !== 'string') return '';
  const trimmed = input.trim();
  if (!trimmed) return '';
  if (!NTFY_TOPIC_REGEX.test(trimmed)) return '';
  return trimmed;
}

function validateSportKey(input: unknown): string {
  if (typeof input !== 'string') return 'auto_cricket';
  const trimmed = input.trim().toLowerCase();
  if (trimmed === 'auto_cricket' || trimmed === '') return 'auto_cricket';
  if (!SPORT_KEY_REGEX.test(trimmed)) return 'auto_cricket';
  return trimmed;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function sanitizeTeamName(input: unknown): string {
  if (typeof input !== 'string') return '';
  return input.trim().slice(0, 80);
}

function validateEventId(input: unknown): string | undefined {
  if (typeof input !== 'string') return undefined;
  const trimmed = input.trim();
  if (!trimmed || !EVENT_ID_REGEX.test(trimmed)) return undefined;
  return trimmed;
}

function parseWatchDurationMin(input: unknown): number | null {
  if (input === null || input === undefined || input === '' || input === 0 || input === '0') {
    return null;
  }
  const num = Number(input);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.min(1440, Math.max(1, Math.round(num)));
}

const MIN_VALID_EPOCH_MS = Date.UTC(2020, 0, 1);
const MAX_VALID_EPOCH_MS = Date.UTC(2100, 0, 1);

function parseTimestampMs(input: unknown): number | null {
  if (input === null || input === undefined || input === '') return null;
  const num = typeof input === 'number' ? input : Number(input);
  if (!Number.isFinite(num) || num < MIN_VALID_EPOCH_MS || num > MAX_VALID_EPOCH_MS) {
    return null;
  }
  return Math.round(num);
}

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

// Server store persisted locally so background polling continues across browser closes & server restarts
const STATE_FILE_PATH = path.resolve(__dirname, '.oddsbell-state.json');
const alarms = new Map<string, OddsAlarm>();
const history: AlertLogEntry[] = [];
const activeRepeatTimers = new Map<string, NodeJS.Timeout[]>();

let stateSaveTimer: NodeJS.Timeout | null = null;
function schedulePersistServerState(): void {
  if (stateSaveTimer) return;
  stateSaveTimer = setTimeout(() => {
    stateSaveTimer = null;
    try {
      const payload = {
        alarms: Array.from(alarms.values()),
        history: history.slice(0, 200),
      };
      fs.writeFileSync(STATE_FILE_PATH, JSON.stringify(payload), {
        encoding: 'utf8',
        mode: 0o600,
      });
    } catch {
      // Read-only filesystem fallback
    }
  }, 300);
}

function loadPersistedServerState(): void {
  try {
    if (!fs.existsSync(STATE_FILE_PATH)) return;
    const raw = fs.readFileSync(STATE_FILE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as { alarms?: unknown; history?: unknown };
    if (Array.isArray(parsed.alarms)) {
      for (const item of parsed.alarms.slice(0, 50)) {
        if (item && typeof item === 'object' && typeof (item as OddsAlarm).id === 'string') {
          const alarm = item as OddsAlarm;
          alarms.set(alarm.id, alarm);
        }
      }
    }
    if (Array.isArray(parsed.history)) {
      for (const entry of parsed.history.slice(0, 200)) {
        if (entry && typeof entry === 'object' && typeof (entry as AlertLogEntry).id === 'string') {
          history.push(entry as AlertLogEntry);
        }
      }
    }
  } catch {
    // Ignore unreadable state file
  }
}

loadPersistedServerState();

// Short-lived cache so multiple alarms in the same sport/league share a single API credit per poll cycle
const ODDS_CACHE_TTL_MS = 800;
const oddsFetchCache = new Map<string, { ts: number; events: OddsApiEvent[] }>();
const inflightOddsFetches = new Map<string, Promise<OddsApiEvent[]>>();

let lastCreditsRemaining: number | null = null;
let lastCreditsUsed: number | null = null;

function appendHistory(entry: Omit<AlertLogEntry, 'id' | 'ts'>): AlertLogEntry {
  const full: AlertLogEntry = {
    ...entry,
    id: crypto.randomUUID(),
    ts: Date.now(),
  };
  history.unshift(full);
  if (history.length > 200) {
    history.length = 200;
  }
  schedulePersistServerState();
  return full;
}

function clearRepeatTimers(alarmId: string): void {
  const timers = activeRepeatTimers.get(alarmId);
  if (timers) {
    for (const timer of timers) {
      clearTimeout(timer);
    }
    activeRepeatTimers.delete(alarmId);
  }
}

async function fetchOddsApiJson<T>(endpointPath: string, queryParams: Record<string, string> = {}): Promise<T> {
  const apiKey = getOddsApiKey();
  if (!apiKey) {
    throw new Error('ODDS_API_KEY_NOT_CONFIGURED');
  }

  const url = new URL(`${ODDS_API_BASE}${endpointPath}`);
  url.searchParams.set('apiKey', apiKey);
  for (const [k, v] of Object.entries(queryParams)) {
    url.searchParams.set(k, v);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 18000);
  try {
    const res = await fetch(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });

    const remHeader = res.headers.get('x-requests-remaining');
    const usedHeader = res.headers.get('x-requests-used');
    if (remHeader !== null && !Number.isNaN(Number(remHeader))) {
      lastCreditsRemaining = Number(remHeader);
    }
    if (usedHeader !== null && !Number.isNaN(Number(usedHeader))) {
      lastCreditsUsed = Number(usedHeader);
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const statusMsg =
        res.status === 401
          ? 'Invalid ODDS_API_KEY (401 Unauthorized).'
          : res.status === 429
            ? 'The Odds API rate limit or monthly quota reached (429).'
            : `The Odds API error (${res.status}): ${errText.slice(0, 120)}`;
      throw new Error(statusMsg);
    }

    const rawText = await res.text();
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
    clearTimeout(timeout);
  }
}

async function fetchOddsForSport(
  sportKey: string,
  exchangeOnly: boolean,
  includeLay: boolean,
  bypassCache = false
): Promise<OddsApiEvent[]> {
  if (!SPORT_KEY_REGEX.test(sportKey)) {
    throw new Error('Invalid sport key');
  }

  const cacheKey = `${sportKey}:${exchangeOnly ? 'ex' : 'all'}:${includeLay && exchangeOnly ? 'lay' : 'h2h'}`;
  const now = Date.now();
  if (!bypassCache) {
    const cached = oddsFetchCache.get(cacheKey);
    if (cached && now - cached.ts < ODDS_CACHE_TTL_MS) {
      return cached.events;
    }
    const pending = inflightOddsFetches.get(cacheKey);
    if (pending) {
      return pending;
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

  const promise = fetchOddsApiJson<OddsApiEvent[]>(`/sports/${sportKey}/odds`, params)
    .then((events) => {
      oddsFetchCache.set(cacheKey, { ts: Date.now(), events });
      return events;
    })
    .finally(() => {
      inflightOddsFetches.delete(cacheKey);
    });

  inflightOddsFetches.set(cacheKey, promise);
  return promise;
}

function matchEventsByTeam(events: OddsApiEvent[], team: string): OddsApiEvent[] {
  const needle = team.toLowerCase();
  return events
    .filter((e) => e.home_team.toLowerCase().includes(needle) || e.away_team.toLowerCase().includes(needle))
    .sort((a, b) => new Date(a.commence_time).getTime() - new Date(b.commence_time).getTime());
}

function extractBestPrice(
  event: OddsApiEvent,
  team: string,
  side: MarketSide
): { price: number | null; bookmaker?: string } {
  const targetMarket = side === 'lay' ? 'h2h_lay' : 'h2h';
  const needle = team.toLowerCase();
  const candidates: Array<{ price: number; bookmaker: string }> = [];

  for (const b of event.bookmakers || []) {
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
    return { price: null };
  }

  candidates.sort((a, b) => (side === 'lay' ? a.price - b.price : b.price - a.price));
  return candidates[0];
}

function summarizeLiveEvents(events: OddsApiEvent[]): LiveEventSummary[] {
  return events
    .slice()
    .sort((a, b) => new Date(a.commence_time).getTime() - new Date(b.commence_time).getTime())
    .map((ev) => {
      const teamMap = new Map<string, LiveEventOutcome>();
      const ensureTeam = (name: string): LiveEventOutcome => {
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

      ensureTeam(ev.home_team);
      ensureTeam(ev.away_team);

      for (const b of ev.bookmakers || []) {
        for (const m of b.markets || []) {
          if (m.key !== 'h2h' && m.key !== 'h2h_lay') continue;
          for (const o of m.outcomes || []) {
            const entry = ensureTeam(o.name);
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

async function discoverSportForTeam(
  team: string,
  exchangeOnly: boolean,
  prefix = 'cricket'
): Promise<{ sportKey: string; sportTitle: string; events: OddsApiEvent[] } | null> {
  const sports = await fetchOddsApiJson<SportInfo[]>('/sports');
  const activeSports = sports.filter(
    (s) => s.active && (!prefix || s.key.startsWith(prefix)) && SPORT_KEY_REGEX.test(s.key)
  );

  for (const sport of activeSports) {
    try {
      const events = await fetchOddsForSport(sport.key, exchangeOnly, true);
      const matched = matchEventsByTeam(events, team);
      if (matched.length > 0) {
        return { sportKey: sport.key, sportTitle: sport.title, events };
      }
    } catch {
      // Continue scanning other active competitions
    }
  }
  return null;
}

async function sendNtfyNotification(
  topic: string,
  title: string,
  message: string,
  clickUrl?: string
): Promise<{ ok: boolean; error?: string }> {
  const safeTopic = validateTopic(topic);
  if (!safeTopic) {
    return { ok: false, error: 'Invalid ntfy topic. Use 3-64 letters, numbers, dashes, or underscores.' };
  }

  const headers: Record<string, string> = {
    Title: title.slice(0, 120),
    Priority: '5',
    Tags: 'rotating_light',
    'Content-Type': 'text/plain; charset=utf-8',
  };

  const safeClick = validateSafeHttpsUrl(clickUrl);
  if (safeClick) {
    headers.Click = safeClick;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch(`${NTFY_BASE}/${safeTopic}`, {
      method: 'POST',
      headers,
      body: message.slice(0, 500),
      signal: controller.signal,
    });
    if (!response.ok) {
      return { ok: false, error: `ntfy.sh returned HTTP ${response.status}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Network error sending ntfy alert' };
  } finally {
    clearTimeout(timeout);
  }
}

function scheduleNtfyRepeat(alarm: OddsAlarm, title: string, message: string): void {
  clearRepeatTimers(alarm.id);
  const safeTopic = validateTopic(alarm.ntfyTopic || getDefaultNtfyTopic());
  if (!safeTopic) return;

  const fireOnce = async (attempt: number) => {
    const result = await sendNtfyNotification(safeTopic, title, message, alarm.bookmakerUrl);
    appendHistory({
      alarmId: alarm.id,
      team: alarm.team,
      type: result.ok ? 'ntfy_sent' : 'ntfy_failed',
      message: result.ok
        ? `Phone push sent to ntfy.sh/${safeTopic} (${attempt}/${alarm.repeatAlerts})`
        : `Phone push failed: ${result.error}`,
      price: alarm.triggeredPrice ?? alarm.currentPrice,
      targetOdds: alarm.targetOdds,
    });
  };

  void fireOnce(1);

  const timers: NodeJS.Timeout[] = [];
  const totalRepeats = Math.min(3, Math.max(1, alarm.repeatAlerts));
  for (let i = 2; i <= totalRepeats; i++) {
    const timer = setTimeout(() => {
      const current = alarms.get(alarm.id);
      if (!current || current.status !== 'triggered') return;
      void fireOnce(i);
    }, (i - 1) * 18000);
    timers.push(timer);
  }
  if (timers.length > 0) {
    activeRepeatTimers.set(alarm.id, timers);
  }
}

async function evaluateAlarmLive(alarm: OddsAlarm): Promise<OddsAlarm> {
  const now = Date.now();
  alarm.lastCheckedAt = now;
  alarm.nextCheckAt = now + alarm.pollIntervalSec * 1000;

  if (!getOddsApiKey()) {
    alarm.lastError = 'Enter ODDS_API_KEY in the Env & Secrets menu to enable live odds polling.';
    return alarm;
  }

  try {
    let sportKey = alarm.resolvedSportKey || (alarm.sportKey !== 'auto_cricket' ? alarm.sportKey : '');
    let events: OddsApiEvent[] | null = null;

    if (!sportKey) {
      const discovered = await discoverSportForTeam(alarm.team, alarm.exchangeOnly, 'cricket');
      if (!discovered) {
        alarm.lastError = `No active cricket match found for "${alarm.team}" right now.`;
        return alarm;
      }
      sportKey = discovered.sportKey;
      alarm.resolvedSportKey = discovered.sportKey;
      alarm.resolvedSportTitle = discovered.sportTitle;
      events = discovered.events;
    }

    if (!events) {
      events = await fetchOddsForSport(sportKey, alarm.exchangeOnly, alarm.side === 'lay');
    }

    let liveEvent: OddsApiEvent | undefined;
    if (alarm.eventId) {
      liveEvent = events.find((e) => e.id === alarm.eventId);
    }
    if (!liveEvent && alarm.matchLabel) {
      const labelLower = alarm.matchLabel.toLowerCase();
      liveEvent = events.find(
        (e) =>
          `${e.home_team} vs ${e.away_team}`.toLowerCase() === labelLower ||
          `${e.away_team} vs ${e.home_team}`.toLowerCase() === labelLower
      );
    }
    if (!liveEvent) {
      const matched = matchEventsByTeam(events, alarm.team);
      liveEvent = matched[0];
    }

    if (!liveEvent) {
      alarm.lastError = alarm.matchLabel
        ? `Match "${alarm.matchLabel}" not active in ${alarm.resolvedSportTitle || sportKey} right now.`
        : `No active match listed for "${alarm.team}" in ${alarm.resolvedSportTitle || sportKey}.`;
      return alarm;
    }

    alarm.eventId = liveEvent.id;
    alarm.matchLabel = `${liveEvent.home_team} vs ${liveEvent.away_team}`;
    alarm.commenceTime = liveEvent.commence_time;
    alarm.resolvedSportTitle = liveEvent.sport_title || alarm.resolvedSportTitle;

    const { price, bookmaker } = extractBestPrice(liveEvent, alarm.team, alarm.side);
    if (price === null) {
      alarm.lastError = `No ${alarm.side} price available right now (market suspended or unlisted).`;
      return alarm;
    }

    alarm.lastError = null;
    alarm.currentPrice = price;
    alarm.bestBookmaker = bookmaker;
    alarm.priceHistory = [...alarm.priceHistory, { ts: now, price, source: bookmaker }].slice(-48);

    // Determine direction matching odds_alarm.py behavior
    if (alarm.direction === 'down' || alarm.direction === 'up') {
      alarm.resolvedDirection = alarm.direction;
    } else if (!alarm.resolvedDirection) {
      alarm.resolvedDirection = price > alarm.targetOdds ? 'down' : 'up';
    }

    const isHit =
      alarm.resolvedDirection === 'down' ? price <= alarm.targetOdds : price >= alarm.targetOdds;

    if (isHit && alarm.status === 'watching') {
      alarm.status = 'triggered';
      alarm.triggeredAt = now;
      alarm.triggeredPrice = price;
      alarm.nextCheckAt = null;

      const title = `${alarm.team} odds ${price.toFixed(2)}`;
      const msg = `${alarm.team} (${alarm.side.toUpperCase()}) reached ${price.toFixed(2)} — target ${alarm.targetOdds.toFixed(2)} hit on ${bookmaker || 'Exchange'}.`;

      appendHistory({
        alarmId: alarm.id,
        team: alarm.team,
        type: 'triggered',
        message: msg,
        price,
        targetOdds: alarm.targetOdds,
      });

      scheduleNtfyRepeat(alarm, title, msg);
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
    appendHistory({
      alarmId: alarm.id,
      team: alarm.team,
      type: 'api_error',
      message,
      targetOdds: alarm.targetOdds,
    });
    return alarm;
  }
}

// Background scheduler activates timed alarms at start time, expires them at end time, and checks due alarms every 500ms (supporting 1s intervals)
let isPollingTick = false;
setInterval(async () => {
  const now = Date.now();
  for (const alarm of alarms.values()) {
    // 1. Activate scheduled alarms once their timed start window arrives
    if (alarm.status === 'scheduled' && alarm.scheduleStartAt !== null && alarm.scheduleStartAt <= now) {
      if (alarm.expiresAt !== null && alarm.expiresAt <= now) {
        alarm.status = 'expired';
        alarm.nextCheckAt = null;
      } else {
        alarm.status = 'watching';
        alarm.nextCheckAt = now;
        appendHistory({
          alarmId: alarm.id,
          team: alarm.team,
          type: 'started',
          message: 'Scheduled checking window started — watching live odds now.',
          price: alarm.currentPrice,
          targetOdds: alarm.targetOdds,
        });
      }
    }

    // 2. Expire watching alarms once their end timestamp is reached
    if (alarm.status === 'watching' && alarm.expiresAt !== null && alarm.expiresAt <= now) {
      clearRepeatTimers(alarm.id);
      alarm.status = 'expired';
      alarm.nextCheckAt = null;
      const durLabel = alarm.watchDurationMin ? `${alarm.watchDurationMin}m` : 'scheduled';
      appendHistory({
        alarmId: alarm.id,
        team: alarm.team,
        type: 'expired',
        message: `Checking window ended (${durLabel}) — polling stopped automatically.`,
        price: alarm.currentPrice,
        targetOdds: alarm.targetOdds,
      });
    }
  }

  if (isPollingTick || !getOddsApiKey()) return;
  isPollingTick = true;
  try {
    const dueAlarms = Array.from(alarms.values()).filter(
      (alarm) => alarm.status === 'watching' && alarm.nextCheckAt !== null && alarm.nextCheckAt <= now
    );
    if (dueAlarms.length > 0) {
      await Promise.allSettled(dueAlarms.map((alarm) => evaluateAlarmLive(alarm)));
      schedulePersistServerState();
    }
  } finally {
    isPollingTick = false;
  }
}, 500);

function buildAlarmFromPayload(
  body: Record<string, unknown>,
  existingId?: string,
  allowPastSchedule = false
): OddsAlarm {
  const team = sanitizeTeamName(body.team);
  if (!team) {
    throw new Error('Team name is required.');
  }

  const side: MarketSide = body.side === 'lay' ? 'lay' : 'back';
  const direction: TriggerDirection =
    body.direction === 'down' || body.direction === 'up' ? body.direction : 'auto';
  const targetOdds = Number(clampNumber(body.targetOdds, 1.01, 1000, 1.3).toFixed(2));
  const pollIntervalSec = Math.round(clampNumber(body.pollIntervalSec, 1, 86400, 5));
  const stake = Number(clampNumber(body.stake, 0, 1000000, 1000).toFixed(2));
  const repeatAlerts = Math.round(clampNumber(body.repeatAlerts, 1, 3, 3));
  const sportKey = validateSportKey(body.sportKey);
  const ntfyTopic = validateTopic(body.ntfyTopic);
  const bookmakerUrl = validateSafeHttpsUrl(body.bookmakerUrl);
  const exchangeOnly = body.exchangeOnly !== false;
  const now = Date.now();

  const eventId = validateEventId(body.eventId);

  const scheduleStartAt = parseTimestampMs(body.scheduleStartAt);
  const scheduleEndAt = parseTimestampMs(body.scheduleEndAt);
  let watchDurationMin = parseWatchDurationMin(body.watchDurationMin);

  if (scheduleStartAt !== null && scheduleEndAt !== null) {
    if (scheduleEndAt <= scheduleStartAt) {
      throw new Error('End time must be after start time.');
    }
    if (!allowPastSchedule && scheduleEndAt <= now) {
      throw new Error('Scheduled end time must be in the future.');
    }
    watchDurationMin = Math.max(1, Math.round((scheduleEndAt - scheduleStartAt) / 60_000));
  }

  let initialStatus: OddsAlarm['status'] =
    body.status === 'paused' ? 'paused' : body.status === 'expired' ? 'expired' : 'watching';

  let expiresAt: number | null = null;
  let nextCheckAt: number | null = null;

  if (scheduleStartAt !== null && scheduleEndAt !== null) {
    expiresAt = scheduleEndAt;
    if (initialStatus !== 'paused') {
      if (scheduleEndAt <= now) {
        initialStatus = 'expired';
      } else if (scheduleStartAt > now) {
        initialStatus = 'scheduled';
        nextCheckAt = scheduleStartAt;
      } else {
        initialStatus = 'watching';
        nextCheckAt = now + 1500;
      }
    }
  } else {
    const providedExpiresAt = parseTimestampMs(body.expiresAt);
    expiresAt =
      initialStatus === 'watching'
        ? providedExpiresAt && providedExpiresAt > now
          ? providedExpiresAt
          : watchDurationMin !== null
            ? now + watchDurationMin * 60_000
            : null
        : providedExpiresAt;
    nextCheckAt = initialStatus === 'watching' ? now + 1500 : null;
  }

  return {
    id: existingId || crypto.randomUUID(),
    team,
    sportKey,
    eventId,
    resolvedSportKey: sportKey !== 'auto_cricket' ? sportKey : undefined,
    resolvedSportTitle: typeof body.resolvedSportTitle === 'string' ? body.resolvedSportTitle.slice(0, 80) : undefined,
    matchLabel: typeof body.matchLabel === 'string' ? body.matchLabel.trim().slice(0, 120) || undefined : undefined,
    commenceTime: typeof body.commenceTime === 'string' ? body.commenceTime.slice(0, 40) : undefined,
    targetOdds,
    side,
    direction,
    resolvedDirection: direction === 'auto' ? undefined : direction,
    pollIntervalSec,
    watchDurationMin,
    scheduleStartAt: scheduleStartAt !== null && scheduleEndAt !== null ? scheduleStartAt : null,
    scheduleEndAt: scheduleStartAt !== null && scheduleEndAt !== null ? scheduleEndAt : null,
    expiresAt,
    stake,
    ntfyTopic,
    bookmakerUrl,
    exchangeOnly,
    repeatAlerts,
    status: initialStatus,
    currentPrice: typeof body.currentPrice === 'number' && Number.isFinite(body.currentPrice) ? body.currentPrice : null,
    bestBookmaker: typeof body.bestBookmaker === 'string' ? body.bestBookmaker.slice(0, 60) : undefined,
    lastCheckedAt: null,
    nextCheckAt,
    triggeredAt: null,
    triggeredPrice: null,
    lastError: null,
    priceHistory: Array.isArray(body.priceHistory)
      ? body.priceHistory
          .filter((p): p is { ts: number; price: number } => Boolean(p && typeof p.ts === 'number' && typeof p.price === 'number'))
          .slice(-48)
      : [],
    createdAt: typeof body.createdAt === 'number' ? body.createdAt : now,
  };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '64kb' }));

  // Allow Capacitor Android WebView origins when APK talks to hosted backend
  const ALLOWED_NATIVE_ORIGINS = new Set([
    'https://localhost',
    'http://localhost',
    'capacitor://localhost',
  ]);
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && ALLOWED_NATIVE_ORIGINS.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  // --- API ROUTES ---

  app.get('/api/status', (_req, res) => {
    const activeCount = Array.from(alarms.values()).filter((a) => a.status === 'watching').length;
    res.json({
      oddsApiConfigured: Boolean(getOddsApiKey()),
      oddsApiKeySource: getOddsApiKeySource(),
      oddsApiKeyHint: getOddsApiKeyHint(),
      defaultNtfyTopic: getDefaultNtfyTopic(),
      ntfyTopicSource: getNtfyTopicSource(),
      creditsRemaining: lastCreditsRemaining,
      creditsUsed: lastCreditsUsed,
      activeAlarms: activeCount,
      serverTime: Date.now(),
    });
  });

  app.post('/api/config', (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;

    if (body.clearOddsApiKey === true) {
      runtimeOddsApiKey = null;
      oddsFetchCache.clear();
      lastCreditsRemaining = null;
      lastCreditsUsed = null;
    } else if (typeof body.oddsApiKey === 'string') {
      const trimmedKey = normalizeOddsApiKeyInput(body.oddsApiKey);
      if (!trimmedKey) {
        res.status(400).json({ error: 'Enter a valid Odds API key.' });
        return;
      }
      if (!ODDS_KEY_REGEX.test(trimmedKey)) {
        res.status(400).json({
          error: 'API key format looks invalid. Use 8–128 letters, numbers, dashes, or underscores.',
        });
        return;
      }
      runtimeOddsApiKey = trimmedKey;
      oddsFetchCache.clear();
      lastCreditsRemaining = null;
      lastCreditsUsed = null;
    }

    if (body.clearNtfyTopic === true) {
      runtimeNtfyTopic = null;
    } else if (typeof body.ntfyTopic === 'string') {
      const trimmedTopic = body.ntfyTopic.trim();
      if (!trimmedTopic) {
        runtimeNtfyTopic = '';
      } else if (!NTFY_TOPIC_REGEX.test(trimmedTopic)) {
        res.status(400).json({
          error: 'Invalid ntfy topic. Use 3–64 letters, numbers, dashes, or underscores.',
        });
        return;
      } else {
        runtimeNtfyTopic = trimmedTopic;
      }
    }

    savePersistedRuntimeConfig();

    res.json({
      ok: true,
      oddsApiConfigured: Boolean(getOddsApiKey()),
      oddsApiKeySource: getOddsApiKeySource(),
      oddsApiKeyHint: getOddsApiKeyHint(),
      defaultNtfyTopic: getDefaultNtfyTopic(),
      ntfyTopicSource: getNtfyTopicSource(),
      creditsRemaining: lastCreditsRemaining,
      creditsUsed: lastCreditsUsed,
    });
  });

  app.get('/api/sports', async (_req, res) => {
    if (!getOddsApiKey()) {
      res.status(503).json({
        error: 'ODDS_API_KEY is not configured yet. Enter it in the Env & Secrets menu.',
        code: 'ODDS_API_KEY_NOT_CONFIGURED',
      });
      return;
    }

    try {
      const sports = await fetchOddsApiJson<SportInfo[]>('/sports');
      const active = sports.filter((s) => s.active);
      res.json({ sports: active, creditsRemaining: lastCreditsRemaining });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to fetch sports' });
    }
  });

  app.get('/api/events', async (req, res) => {
    if (!getOddsApiKey()) {
      res.status(503).json({
        error: 'ODDS_API_KEY is not configured yet. Enter it in the Env & Secrets menu.',
        code: 'ODDS_API_KEY_NOT_CONFIGURED',
      });
      return;
    }

    const sportKey = typeof req.query.sport === 'string' ? req.query.sport.trim().toLowerCase() : '';
    const exchangeOnly = req.query.exchangeOnly !== 'false';
    const teamFilter = typeof req.query.team === 'string' ? req.query.team.trim() : '';
    const fresh = req.query.fresh === '1' || req.query.fresh === 'true';

    if (!SPORT_KEY_REGEX.test(sportKey)) {
      res.status(400).json({ error: 'Invalid sport key parameter.' });
      return;
    }

    try {
      const rawEvents = await fetchOddsForSport(sportKey, exchangeOnly, true, fresh);
      const filtered = teamFilter ? matchEventsByTeam(rawEvents, teamFilter) : rawEvents;
      res.json({
        events: summarizeLiveEvents(filtered),
        creditsRemaining: lastCreditsRemaining,
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Unable to fetch live odds' });
    }
  });

  app.get('/api/alarms', (_req, res) => {
    const list = Array.from(alarms.values()).sort((a, b) => b.createdAt - a.createdAt);
    res.json({
      alarms: list,
      creditsRemaining: lastCreditsRemaining,
      oddsApiConfigured: Boolean(getOddsApiKey()),
    });
  });

  app.post('/api/alarms/sync', (req, res) => {
    const incoming = Array.isArray(req.body?.alarms) ? req.body.alarms : [];
    if (alarms.size === 0 && incoming.length > 0) {
      for (const raw of incoming.slice(0, 25)) {
        try {
          if (raw && typeof raw === 'object') {
            const obj = raw as Record<string, unknown>;
            const id = typeof obj.id === 'string' && obj.id.length <= 64 ? obj.id : undefined;
            const built = buildAlarmFromPayload(obj, id, true);
            alarms.set(built.id, built);
          }
        } catch {
          // Ignore malformed persisted entry
        }
      }
      schedulePersistServerState();
    }
    const list = Array.from(alarms.values()).sort((a, b) => b.createdAt - a.createdAt);
    res.json({ alarms: list });
  });

  app.post('/api/alarms', async (req, res) => {
    try {
      const alarm = buildAlarmFromPayload(req.body || {});
      alarms.set(alarm.id, alarm);

      if (getOddsApiKey() && alarm.status === 'watching') {
        await evaluateAlarmLive(alarm);
      }

      schedulePersistServerState();
      res.status(201).json({ alarm, creditsRemaining: lastCreditsRemaining });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid alarm data' });
    }
  });

  app.post('/api/alarms/batch', async (req, res) => {
    const items = Array.isArray(req.body?.alarms) ? req.body.alarms : [];
    if (items.length === 0) {
      res.status(400).json({ error: 'Select at least one match and favorite team.' });
      return;
    }

    const created: OddsAlarm[] = [];
    for (const raw of items.slice(0, 20)) {
      if (!raw || typeof raw !== 'object') continue;
      try {
        const alarm = buildAlarmFromPayload(raw as Record<string, unknown>);
        alarms.set(alarm.id, alarm);
        created.push(alarm);
      } catch {
        // Skip invalid entry
      }
    }

    if (created.length === 0) {
      res.status(400).json({ error: 'No valid team alarms were provided.' });
      return;
    }

    if (getOddsApiKey()) {
      await Promise.allSettled(
        created.filter((a) => a.status === 'watching').map((a) => evaluateAlarmLive(a))
      );
    }

    schedulePersistServerState();
    res.status(201).json({ alarms: created, creditsRemaining: lastCreditsRemaining });
  });

  app.post('/api/alarms/check-all', async (_req, res) => {
    const watching = Array.from(alarms.values()).filter(
      (a) => a.status === 'watching' || a.status === 'error'
    );
    for (const a of watching) {
      if (a.status === 'error') a.status = 'watching';
    }
    if (watching.length > 0) {
      await Promise.allSettled(watching.map((a) => evaluateAlarmLive(a)));
      schedulePersistServerState();
    }
    const list = Array.from(alarms.values()).sort((a, b) => b.createdAt - a.createdAt);
    res.json({ alarms: list, checkedCount: watching.length, creditsRemaining: lastCreditsRemaining });
  });

  app.post('/api/alarms/bulk-status', (req, res) => {
    const targetStatus = req.body?.status === 'paused' ? 'paused' : 'watching';
    const now = Date.now();
    for (const alarm of alarms.values()) {
      if (alarm.status === 'triggered') continue;
      clearRepeatTimers(alarm.id);
      alarm.lastError = null;
      if (targetStatus === 'paused') {
        alarm.status = 'paused';
        alarm.nextCheckAt = null;
      } else if (alarm.scheduleStartAt && alarm.scheduleEndAt && alarm.scheduleStartAt > now) {
        alarm.status = 'scheduled';
        alarm.expiresAt = alarm.scheduleEndAt;
        alarm.nextCheckAt = alarm.scheduleStartAt;
      } else {
        alarm.status = 'watching';
        alarm.nextCheckAt = now + 1000;
        if (alarm.scheduleEndAt && alarm.scheduleEndAt > now) {
          alarm.expiresAt = alarm.scheduleEndAt;
        } else {
          alarm.expiresAt = alarm.watchDurationMin ? now + alarm.watchDurationMin * 60_000 : null;
        }
      }
    }
    schedulePersistServerState();
    const list = Array.from(alarms.values()).sort((a, b) => b.createdAt - a.createdAt);
    res.json({ alarms: list });
  });

  app.patch('/api/alarms/:id', (req, res) => {
    const existing = alarms.get(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'Alarm not found' });
      return;
    }

    const body = (req.body || {}) as Record<string, unknown>;

    if (typeof body.team === 'string') {
      const team = sanitizeTeamName(body.team);
      if (team) existing.team = team;
    }
    if (typeof body.matchLabel === 'string') {
      existing.matchLabel = body.matchLabel.trim().slice(0, 120) || undefined;
    }
    if (body.eventId !== undefined) {
      existing.eventId = validateEventId(body.eventId);
    }
    if (body.targetOdds !== undefined) {
      existing.targetOdds = Number(clampNumber(body.targetOdds, 1.01, 1000, existing.targetOdds).toFixed(2));
    }
    if (body.side === 'back' || body.side === 'lay') {
      existing.side = body.side;
    }
    if (body.direction === 'auto' || body.direction === 'down' || body.direction === 'up') {
      existing.direction = body.direction;
      existing.resolvedDirection = body.direction === 'auto' ? undefined : body.direction;
    }
    if (body.sportKey !== undefined) {
      const sk = validateSportKey(body.sportKey);
      existing.sportKey = sk;
      existing.resolvedSportKey = sk !== 'auto_cricket' ? sk : undefined;
    }
    if (body.pollIntervalSec !== undefined) {
      existing.pollIntervalSec = Math.round(clampNumber(body.pollIntervalSec, 1, 86400, existing.pollIntervalSec));
      if (existing.status === 'watching') {
        existing.nextCheckAt = Date.now() + existing.pollIntervalSec * 1000;
      }
    }
    if (body.scheduleStartAt !== undefined || body.scheduleEndAt !== undefined) {
      const sStart = parseTimestampMs(body.scheduleStartAt);
      const sEnd = parseTimestampMs(body.scheduleEndAt);
      const now = Date.now();
      if (sStart !== null && sEnd !== null) {
        if (sEnd <= sStart) {
          res.status(400).json({ error: 'End time must be after start time.' });
          return;
        }
        if (sEnd <= now) {
          res.status(400).json({ error: 'Scheduled end time must be in the future.' });
          return;
        }
        existing.scheduleStartAt = sStart;
        existing.scheduleEndAt = sEnd;
        existing.expiresAt = sEnd;
        existing.watchDurationMin = Math.max(1, Math.round((sEnd - sStart) / 60_000));
        if (existing.status !== 'paused' && existing.status !== 'triggered') {
          if (sStart > now) {
            existing.status = 'scheduled';
            existing.nextCheckAt = sStart;
          } else {
            existing.status = 'watching';
            existing.nextCheckAt = now + 1000;
          }
        }
      } else {
        existing.scheduleStartAt = null;
        existing.scheduleEndAt = null;
        if (body.watchDurationMin !== undefined) {
          existing.watchDurationMin = parseWatchDurationMin(body.watchDurationMin);
          existing.expiresAt =
            existing.watchDurationMin !== null ? now + existing.watchDurationMin * 60_000 : null;
          if (existing.status === 'scheduled' || existing.status === 'expired') {
            existing.status = 'watching';
            existing.nextCheckAt = now + 1000;
          }
        }
      }
    } else if (body.watchDurationMin !== undefined) {
      existing.watchDurationMin = parseWatchDurationMin(body.watchDurationMin);
      existing.expiresAt =
        existing.watchDurationMin !== null ? Date.now() + existing.watchDurationMin * 60_000 : null;
      if (existing.status === 'expired' && existing.expiresAt !== null) {
        existing.status = 'watching';
        existing.nextCheckAt = Date.now() + 1000;
      }
    }
    if (body.stake !== undefined) {
      existing.stake = Number(clampNumber(body.stake, 0, 1000000, existing.stake).toFixed(2));
    }
    if (body.ntfyTopic !== undefined) {
      existing.ntfyTopic = validateTopic(body.ntfyTopic);
    }
    if (body.bookmakerUrl !== undefined) {
      existing.bookmakerUrl = validateSafeHttpsUrl(body.bookmakerUrl);
    }
    if (typeof body.exchangeOnly === 'boolean') {
      existing.exchangeOnly = body.exchangeOnly;
    }
    if (body.repeatAlerts !== undefined) {
      existing.repeatAlerts = Math.round(clampNumber(body.repeatAlerts, 1, 3, existing.repeatAlerts));
    }
    if (body.status === 'watching' || body.status === 'paused') {
      clearRepeatTimers(existing.id);
      const now = Date.now();
      existing.lastError = null;
      if (body.status === 'paused') {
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
          if (existing.scheduleEndAt && existing.scheduleEndAt > now) {
            existing.expiresAt = existing.scheduleEndAt;
          } else {
            existing.expiresAt = existing.watchDurationMin
              ? now + existing.watchDurationMin * 60_000
              : null;
          }
        }
      }
    }

    schedulePersistServerState();
    res.json({ alarm: existing });
  });

  app.delete('/api/alarms/:id', (req, res) => {
    clearRepeatTimers(req.params.id);
    const existed = alarms.delete(req.params.id);
    if (!existed) {
      res.status(404).json({ error: 'Alarm not found' });
      return;
    }
    schedulePersistServerState();
    res.json({ deleted: true });
  });

  app.post('/api/alarms/:id/check', async (req, res) => {
    const alarm = alarms.get(req.params.id);
    if (!alarm) {
      res.status(404).json({ error: 'Alarm not found' });
      return;
    }

    if (alarm.status === 'paused' || alarm.status === 'error') {
      alarm.status = 'watching';
    }

    await evaluateAlarmLive(alarm);
    schedulePersistServerState();
    res.json({ alarm, creditsRemaining: lastCreditsRemaining });
  });

  app.post('/api/alarms/:id/acknowledge', (req, res) => {
    const alarm = alarms.get(req.params.id);
    if (!alarm) {
      res.status(404).json({ error: 'Alarm not found' });
      return;
    }
    clearRepeatTimers(alarm.id);
    alarm.status = 'paused';
    alarm.nextCheckAt = null;
    schedulePersistServerState();
    res.json({ alarm });
  });

  app.post('/api/alarms/:id/resend-ntfy', async (req, res) => {
    const alarm = alarms.get(req.params.id);
    if (!alarm) {
      res.status(404).json({ error: 'Alarm not found' });
      return;
    }
    const topic = validateTopic(req.body?.ntfyTopic || alarm.ntfyTopic || getDefaultNtfyTopic());
    if (!topic) {
      res.status(400).json({ error: 'Set a valid ntfy.sh topic first in Phone & Audio settings.' });
      return;
    }

    const price = alarm.triggeredPrice ?? alarm.currentPrice ?? alarm.targetOdds;
    const title = `${alarm.team} odds ${price.toFixed(2)}`;
    const msg = `Reminder: ${alarm.team} (${alarm.side.toUpperCase()}) hit ${price.toFixed(2)} (target ${alarm.targetOdds.toFixed(2)}). Place bet now.`;
    const result = await sendNtfyNotification(topic, title, msg, alarm.bookmakerUrl);

    appendHistory({
      alarmId: alarm.id,
      team: alarm.team,
      type: result.ok ? 'ntfy_sent' : 'ntfy_failed',
      message: result.ok ? `Manual phone push sent to ntfy.sh/${topic}` : `Push failed: ${result.error}`,
      price,
      targetOdds: alarm.targetOdds,
    });

    if (!result.ok) {
      res.status(502).json({ error: result.error });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/alarms/:id/drill-hit', async (req, res) => {
    const alarm = alarms.get(req.params.id);
    if (!alarm) {
      res.status(404).json({ error: 'Alarm not found' });
      return;
    }

    const drillPrice = Number(clampNumber(req.body?.price, 1.01, 1000, alarm.targetOdds).toFixed(2));
    const sendPhonePush = Boolean(req.body?.sendPhonePush);
    const topic = validateTopic(req.body?.ntfyTopic || alarm.ntfyTopic || getDefaultNtfyTopic());
    const now = Date.now();

    alarm.currentPrice = drillPrice;
    alarm.triggeredPrice = drillPrice;
    alarm.triggeredAt = now;
    alarm.status = 'triggered';
    alarm.nextCheckAt = null;
    alarm.priceHistory = [...alarm.priceHistory, { ts: now, price: drillPrice, source: 'Alarm Drill' }].slice(-48);

    appendHistory({
      alarmId: alarm.id,
      team: alarm.team,
      type: 'drill',
      message: `Alarm drill hit ${drillPrice.toFixed(2)} (target ${alarm.targetOdds.toFixed(2)}).`,
      price: drillPrice,
      targetOdds: alarm.targetOdds,
    });

    let ntfyResult: { ok: boolean; error?: string } | null = null;
    if (sendPhonePush && topic) {
      ntfyResult = await sendNtfyNotification(
        topic,
        `[TEST] ${alarm.team} odds ${drillPrice.toFixed(2)}`,
        `Alarm drill: ${alarm.team} reached ${drillPrice.toFixed(2)} (target ${alarm.targetOdds.toFixed(2)}).`,
        alarm.bookmakerUrl
      );
      appendHistory({
        alarmId: alarm.id,
        team: alarm.team,
        type: ntfyResult.ok ? 'ntfy_sent' : 'ntfy_failed',
        message: ntfyResult.ok
          ? `Drill phone push delivered to ntfy.sh/${topic}`
          : `Drill phone push failed: ${ntfyResult.error}`,
        price: drillPrice,
        targetOdds: alarm.targetOdds,
      });
    }

    res.json({ alarm, ntfyResult });
  });

  app.post('/api/ntfy/test', async (req, res) => {
    const topic = validateTopic(req.body?.topic || getDefaultNtfyTopic());
    if (!topic) {
      res.status(400).json({ error: 'Enter a valid ntfy topic (3-64 letters, numbers, dashes, or underscores).' });
      return;
    }

    const clickUrl = validateSafeHttpsUrl(req.body?.bookmakerUrl);
    const result = await sendNtfyNotification(
      topic,
      'OddsBell Test Alert',
      'Your phone alarm is connected. You will receive priority alerts the second your team hits target odds.',
      clickUrl
    );

    appendHistory({
      alarmId: 'system',
      team: 'Phone Test',
      type: result.ok ? 'ntfy_sent' : 'ntfy_failed',
      message: result.ok ? `Test push delivered to ntfy.sh/${topic}` : `Test push failed: ${result.error}`,
    });

    if (!result.ok) {
      res.status(502).json({ error: result.error });
      return;
    }
    res.json({ ok: true, topic });
  });

  app.get('/api/history', (_req, res) => {
    res.json({ history });
  });

  app.delete('/api/history', (_req, res) => {
    history.length = 0;
    schedulePersistServerState();
    res.json({ cleared: true });
  });

  // Never let unmatched /api routes fall through to SPA HTML
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Return JSON for malformed request bodies on /api routes
  app.use(
    (
      err: unknown,
      req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (req.path.startsWith('/api')) {
        const message = err instanceof Error ? err.message : 'Invalid request payload.';
        res.status(400).json({ error: message });
        return;
      }
      next(err);
    }
  );

  // --- VITE / STATIC SERVING ---
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const PORT = 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`OddsBell server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
