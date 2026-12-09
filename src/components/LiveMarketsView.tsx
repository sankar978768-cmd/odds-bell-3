import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BellRing, RefreshCw, Search } from 'lucide-react';
import type { LiveEventSummary, OddsAlarm, SportInfo } from '../types';
import { apiGetEvents, apiGetSports } from '../utils/apiClient';
import { formatOdds, formatRelativeTime } from '../utils/format';

const MARKETS_AUTO_REFRESH_KEY = 'oddsbell_markets_autorefresh_sec_v1';
const AUTO_REFRESH_PRESETS = [1, 2, 3, 5, 10, 30] as const;

interface SessionMarketsCache {
  loaded: boolean;
  exchangeOnly: boolean;
  selectedSport: string;
  sports: SportInfo[];
  events: LiveEventSummary[];
  lastRefreshedAt: number | null;
}

// Persists in memory for the current app session only; cleared on app close/reopen.
const sessionMarketsCache: SessionMarketsCache = {
  loaded: false,
  exchangeOnly: true,
  selectedSport: 'cricket_crex_live',
  sports: [],
  events: [],
  lastRefreshedAt: null,
};

function isPlaceholderBack(price: number): boolean {
  return Math.abs(price - 1.9) < 0.001;
}

function isPlaceholderLay(price: number): boolean {
  return Math.abs(price - 1.92) < 0.001;
}

function isEventActiveOdds(ev: LiveEventSummary): boolean {
  if (ev.has_active_odds === true) return true;
  if (ev.has_active_odds === false) return false;

  const hasInactiveBookmaker = ev.outcomes.some(
    (o) =>
      (o.backBookmaker || '').toLowerCase().includes('(inactive)') ||
      (o.layBookmaker || '').toLowerCase().includes('(inactive)')
  );
  if (hasInactiveBookmaker) return false;

  const backPrices = ev.outcomes
    .map((o) => o.backPrice)
    .filter((p): p is number => typeof p === 'number' && Number.isFinite(p));
  const layPrices = ev.outcomes
    .map((o) => o.layPrice)
    .filter((p): p is number => typeof p === 'number' && Number.isFinite(p));

  if (backPrices.length === 0 && layPrices.length === 0) return false;

  const allBackArePlaceholder =
    backPrices.length > 0 && backPrices.every((p) => isPlaceholderBack(p));
  const allLayArePlaceholderOrAbsent =
    layPrices.length === 0 || layPrices.every((p) => isPlaceholderLay(p));

  if (allBackArePlaceholder && allLayArePlaceholderOrAbsent) return false;
  if (
    backPrices.length === 0 &&
    layPrices.length > 0 &&
    layPrices.every((p) => isPlaceholderLay(p))
  ) {
    return false;
  }

  return true;
}

function isEventLiveMatch(ev: LiveEventSummary, nowMs: number): boolean {
  if (ev.is_live === true) return true;
  const startMs = new Date(ev.commenceTime).getTime();
  return Number.isFinite(startMs) && startMs <= nowMs;
}

function loadSavedAutoRefreshSec(): number {
  try {
    const raw = Number(localStorage.getItem(MARKETS_AUTO_REFRESH_KEY) || '0');
    if (Number.isFinite(raw) && raw >= 1 && raw <= 3600) {
      return Math.round(raw);
    }
    return 0;
  } catch {
    return 0;
  }
}

export interface SelectedMarketPick {
  eventId: string;
  sportKey: string;
  sportTitle: string;
  matchLabel: string;
  commenceTime: string;
  team: string;
  backPrice: number | null;
  layPrice: number | null;
  existingAlarm?: OddsAlarm;
}

interface LiveMarketsViewProps {
  oddsApiConfigured: boolean;
  existingAlarms: OddsAlarm[];
  onPickTeam: (pick: SelectedMarketPick, exchangeOnly: boolean) => void;
  onOpenEnvSecrets: () => void;
}

