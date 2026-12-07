import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BellRing, Check, Layers, RefreshCw, Search, Trash2 } from 'lucide-react';
import type { LiveEventSummary, MarketSide, OddsAlarm, SportInfo } from '../types';
import { apiGetEvents, apiGetSports } from '../utils/apiClient';
import {
  computeScheduleTimestamps,
  formatOdds,
  formatRelativeTime,
  formatScheduleWindow,
} from '../utils/format';

const MARKETS_AUTO_REFRESH_KEY = 'oddsbell_markets_autorefresh_sec_v1';
const AUTO_REFRESH_PRESETS = [1, 2, 3, 5, 10, 30] as const;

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
  pickKey: string;
  eventId: string;
  sportKey: string;
  sportTitle: string;
  matchLabel: string;
  commenceTime: string;
  team: string;
  targetOdds: string;
  side: MarketSide;
}

interface LiveMarketsViewProps {
  oddsApiConfigured: boolean;
  existingAlarms: OddsAlarm[];
  defaultPollIntervalSec: number;
  defaultWatchDurationMin: number | null;
  onBatchArmPicks: (
    picks: SelectedMarketPick[],
    exchangeOnly: boolean,
    timing: {
      pollIntervalSec: number;
      watchDurationMin: number | null;
      scheduleStartAt: number | null;
      scheduleEndAt: number | null;
    }
  ) => Promise<void>;
  onOpenManualBatch: () => void;
  onOpenEnvSecrets: () => void;
}