export const LiveMarketsView: React.FC<LiveMarketsViewProps> = ({
  oddsApiConfigured,
  existingAlarms,
  onPickTeam,
  onOpenEnvSecrets,
}) => {
  const [sports, setSports] = useState<SportInfo[]>(() => sessionMarketsCache.sports);
  const [selectedSport, setSelectedSport] = useState<string>(
    () => sessionMarketsCache.selectedSport || 'cricket_crex_live'
  );
  const [exchangeOnly, setExchangeOnly] = useState<boolean>(() =>
    sessionMarketsCache.loaded ? sessionMarketsCache.exchangeOnly : true
  );
  const [events, setEvents] = useState<LiveEventSummary[]>(() => sessionMarketsCache.events);
  const [searchQuery, setSearchQuery] = useState('');
  const [loadingEvents, setLoadingEvents] = useState(false);
  const [refreshingEvents, setRefreshingEvents] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<number | null>(
    () => sessionMarketsCache.lastRefreshedAt
  );
  const [autoRefreshSec, setAutoRefreshSec] = useState<number>(loadSavedAutoRefreshSec);
  const [customRefreshMode, setCustomRefreshMode] = useState<boolean>(() => {
    const saved = loadSavedAutoRefreshSec();
    return saved > 0 && !(AUTO_REFRESH_PRESETS as readonly number[]).includes(saved);
  });
  const [customRefreshInput, setCustomRefreshInput] = useState<string>(() => {
    const saved = loadSavedAutoRefreshSec();
    return saved > 0 ? String(saved) : '1';
  });
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const fetchInFlightRef = useRef(false);

  const updateAutoRefreshSec = useCallback((nextSec: number, isCustom = false) => {
    const clamped = nextSec <= 0 ? 0 : Math.min(3600, Math.max(1, Math.round(nextSec)));
    setAutoRefreshSec(clamped);
    setCustomRefreshMode(isCustom);
    if (clamped > 0) {
      setCustomRefreshInput(String(clamped));
    }
    try {
      localStorage.setItem(MARKETS_AUTO_REFRESH_KEY, String(clamped));
    } catch {
      // Ignore storage quota
    }
  }, []);

  const loadMarkets = useCallback(
    async (
      exOnly: boolean,
      options: { silent?: boolean; bypassCache?: boolean; sportScope?: string } = {}
    ) => {
      if (!oddsApiConfigured) return;
      const { silent = false, bypassCache = false, sportScope = 'ALL' } = options;
      if (fetchInFlightRef.current) return;

      fetchInFlightRef.current = true;
      if (silent) {
        setRefreshingEvents(true);
      } else {
        setLoadingEvents(true);
        setError(null);
      }

      try {
        let sortedSports = sessionMarketsCache.sports;
        if (sortedSports.length === 0 || (!silent && sportScope === 'ALL')) {
          const data = await apiGetSports();
          const list = ((data.sports || []) as Array<SportInfo & { has_outrights?: boolean }>)
            .filter((s) => s.active !== false && s.has_outrights !== true);
          list.sort((a, b) => {
            if (a.key === 'cricket_crex_live' && b.key !== 'cricket_crex_live') return -1;
            if (b.key === 'cricket_crex_live' && a.key !== 'cricket_crex_live') return 1;
            const aCricket = a.key.startsWith('cricket') ? 0 : 1;
            const bCricket = b.key.startsWith('cricket') ? 0 : 1;
            if (aCricket !== bCricket) return aCricket - bCricket;
            return a.title.localeCompare(b.title);
          });
          sortedSports = list;
          sessionMarketsCache.sports = sortedSports;
          setSports(sortedSports);
          if (
            sessionMarketsCache.selectedSport === 'cricket_crex_live' &&
            sortedSports.length > 0 &&
            !sortedSports.some((s) => s.key === 'cricket_crex_live')
          ) {
            sessionMarketsCache.selectedSport = 'ALL';
            setSelectedSport('ALL');
          }
        }

        const targets =
          sportScope !== 'ALL'
            ? sortedSports.filter((s) => s.key === sportScope)
            : sortedSports;

        const mergedById = new Map<string, LiveEventSummary>(
          sportScope !== 'ALL'
            ? sessionMarketsCache.events
                .filter((ev) => ev.sportKey !== sportScope)
                .map((ev) => [ev.id, ev] as const)
            : []
        );

        let fatalError: string | null = null;
        let successCount = 0;
        const BATCH_SIZE = 5;

        for (let i = 0; i < targets.length; i += BATCH_SIZE) {
          const chunk = targets.slice(i, i + BATCH_SIZE);
          const settled = await Promise.allSettled(
            chunk.map((sp) => apiGetEvents(sp.key, exOnly, bypassCache))
          );

          for (const res of settled) {
            if (res.status === 'fulfilled') {
              successCount++;
              for (const ev of res.value.events || []) {
                mergedById.set(ev.id, ev);
              }
            } else {
              const msg = res.reason instanceof Error ? res.reason.message : '';
              if (msg.includes('401') || msg.includes('429')) {
                fatalError = msg;
              }
            }
          }

          if (fatalError) {
            if (fatalError.includes('401') || fatalError.includes('429')) {
              updateAutoRefreshSec(0, false);
            }
            break;
          }
        }

        const allEvents = Array.from(mergedById.values()).sort(
          (a, b) => new Date(a.commenceTime).getTime() - new Date(b.commenceTime).getTime()
        );

        if (fatalError && successCount === 0) {
          setError(fatalError);
          if (!silent) {
            setEvents([]);
          }
        } else {
          const refreshedTs = Date.now();
          sessionMarketsCache.loaded = true;
          sessionMarketsCache.exchangeOnly = exOnly;
          sessionMarketsCache.events = allEvents;
          sessionMarketsCache.lastRefreshedAt = refreshedTs;
          setEvents(allEvents);
          setLastRefreshedAt(refreshedTs);
          setNowMs(refreshedTs);
          setError(fatalError);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to fetch live odds';
        setError(msg);
        if (!silent) {
          setEvents([]);
        } else if (msg.includes('401') || msg.includes('429')) {
          updateAutoRefreshSec(0, false);
        }
      } finally {
        fetchInFlightRef.current = false;
        if (silent) {
          setRefreshingEvents(false);
        } else {
          setLoadingEvents(false);
        }
      }
    },
    [oddsApiConfigured, updateAutoRefreshSec]
  );

  // Load only once per app open session (or when toggling CREX Exchange vs All Bookmakers).
  // Switching tabs reuses sessionMarketsCache without triggering a reload.
  useEffect(() => {
    if (!oddsApiConfigured) return;
    if (!sessionMarketsCache.loaded || sessionMarketsCache.exchangeOnly !== exchangeOnly) {
      void loadMarkets(exchangeOnly, { silent: false, bypassCache: false, sportScope: 'ALL' });
    }
  }, [oddsApiConfigured, exchangeOnly, loadMarkets]);

  useEffect(() => {
    if (!oddsApiConfigured || autoRefreshSec <= 0) return;
    const id = window.setInterval(() => {
      void loadMarkets(exchangeOnly, {
        silent: true,
        bypassCache: true,
        sportScope: selectedSport,
      });
    }, autoRefreshSec * 1000);
    return () => clearInterval(id);
  }, [selectedSport, exchangeOnly, oddsApiConfigured, autoRefreshSec, loadMarkets]);

  const findExistingWatch = (ev: LiveEventSummary, teamName: string): OddsAlarm | undefined => {
    return existingAlarms.find(
      (a) =>
        (a.eventId === ev.id || a.matchLabel === `${ev.homeTeam} vs ${ev.awayTeam}`) &&
        a.team.toLowerCase() === teamName.toLowerCase()
    );
  };

  const handleTeamClick = (
    ev: LiveEventSummary,
    outcome: LiveEventSummary['outcomes'][number],
    watched?: OddsAlarm
  ) => {
    onPickTeam(
      {
        eventId: ev.id,
        sportKey: ev.sportKey,
        sportTitle: ev.sportTitle,
        matchLabel: `${ev.homeTeam} vs ${ev.awayTeam}`,
        commenceTime: ev.commenceTime,
        team: outcome.name,
        backPrice: outcome.backPrice,
        layPrice: outcome.layPrice,
        existingAlarm: watched,
      },
      exchangeOnly
    );
  };

  if (!oddsApiConfigured) {
    return (
      <div className="rounded-xl border border-slate-800 bg-[#121826] p-8 max-w-2xl space-y-4">
        <div>
          <h2 className="text-xl font-semibold text-white">Connect Live Exchange Feed</h2>
          <p className="mt-2 text-sm text-slate-300 leading-relaxed">
            Live CREX Exchange markets require a free API key from{' '}
            <span className="font-mono text-emerald-400">the-odds-api.com</span>. Enter your{' '}
            <span className="font-mono text-slate-200">ODDS_API_KEY</span> manually inside the{' '}
            <span className="font-medium text-white">Env &amp; Secrets</span> menu to multi-select
            live Cricket, Football, Tennis, and Basketball fixtures.
          </p>
        </div>

        <div className="pt-2 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onOpenEnvSecrets}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400 transition-colors whitespace-nowrap"
          >
            Enter API Key in Env &amp; Secrets
          </button>
        </div>
      </div>
    );
  }

  const countBySport = new Map<string, number>();
  for (const ev of events) {
    countBySport.set(ev.sportKey, (countBySport.get(ev.sportKey) || 0) + 1);
  }

  const filteredEvents = events.filter((ev) => {
    if (selectedSport !== 'ALL' && ev.sportKey !== selectedSport) return false;
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      ev.homeTeam.toLowerCase().includes(q) ||
      ev.awayTeam.toLowerCase().includes(q) ||
      ev.sportTitle.toLowerCase().includes(q)
    );
  });

  const liveActiveEvents: LiveEventSummary[] = [];
  const liveInactiveEvents: LiveEventSummary[] = [];
  const upcomingActiveEvents: LiveEventSummary[] = [];
  const upcomingInactiveEvents: LiveEventSummary[] = [];

  for (const ev of filteredEvents) {
    const isLive = isEventLiveMatch(ev, nowMs);
    const hasActive = isEventActiveOdds(ev);
    if (isLive) {
      if (hasActive) {
        liveActiveEvents.push(ev);
      } else {
        liveInactiveEvents.push(ev);
      }
    } else {
      if (hasActive) {
        upcomingActiveEvents.push(ev);
      } else {
        upcomingInactiveEvents.push(ev);
      }
    }
  }

  const renderMatchRow = (ev: LiveEventSummary, isInactive: boolean) => (
    <div
      key={ev.id}
      className={`p-5 space-y-3 ${isInactive ? 'opacity-80 hover:opacity-100 transition-opacity' : ''}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <div className={`text-sm font-semibold ${isInactive ? 'text-slate-300' : 'text-white'}`}>
            {ev.homeTeam} vs {ev.awayTeam}
          </div>
          {isInactive && (
            <span className="inline-flex items-center rounded border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300 whitespace-nowrap">
              Odds not available
            </span>
          )}
        </div>
        <div className="text-xs text-slate-400 font-mono tabular-nums">
          {ev.sportTitle} ·{' '}
          {new Date(ev.commenceTime).toLocaleString(undefined, {
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
        {ev.outcomes.map((outcome) => {
          const pickKey = `${ev.id}::${outcome.name}`;
          const watched = findExistingWatch(ev, outcome.name);

          return (
            <button
              key={pickKey}
              type="button"
              onClick={() => handleTeamClick(ev, outcome, watched)}
              className={`group text-left rounded-lg border p-3.5 transition-colors flex items-center justify-between gap-3 ${
                watched
                  ? 'border-emerald-500/60 bg-emerald-500/10 hover:border-emerald-400'
                  : isInactive
                    ? 'border-slate-800/80 bg-[#0B0F17]/70 hover:border-slate-600'
                    : 'border-slate-800 bg-[#0B0F17] hover:border-emerald-500/50'
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <BellRing
                    className={`h-3.5 w-3.5 shrink-0 transition-colors ${
                      watched
                        ? 'text-emerald-400'
                        : 'text-slate-500 group-hover:text-emerald-400'
                    }`}
                  />
                  <span
                    className={`text-sm font-medium truncate ${
                      isInactive ? 'text-slate-200' : 'text-white'
                    }`}
                  >
                    {outcome.name}
                  </span>
                </div>
                <div className="mt-1 pl-5.5 text-[11px] text-slate-400 truncate">
                  {watched
                    ? `Watching @ ${formatOdds(watched.targetOdds)} · Tap to edit`
                    : outcome.backBookmaker
                      ? `${outcome.backBookmaker} · Tap to set alarm`
                      : isInactive
                        ? 'Odds not available · Tap to set alarm'
                        : 'Tap to set odds alarm'}
                </div>
              </div>

              <div className="text-right font-mono tabular-nums shrink-0">
                <div
                  className={`text-sm font-bold ${
                    isInactive ? 'text-slate-400' : 'text-sky-300'
                  }`}
                >
                  {formatOdds(outcome.backPrice)}
                </div>
                {outcome.layPrice !== null && (
                  <div
                    className={`text-[11px] ${
                      isInactive ? 'text-slate-500' : 'text-rose-300'
                    }`}
                  >
                    Lay {formatOdds(outcome.layPrice)}
                  </div>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );

  const renderSubGroup = (
    numberLabel: string,
    title: string,
    list: LiveEventSummary[],
    isInactive: boolean
  ) => (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-2">
          <h3
            className={`text-xs font-semibold tracking-tight ${
              isInactive ? 'text-slate-400' : 'text-slate-200'
            }`}
          >
            {numberLabel}. {title}
          </h3>
          <span
            className={`inline-flex items-center justify-center rounded-md border px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums ${
              isInactive
                ? 'border-slate-700 bg-slate-800/80 text-slate-300'
                : 'border-emerald-500/35 bg-emerald-500/15 text-emerald-300'
            }`}
          >
            {list.length}
          </span>
        </div>
      </div>

      {list.length === 0 ? (
        <div className="rounded-xl border border-slate-800/80 bg-[#0E131F]/60 px-5 py-4 text-xs text-slate-500">
          No matches
        </div>
      ) : (
        <div
          className={`rounded-xl border divide-y ${
            isInactive
              ? 'border-slate-800/80 bg-[#0E131F]/80 divide-slate-800/70'
              : 'border-slate-800 bg-[#121826] divide-slate-800/90'
          }`}
        >
          {list.map((ev) => renderMatchRow(ev, isInactive))}
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[#121826] p-4">
        <div className="flex flex-wrap items-center gap-3 flex-1">
          <select
            aria-label="Select competition"
            value={selectedSport}
            onChange={(e) => {
              const next = e.target.value;
              sessionMarketsCache.selectedSport = next;
              setSelectedSport(next);
            }}
            className="min-w-[230px] rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
          >
            <option value="ALL">
              All Competitions ({events.length} {events.length === 1 ? 'match' : 'matches'})
            </option>
            {sports.map((s) => {
              const count = countBySport.get(s.key) || 0;
              return (
                <option key={s.key} value={s.key}>
                  {s.group} — {s.title}
                  {count > 0 ? ` (${count})` : ''}
                </option>
              );
            })}
          </select>

          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter matches or teams..."
              className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] pl-9 pr-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-1 rounded-lg bg-[#0B0F17] p-1 border border-slate-800">
            <button
              type="button"
              onClick={() => setExchangeOnly(true)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                exchangeOnly ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              CREX Exchange
            </button>
            <button
              type="button"
              onClick={() => setExchangeOnly(false)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                !exchangeOnly ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              All Bookmakers
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B0F17] px-2.5 py-1.5 text-xs">
            <label htmlFor="markets-auto-refresh" className="text-slate-400 whitespace-nowrap">
              Refresh every
            </label>
            <select
              id="markets-auto-refresh"
              aria-label="Auto-refresh odds interval"
              value={customRefreshMode ? 'custom' : String(autoRefreshSec)}
              onChange={(e) => {
                const val = e.target.value;
                if (val === 'custom') {
                  const parsed = Math.round(Number(customRefreshInput) || 1);
                  updateAutoRefreshSec(parsed, true);
                } else {
                  updateAutoRefreshSec(Number(val) || 0, false);
                }
              }}
              className="bg-transparent font-mono font-semibold text-emerald-400 focus:outline-none cursor-pointer"
            >
              <option value="0" className="bg-[#0B0F17] text-slate-300">
                Off
              </option>
              {AUTO_REFRESH_PRESETS.map((sec) => (
                <option key={sec} value={sec} className="bg-[#0B0F17] text-white">
                  {sec}s
                </option>
              ))}
              <option value="custom" className="bg-[#0B0F17] text-white">
                Custom
              </option>
            </select>

            {customRefreshMode && (
              <div className="flex items-center gap-1 border-l border-slate-800 pl-2">
                <input
                  type="number"
                  min="1"
                  max="3600"
                  step="1"
                  value={customRefreshInput}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setCustomRefreshInput(raw);
                    const n = Math.round(Number(raw));
                    if (Number.isFinite(n) && n >= 1) {
                      updateAutoRefreshSec(n, true);
                    }
                  }}
                  aria-label="Custom auto-refresh interval in seconds"
                  className="w-12 rounded border border-slate-700 bg-[#121826] px-1.5 py-0.5 font-mono text-xs text-white tabular-nums focus:border-emerald-500 focus:outline-none"
                />
                <span className="text-slate-400">s</span>
              </div>
            )}

            {lastRefreshedAt && (
              <span className="hidden sm:inline border-l border-slate-800 pl-2 font-mono text-[11px] text-slate-400 tabular-nums">
                {formatRelativeTime(lastRefreshedAt)}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() =>
              void loadMarkets(exchangeOnly, {
                silent: false,
                bypassCache: true,
                sportScope: selectedSport,
              })
            }
            disabled={loadingEvents || refreshingEvents}
            className="inline-flex items-center justify-center gap-2 rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2 text-sm font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw
              className={`h-4 w-4 ${loadingEvents || refreshingEvents ? 'animate-spin text-emerald-400' : ''}`}
            />
            Refresh Odds
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          {error}
        </div>
      )}

      {/* Match Cards Split into Live Matches & Upcoming Matches, each with numbered Active/Inactive sub-groups */}
      {loadingEvents ? (
        <div className="rounded-xl border border-slate-800 bg-[#121826] p-6 space-y-4">
          <div className="h-20 rounded-lg bg-slate-800/60 animate-pulse" />
          <div className="h-20 rounded-lg bg-slate-800/60 animate-pulse" />
        </div>
      ) : filteredEvents.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-[#121826] p-10 text-center text-sm text-slate-400">
          No matches available for this filter. Try switching to All Bookmakers or selecting another
          competition.
        </div>
      ) : (
        <div className="space-y-8">
          {/* Primary Section 1: Live Matches */}
          <section aria-label="Live Matches" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
              <div className="flex items-center gap-2.5">
                <span className="h-2.5 w-2.5 rounded-full bg-rose-500 animate-pulse shrink-0" />
                <h2 className="text-base font-semibold text-white tracking-tight">Live Matches</h2>
                <span className="inline-flex items-center justify-center rounded-md border border-rose-500/35 bg-rose-500/15 px-2 py-0.5 font-mono text-xs font-semibold text-rose-300 tabular-nums">
                  {liveActiveEvents.length + liveInactiveEvents.length}
                </span>
              </div>
              <span className="text-xs text-slate-400">In-play or started fixtures</span>
            </div>

            <div className="space-y-4">
              {renderSubGroup('1', 'With active odds', liveActiveEvents, false)}
              {renderSubGroup(
                '2',
                'Without active odds (odds not available)',
                liveInactiveEvents,
                true
              )}
            </div>
          </section>

          {/* Primary Section 2: Upcoming Matches */}
          <section aria-label="Upcoming Matches" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-800">
              <div className="flex items-center gap-2.5">
                <span className="h-2.5 w-2.5 rounded-full bg-sky-400 shrink-0" />
                <h2 className="text-base font-semibold text-white tracking-tight">
                  Upcoming Matches
                </h2>
                <span className="inline-flex items-center justify-center rounded-md border border-sky-500/35 bg-sky-500/15 px-2 py-0.5 font-mono text-xs font-semibold text-sky-300 tabular-nums">
                  {upcomingActiveEvents.length + upcomingInactiveEvents.length}
                </span>
              </div>
              <span className="text-xs text-slate-400">Scheduled upcoming fixtures</span>
            </div>

            <div className="space-y-4">
              {renderSubGroup('1', 'With active odds', upcomingActiveEvents, false)}
              {renderSubGroup(
                '2',
                'Without active odds (odds not available)',
                upcomingInactiveEvents,
                true
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
};