export const LiveMarketsView: React.FC<LiveMarketsViewProps> = ({
  oddsApiConfigured,
  existingAlarms,
  defaultPollIntervalSec,
  defaultWatchDurationMin,
  onBatchArmPicks,
  onOpenManualBatch,
  onOpenEnvSecrets,
}) => {
  const [sports, setSports] = useState<SportInfo[]>([]);
  const [selectedSport, setSelectedSport] = useState<string>('');
  const [exchangeOnly, setExchangeOnly] = useState(true);
  const [events, setEvents] = useState<LiveEventSummary[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [loadingSports, setLoadingSports] = useState(false);
  const [loadingEvents, setLoadingEvents] = useState(false);
  const [refreshingEvents, setRefreshingEvents] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<number | null>(null);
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
  const fetchInFlightRef = useRef(false);

  // Multi-match selection queue persists across competition switches!
  const [selectedPicks, setSelectedPicks] = useState<SelectedMarketPick[]>([]);
  const [defaultBatchTarget, setDefaultBatchTarget] = useState('1.30');
  const [batchIntervalSec, setBatchIntervalSec] = useState(String(defaultPollIntervalSec || 60));
  const [batchScheduleDate, setBatchScheduleDate] = useState('');
  const [batchScheduleStart, setBatchScheduleStart] = useState('');
  const [batchScheduleEnd, setBatchScheduleEnd] = useState('');
  const [armingBatch, setArmingBatch] = useState(false);

  useEffect(() => {
    if (!oddsApiConfigured) return;
    let cancelled = false;

    const loadSports = async () => {
      setLoadingSports(true);
      setError(null);
      try {
        const data = await apiGetSports();
        if (cancelled) return;

        const list = (data.sports || []) as SportInfo[];
        list.sort((a, b) => {
          const aCricket = a.key.startsWith('cricket') ? 0 : 1;
          const bCricket = b.key.startsWith('cricket') ? 0 : 1;
          if (aCricket !== bCricket) return aCricket - bCricket;
          return a.title.localeCompare(b.title);
        });
        setSports(list);
        if (list.length > 0 && !selectedSport) {
          setSelectedSport(list[0].key);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load sports');
        }
      } finally {
        if (!cancelled) setLoadingSports(false);
      }
    };

    void loadSports();
    return () => {
      cancelled = true;
    };
  }, [oddsApiConfigured]);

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

  const fetchEvents = useCallback(
    async (sportKey: string, exOnly: boolean, silent = false, bypassCache = false) => {
      if (!sportKey || !oddsApiConfigured) return;
      if (silent && fetchInFlightRef.current) return;
      fetchInFlightRef.current = true;
      if (silent) {
        setRefreshingEvents(true);
      } else {
        setLoadingEvents(true);
        setError(null);
      }
      try {
        const data = await apiGetEvents(sportKey, exOnly, bypassCache);
        setEvents(data.events || []);
        setLastRefreshedAt(Date.now());
        setError(null);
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

  useEffect(() => {
    if (selectedSport && oddsApiConfigured) {
      void fetchEvents(selectedSport, exchangeOnly, false, false);
    }
  }, [selectedSport, exchangeOnly, oddsApiConfigured, fetchEvents]);

  useEffect(() => {
    if (!selectedSport || !oddsApiConfigured || autoRefreshSec <= 0) return;
    const id = window.setInterval(() => {
      void fetchEvents(selectedSport, exchangeOnly, true, true);
    }, autoRefreshSec * 1000);
    return () => clearInterval(id);
  }, [selectedSport, exchangeOnly, oddsApiConfigured, autoRefreshSec, fetchEvents]);

  const toggleTeamSelection = (ev: LiveEventSummary, teamName: string) => {
    const pickKey = `${ev.id}::${teamName}`;
    setSelectedPicks((prev) => {
      if (prev.some((p) => p.pickKey === pickKey)) {
        return prev.filter((p) => p.pickKey !== pickKey);
      }
      return [
        ...prev,
        {
          pickKey,
          eventId: ev.id,
          sportKey: ev.sportKey,
          sportTitle: ev.sportTitle,
          matchLabel: `${ev.homeTeam} vs ${ev.awayTeam}`,
          commenceTime: ev.commenceTime,
          team: teamName,
          targetOdds: defaultBatchTarget || '1.30',
          side: 'back',
        },
      ];
    });
  };

  const updatePick = (pickKey: string, patch: Partial<SelectedMarketPick>) => {
    setSelectedPicks((prev) =>
      prev.map((p) => (p.pickKey === pickKey ? { ...p, ...patch } : p))
    );
  };

  const applyTargetToAll = (val: string) => {
    setDefaultBatchTarget(val);
    setSelectedPicks((prev) => prev.map((p) => ({ ...p, targetOdds: val })));
  };

  const batchTimedWindow = computeScheduleTimestamps(
    batchScheduleDate,
    batchScheduleStart,
    batchScheduleEnd
  );

  const handleArmAllSelected = async () => {
    if (selectedPicks.length === 0) return;
    const intervalNum = Math.round(Number(batchIntervalSec));
    if (!Number.isFinite(intervalNum) || intervalNum < 1 || intervalNum > 86400) {
      setError('Check interval must be between 1 and 86,400 seconds.');
      return;
    }

    const hasAnySchedule = Boolean(batchScheduleDate || batchScheduleStart || batchScheduleEnd);
    let scheduleStartAt: number | null = null;
    let scheduleEndAt: number | null = null;
    let watchDurationMin: number | null = defaultWatchDurationMin;

    if (hasAnySchedule) {
      if (!batchTimedWindow) {
        setError('Enter Date, From, and To times for the timed schedule (or clear all 3).');
        return;
      }
      if (batchTimedWindow.endAt <= Date.now()) {
        setError('Scheduled end time must be in the future.');
        return;
      }
      scheduleStartAt = batchTimedWindow.startAt;
      scheduleEndAt = batchTimedWindow.endAt;
      watchDurationMin = Math.max(
        1,
        Math.round((batchTimedWindow.endAt - batchTimedWindow.startAt) / 60000)
      );
    }

    setArmingBatch(true);
    setError(null);
    try {
      await onBatchArmPicks(selectedPicks, exchangeOnly, {
        pollIntervalSec: intervalNum,
        watchDurationMin,
        scheduleStartAt,
        scheduleEndAt,
      });
      setSelectedPicks([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to arm selected matches');
    } finally {
      setArmingBatch(false);
    }
  };

  const findExistingWatch = (ev: LiveEventSummary, teamName: string): OddsAlarm | undefined => {
    return existingAlarms.find(
      (a) =>
        (a.eventId === ev.id || a.matchLabel === `${ev.homeTeam} vs ${ev.awayTeam}`) &&
        a.team.toLowerCase() === teamName.toLowerCase()
    );
  };

  if (!oddsApiConfigured) {
    return (
      <div className="rounded-xl border border-slate-800 bg-[#121826] p-8 max-w-2xl space-y-4">
        <div>
          <h2 className="text-xl font-semibold text-white">Connect Live Exchange Feed</h2>
          <p className="mt-2 text-sm text-slate-300 leading-relaxed">
            Live Betfair Exchange markets require a free API key from{' '}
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
          <button
            type="button"
            onClick={onOpenManualBatch}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-[#0B0F17] px-4 py-2.5 text-sm font-medium text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap"
          >
            <Layers className="h-4 w-4" />
            Add Matches Manually
          </button>
        </div>
      </div>
    );
  }

  const filteredEvents = events.filter((ev) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      ev.homeTeam.toLowerCase().includes(q) ||
      ev.awayTeam.toLowerCase().includes(q) ||
      ev.sportTitle.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-5">
      {/* Simultaneous Selection Queue Panel (persists across league switches) */}
      {selectedPicks.length > 0 && (
        <section
          aria-label="Selected matches queue"
          className="rounded-xl border border-emerald-500/40 bg-[#0D1E19] p-5 space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-emerald-500/20">
            <div>
              <h2 className="text-base font-semibold text-white">
                {selectedPicks.length} {selectedPicks.length === 1 ? 'Match' : 'Matches'} Selected
                for Simultaneous Watching
              </h2>
              <p className="text-xs text-emerald-200/80">
                Switch leagues below to keep adding more matches, or adjust target odds per team
                before arming all at once.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-1.5 text-xs text-slate-300">
                <span>Target:</span>
                <input
                  type="number"
                  step="0.01"
                  min="1.01"
                  max="1000"
                  value={defaultBatchTarget}
                  onChange={(e) => applyTargetToAll(e.target.value)}
                  aria-label="Set target odds for all selected matches"
                  className="w-16 rounded-md border border-emerald-500/40 bg-[#0B0F17] px-2 py-1 font-mono text-xs font-semibold text-emerald-300 tabular-nums focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-1.5 text-xs text-slate-300">
                <span>Every (s):</span>
                <input
                  type="number"
                  min="1"
                  max="86400"
                  step="1"
                  value={batchIntervalSec}
                  onChange={(e) => setBatchIntervalSec(e.target.value)}
                  aria-label="Check interval in seconds"
                  className="w-16 rounded-md border border-slate-700 bg-[#0B0F17] px-2 py-1 font-mono text-xs text-white tabular-nums focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-300">
                <span>Window:</span>
                <input
                  type="date"
                  value={batchScheduleDate}
                  onChange={(e) => setBatchScheduleDate(e.target.value)}
                  aria-label="Scheduled check date"
                  className="rounded-md border border-slate-700 bg-[#0B0F17] px-2 py-1 font-mono text-xs text-white tabular-nums focus:outline-none [color-scheme:dark]"
                />
                <input
                  type="time"
                  value={batchScheduleStart}
                  onChange={(e) => setBatchScheduleStart(e.target.value)}
                  aria-label="Scheduled start time"
                  className="rounded-md border border-slate-700 bg-[#0B0F17] px-2 py-1 font-mono text-xs text-white tabular-nums focus:outline-none [color-scheme:dark]"
                />
                <span className="text-slate-400">–</span>
                <input
                  type="time"
                  value={batchScheduleEnd}
                  onChange={(e) => setBatchScheduleEnd(e.target.value)}
                  aria-label="Scheduled end time"
                  className="rounded-md border border-slate-700 bg-[#0B0F17] px-2 py-1 font-mono text-xs text-white tabular-nums focus:outline-none [color-scheme:dark]"
                />
                {(batchScheduleDate || batchScheduleStart || batchScheduleEnd) && (
                  <button
                    type="button"
                    onClick={() => {
                      setBatchScheduleDate('');
                      setBatchScheduleStart('');
                      setBatchScheduleEnd('');
                    }}
                    className="text-xs text-slate-400 hover:text-white underline underline-offset-2"
                  >
                    Clear
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => setSelectedPicks([])}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-white transition-colors whitespace-nowrap"
              >
                Clear
              </button>

              <button
                type="button"
                onClick={() => void handleArmAllSelected()}
                disabled={armingBatch}
                className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <BellRing className="h-3.5 w-3.5" />
                {armingBatch
                  ? 'Arming All...'
                  : `Arm All ${selectedPicks.length} Simultaneously`}
              </button>
            </div>
          </div>

          {batchTimedWindow && (
            <div className="font-mono text-xs text-emerald-300 tabular-nums">
              Scheduled window: {formatScheduleWindow(batchTimedWindow.startAt, batchTimedWindow.endAt)}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {selectedPicks.map((pick) => (
              <div
                key={pick.pickKey}
                className="flex items-center justify-between gap-3 rounded-lg border border-emerald-500/25 bg-[#0B0F17]/90 px-3.5 py-2.5"
              >
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-white truncate">{pick.team}</div>
                  <div className="text-xs text-slate-400 truncate">
                    {pick.matchLabel} · {pick.sportTitle}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <input
                    type="number"
                    step="0.01"
                    min="1.01"
                    max="1000"
                    value={pick.targetOdds}
                    onChange={(e) => updatePick(pick.pickKey, { targetOdds: e.target.value })}
                    aria-label={`Target odds for ${pick.team}`}
                    className="w-16 rounded border border-slate-700 bg-[#121826] px-2 py-1 font-mono text-xs font-semibold text-emerald-400 tabular-nums focus:border-emerald-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      updatePick(pick.pickKey, {
                        side: pick.side === 'back' ? 'lay' : 'back',
                      })
                    }
                    className={`rounded border px-2 py-1 text-xs font-medium whitespace-nowrap ${
                      pick.side === 'back'
                        ? 'border-sky-500/40 bg-sky-500/15 text-sky-300'
                        : 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                    }`}
                  >
                    {pick.side === 'back' ? 'Back' : 'Lay'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedPicks((prev) => prev.filter((p) => p.pickKey !== pick.pickKey))
                    }
                    aria-label={`Remove ${pick.team}`}
                    className="p-1 text-slate-400 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[#121826] p-4">
        <div className="flex flex-wrap items-center gap-3 flex-1">
          <select
            aria-label="Select competition"
            value={selectedSport}
            onChange={(e) => setSelectedSport(e.target.value)}
            disabled={loadingSports}
            className="min-w-[230px] rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
          >
            {sports.length === 0 && <option value="">Loading active competitions...</option>}
            {sports.map((s) => (
              <option key={s.key} value={s.key}>
                {s.group} — {s.title}
              </option>
            ))}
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
              Betfair Exchange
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
            onClick={() => void fetchEvents(selectedSport, exchangeOnly, false, true)}
            disabled={loadingEvents || refreshingEvents || !selectedSport}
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

      {/* Match Cards Grid: Click any favorite team across any number of matches */}
      {loadingEvents ? (
        <div className="rounded-xl border border-slate-800 bg-[#121826] p-6 space-y-4">
          <div className="h-20 rounded-lg bg-slate-800/60 animate-pulse" />
          <div className="h-20 rounded-lg bg-slate-800/60 animate-pulse" />
        </div>
      ) : filteredEvents.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-[#121826] p-10 text-center text-sm text-slate-400">
          No active matches with prices right now for this competition. Try switching to All
          Bookmakers or selecting another competition.
        </div>
      ) : (
        <div className="rounded-xl border border-slate-800 bg-[#121826] divide-y divide-slate-800/90">
          {filteredEvents.map((ev) => (
            <div key={ev.id} className="p-5 space-y-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="text-sm font-semibold text-white">
                  {ev.homeTeam} vs {ev.awayTeam}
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
                  const isSelected = selectedPicks.some((p) => p.pickKey === pickKey);
                  const watched = findExistingWatch(ev, outcome.name);

                  return (
                    <button
                      key={pickKey}
                      type="button"
                      onClick={() => toggleTeamSelection(ev, outcome.name)}
                      className={`text-left rounded-lg border p-3.5 transition-colors flex items-center justify-between gap-3 ${
                        isSelected
                          ? 'border-emerald-500 bg-emerald-500/12'
                          : 'border-slate-800 bg-[#0B0F17] hover:border-slate-700'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span
                            className={`flex h-4 w-4 items-center justify-center rounded border shrink-0 ${
                              isSelected
                                ? 'border-emerald-400 bg-emerald-500 text-slate-950'
                                : 'border-slate-600'
                            }`}
                          >
                            {isSelected && <Check className="h-3 w-3 stroke-[3]" />}
                          </span>
                          <span className="text-sm font-medium text-white truncate">
                            {outcome.name}
                          </span>
                        </div>
                        <div className="mt-1 pl-6 text-[11px] text-slate-400">
                          {watched
                            ? `Already watching @ ${formatOdds(watched.targetOdds)}`
                            : outcome.backBookmaker || 'Click to select team'}
                        </div>
                      </div>

                      <div className="text-right font-mono tabular-nums shrink-0">
                        <div className="text-sm font-bold text-sky-300">
                          {formatOdds(outcome.backPrice)}
                        </div>
                        {outcome.layPrice !== null && (
                          <div className="text-[11px] text-rose-300">
                            Lay {formatOdds(outcome.layPrice)}
                          </div>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
