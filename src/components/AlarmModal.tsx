import React, { useEffect, useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import type { MarketSide, OddsAlarm, TriggerDirection, UserPreferences } from '../types';
import {
  calculateBetOutcome,
  computeScheduleTimestamps,
  CURRENCY_SYMBOLS,
  formatDurationLabel,
  formatInterval,
  formatMoney,
  formatScheduleWindow,
  impliedProbability,
  toLocalDateInput,
  toLocalTimeInput,
} from '../utils/format';

export interface AlarmFormValues {
  team: string;
  matchLabel?: string;
  eventId?: string;
  commenceTime?: string;
  resolvedSportTitle?: string;
  sportKey: string;
  targetOdds: number;
  side: MarketSide;
  direction: TriggerDirection;
  pollIntervalSec: number;
  watchDurationMin: number | null;
  scheduleStartAt?: number | null;
  scheduleEndAt?: number | null;
  stake: number;
  ntfyTopic: string;
  bookmakerUrl: string;
  exchangeOnly: boolean;
  repeatAlerts: number;
}

interface BatchMatchRow {
  rowId: string;
  matchLabel: string;
  team: string;
  sportKey: string;
  targetOddsStr: string;
  side: MarketSide;
}

interface AlarmModalProps {
  open: boolean;
  initialMode?: 'single' | 'batch';
  editingAlarm: OddsAlarm | null;
  prefill?: Partial<AlarmFormValues> | null;
  preferences: UserPreferences;
  onClose: () => void;
  onSave: (values: AlarmFormValues, existingId?: string) => Promise<void>;
  onSaveBatch: (items: AlarmFormValues[]) => Promise<void>;
}

const POPULAR_TEAMS = [
  'India',
  'Australia',
  'England',
  'Mumbai Indians',
  'Chennai Super Kings',
  'Arsenal',
  'Real Madrid',
];

const QUICK_MATCH_PRESETS: Array<{ matchLabel: string; team: string; sportKey: string; target: string }> = [
  { matchLabel: 'India vs Australia', team: 'India', sportKey: 'cricket_odi', target: '1.30' },
  { matchLabel: 'England vs South Africa', team: 'England', sportKey: 'cricket_international_t20', target: '1.30' },
  { matchLabel: 'CSK vs Mumbai Indians', team: 'Mumbai Indians', sportKey: 'cricket_ipl', target: '1.35' },
  { matchLabel: 'Arsenal vs Chelsea', team: 'Arsenal', sportKey: 'soccer_epl', target: '1.30' },
];

const TARGET_PRESETS = [1.2, 1.3, 1.4, 1.5, 1.8, 2.0];

const INTERVAL_PRESETS: Array<{ label: string; seconds: number }> = [
  { label: '1s', seconds: 1 },
  { label: '2s', seconds: 2 },
  { label: '5s', seconds: 5 },
  { label: '10s', seconds: 10 },
  { label: '30s', seconds: 30 },
  { label: '60s', seconds: 60 },
  { label: '5m', seconds: 300 },
];

const DURATION_PRESETS: Array<{ label: string; minutes: number }> = [
  { label: '30m', minutes: 30 },
  { label: '1h', minutes: 60 },
  { label: '2h', minutes: 120 },
  { label: '4h', minutes: 240 },
  { label: '8h', minutes: 480 },
];

const TIMED_SPAN_BUMPS: Array<{ label: string; minutes: number }> = [
  { label: '+30m', minutes: 30 },
  { label: '+1h', minutes: 60 },
  { label: '+2h', minutes: 120 },
  { label: '+4h', minutes: 240 },
];

type DurationMode = 'timed' | 'relative' | 'unlimited';

function getDefaultScheduleInputs(): { date: string; startTime: string; endTime: string } {
  const start = new Date();
  start.setMinutes(0, 0, 0);
  start.setHours(start.getHours() + 1);
  const end = new Date(start.getTime() + 60 * 60 * 1000);
  return {
    date: toLocalDateInput(start.getTime()),
    startTime: toLocalTimeInput(start.getTime()),
    endTime: toLocalTimeInput(end.getTime()),
  };
}

const SPORT_OPTIONS = [
  { key: 'auto_cricket', label: 'Auto-discover active Cricket' },
  { key: 'cricket_ipl', label: 'Cricket — IPL' },
  { key: 'cricket_international_t20', label: 'Cricket — International T20' },
  { key: 'cricket_odi', label: 'Cricket — ODI' },
  { key: 'cricket_test_match', label: 'Cricket — Test Match' },
  { key: 'cricket_big_bash', label: 'Cricket — Big Bash League' },
  { key: 'soccer_epl', label: 'Football — Premier League' },
  { key: 'soccer_uefa_champs_league', label: 'Football — Champions League' },
  { key: 'tennis_atp_us_open', label: 'Tennis — ATP Tour' },
  { key: 'basketball_nba', label: 'Basketball — NBA' },
];

function createEmptyRow(defaultTarget = '1.30'): BatchMatchRow {
  return {
    rowId: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    matchLabel: '',
    team: '',
    sportKey: 'auto_cricket',
    targetOddsStr: defaultTarget,
    side: 'back',
  };
}

export const AlarmModal: React.FC<AlarmModalProps> = ({
  open,
  initialMode = 'single',
  editingAlarm,
  prefill,
  preferences,
  onClose,
  onSave,
  onSaveBatch,
}) => {
  const [mode, setMode] = useState<'single' | 'batch'>('single');

  // Single alarm fields
  const [team, setTeam] = useState('');
  const [matchLabel, setMatchLabel] = useState('');
  const [sportKey, setSportKey] = useState('auto_cricket');
  const [targetOddsStr, setTargetOddsStr] = useState('1.30');
  const [side, setSide] = useState<MarketSide>('back');
  const [direction, setDirection] = useState<TriggerDirection>('auto');
  const [intervalValueStr, setIntervalValueStr] = useState('300');
  const [intervalUnit, setIntervalUnit] = useState<'sec' | 'min'>('sec');
  const [durationMode, setDurationMode] = useState<DurationMode>('timed');
  const [scheduleDate, setScheduleDate] = useState(() => getDefaultScheduleInputs().date);
  const [scheduleStartTime, setScheduleStartTime] = useState(
    () => getDefaultScheduleInputs().startTime
  );
  const [scheduleEndTime, setScheduleEndTime] = useState(() => getDefaultScheduleInputs().endTime);
  const [durationValueStr, setDurationValueStr] = useState('60');
  const [durationUnit, setDurationUnit] = useState<'min' | 'hr'>('min');
  const [stakeStr, setStakeStr] = useState('1000');
  const [ntfyTopic, setNtfyTopic] = useState('');
  const [bookmakerUrl, setBookmakerUrl] = useState('');
  const [exchangeOnly, setExchangeOnly] = useState(true);
  const [repeatAlerts, setRepeatAlerts] = useState(3);

  // Batch multi-match rows
  const [batchRows, setBatchRows] = useState<BatchMatchRow[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyIntervalSeconds = (seconds: number) => {
    if (seconds >= 60 && seconds % 60 === 0) {
      setIntervalUnit('min');
      setIntervalValueStr(String(seconds / 60));
    } else {
      setIntervalUnit('sec');
      setIntervalValueStr(String(seconds));
    }
  };

  const applyRelativeMinutes = (minutes: number) => {
    setDurationMode('relative');
    if (minutes >= 60 && minutes % 60 === 0) {
      setDurationUnit('hr');
      setDurationValueStr(String(minutes / 60));
    } else {
      setDurationUnit('min');
      setDurationValueStr(String(minutes));
    }
  };

  const bumpTimedEndByMinutes = (minutes: number) => {
    const baseDate = scheduleDate || getDefaultScheduleInputs().date;
    const baseStart = scheduleStartTime || '07:00';
    const startDt = new Date(`${baseDate}T${baseStart}`);
    if (Number.isNaN(startDt.getTime())) return;
    const endDt = new Date(startDt.getTime() + minutes * 60 * 1000);
    setScheduleDate(baseDate);
    setScheduleStartTime(baseStart);
    setScheduleEndTime(toLocalTimeInput(endDt.getTime()));
  };

  useEffect(() => {
    if (!open) return;
    setError(null);
    const defaults = getDefaultScheduleInputs();

    if (editingAlarm) {
      setMode('single');
      setTeam(editingAlarm.team);
      setMatchLabel(editingAlarm.matchLabel || '');
      setSportKey(editingAlarm.sportKey || 'auto_cricket');
      setTargetOddsStr(editingAlarm.targetOdds.toFixed(2));
      setSide(editingAlarm.side);
      setDirection(editingAlarm.direction);
      applyIntervalSeconds(editingAlarm.pollIntervalSec);
      if (editingAlarm.scheduleStartAt && editingAlarm.scheduleEndAt) {
        setDurationMode('timed');
        setScheduleDate(toLocalDateInput(editingAlarm.scheduleStartAt));
        setScheduleStartTime(toLocalTimeInput(editingAlarm.scheduleStartAt));
        setScheduleEndTime(toLocalTimeInput(editingAlarm.scheduleEndAt));
      } else if (editingAlarm.watchDurationMin) {
        setScheduleDate(defaults.date);
        setScheduleStartTime(defaults.startTime);
        setScheduleEndTime(defaults.endTime);
        applyRelativeMinutes(editingAlarm.watchDurationMin);
      } else {
        setScheduleDate(defaults.date);
        setScheduleStartTime(defaults.startTime);
        setScheduleEndTime(defaults.endTime);
        setDurationMode('unlimited');
      }
      setStakeStr(String(editingAlarm.stake));
      setNtfyTopic(editingAlarm.ntfyTopic || '');
      setBookmakerUrl(editingAlarm.bookmakerUrl || '');
      setExchangeOnly(editingAlarm.exchangeOnly);
      setRepeatAlerts(editingAlarm.repeatAlerts);
      return;
    }

    setMode(initialMode);
    setTeam(prefill?.team || '');
    setMatchLabel(prefill?.matchLabel || '');
    setSportKey(prefill?.sportKey || 'auto_cricket');
    setTargetOddsStr((prefill?.targetOdds ?? 1.3).toFixed(2));
    setSide(prefill?.side || 'back');
    setDirection(prefill?.direction || 'auto');
    applyIntervalSeconds(prefill?.pollIntervalSec ?? preferences.defaultPollIntervalSec);

    if (prefill?.scheduleStartAt && prefill?.scheduleEndAt) {
      setDurationMode('timed');
      setScheduleDate(toLocalDateInput(prefill.scheduleStartAt));
      setScheduleStartTime(toLocalTimeInput(prefill.scheduleStartAt));
      setScheduleEndTime(toLocalTimeInput(prefill.scheduleEndAt));
    } else {
      setScheduleDate(defaults.date);
      setScheduleStartTime(defaults.startTime);
      setScheduleEndTime(defaults.endTime);
      const initialRel =
        prefill?.watchDurationMin !== undefined
          ? prefill.watchDurationMin
          : preferences.defaultWatchDurationMin;
      if (initialRel && initialRel > 0) {
        applyRelativeMinutes(initialRel);
      } else {
        setDurationMode('timed');
      }
    }

    setStakeStr(String(prefill?.stake ?? preferences.defaultStake));
    setNtfyTopic(prefill?.ntfyTopic ?? preferences.ntfyTopic);
    setBookmakerUrl(prefill?.bookmakerUrl ?? preferences.defaultBookmakerUrl);
    setExchangeOnly(prefill?.exchangeOnly ?? true);
    setRepeatAlerts(prefill?.repeatAlerts ?? 3);

    setBatchRows([
      {
        ...createEmptyRow('1.30'),
        matchLabel: 'India vs Australia',
        team: 'India',
        sportKey: 'auto_cricket',
      },
      {
        ...createEmptyRow('1.30'),
        matchLabel: 'England vs South Africa',
        team: 'England',
        sportKey: 'auto_cricket',
      },
    ]);
  }, [open, initialMode, editingAlarm, prefill, preferences]);

  if (!open) return null;

  const parsedTarget = Number(targetOddsStr);
  const parsedStake = Number(stakeStr);
  const validTarget = Number.isFinite(parsedTarget) && parsedTarget >= 1.01 && parsedTarget <= 1000;
  const calc = calculateBetOutcome(
    Number.isFinite(parsedStake) ? parsedStake : 0,
    validTarget ? parsedTarget : 1.3,
    side
  );

  const validateBookmakerUrl = (): boolean => {
    if (!bookmakerUrl.trim()) return true;
    try {
      const u = new URL(bookmakerUrl.trim());
      if (u.protocol !== 'https:') {
        setError('Quick-bet link must start with https://');
        return false;
      }
      return true;
    } catch {
      setError('Quick-bet link is not a valid URL.');
      return false;
    }
  };

  const computedIntervalSec = Math.round(
    (Number(intervalValueStr) || 0) * (intervalUnit === 'min' ? 60 : 1)
  );
  const validInterval =
    Number.isFinite(computedIntervalSec) && computedIntervalSec >= 1 && computedIntervalSec <= 86400;

  const timedWindow =
    durationMode === 'timed'
      ? computeScheduleTimestamps(scheduleDate, scheduleStartTime, scheduleEndTime)
      : null;

  const timedDurationMin = timedWindow
    ? Math.max(1, Math.round((timedWindow.endAt - timedWindow.startAt) / 60000))
    : null;

  const computedRelativeDurationMin =
    durationMode === 'relative'
      ? Math.round((Number(durationValueStr) || 0) * (durationUnit === 'hr' ? 60 : 1))
      : null;

  const validTimedWindow =
    durationMode !== 'timed' ||
    (timedWindow !== null &&
      timedWindow.endAt > Date.now() &&
      timedWindow.endAt - timedWindow.startAt >= 60_000);

  const validRelativeDuration =
    durationMode !== 'relative' ||
    (computedRelativeDurationMin !== null &&
      Number.isFinite(computedRelativeDurationMin) &&
      computedRelativeDurationMin >= 1 &&
      computedRelativeDurationMin <= 1440);

  const validDuration = validTimedWindow && validRelativeDuration;

  const resolvedDurationMin =
    durationMode === 'timed'
      ? timedDurationMin
      : durationMode === 'relative'
        ? computedRelativeDurationMin
        : null;

  const resolvedScheduleStartAt =
    durationMode === 'timed' && timedWindow ? timedWindow.startAt : null;
  const resolvedScheduleEndAt = durationMode === 'timed' && timedWindow ? timedWindow.endAt : null;

  const estimatedChecks =
    validInterval && validDuration && resolvedDurationMin !== null
      ? Math.max(1, Math.floor((resolvedDurationMin * 60) / computedIntervalSec))
      : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!validateBookmakerUrl()) return;

    if (!validInterval) {
      setError('Check interval must be between 1 second and 24 hours.');
      return;
    }
    if (durationMode === 'timed') {
      if (!timedWindow) {
        setError('Pick a valid date, start time, and end time.');
        return;
      }
      if (timedWindow.endAt <= Date.now()) {
        setError('Scheduled end time must be in the future.');
        return;
      }
    } else if (!validRelativeDuration) {
      setError('Watch duration must be between 1 minute and 24 hours (or Unlimited).');
      return;
    }

    if (mode === 'batch' && !editingAlarm) {
      const validRows = batchRows.filter((r) => r.team.trim().length > 0);
      if (validRows.length === 0) {
        setError('Enter at least one favorite team to watch.');
        return;
      }

      const payload: AlarmFormValues[] = [];
      for (const row of validRows) {
        const target = Number(row.targetOddsStr);
        if (!Number.isFinite(target) || target < 1.01 || target > 1000) {
          setError(`Target odds for "${row.team}" must be between 1.01 and 1000.`);
          return;
        }
        payload.push({
          team: row.team.trim(),
          matchLabel: row.matchLabel.trim() || undefined,
          sportKey: row.sportKey,
          targetOdds: Number(target.toFixed(2)),
          side: row.side,
          direction,
          pollIntervalSec: computedIntervalSec,
          watchDurationMin: resolvedDurationMin,
          scheduleStartAt: resolvedScheduleStartAt,
          scheduleEndAt: resolvedScheduleEndAt,
          stake: Number.isFinite(parsedStake) && parsedStake >= 0 ? parsedStake : 0,
          ntfyTopic: ntfyTopic.trim(),
          bookmakerUrl: bookmakerUrl.trim(),
          exchangeOnly,
          repeatAlerts,
        });
      }

      setSaving(true);
      try {
        await onSaveBatch(payload);
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to arm alarms');
      } finally {
        setSaving(false);
      }
      return;
    }

    const cleanTeam = team.trim();
    if (!cleanTeam) {
      setError('Enter your favorite team name (e.g., India, Australia, Arsenal).');
      return;
    }
    if (!validTarget) {
      setError('Target decimal odds must be between 1.01 and 1000.');
      return;
    }

    setSaving(true);
    try {
      await onSave(
        {
          team: cleanTeam,
          matchLabel: matchLabel.trim() || undefined,
          eventId: prefill?.eventId,
          sportKey,
          targetOdds: Number(parsedTarget.toFixed(2)),
          side,
          direction,
          pollIntervalSec: computedIntervalSec,
          watchDurationMin: resolvedDurationMin,
          scheduleStartAt: resolvedScheduleStartAt,
          scheduleEndAt: resolvedScheduleEndAt,
          stake: Number.isFinite(parsedStake) && parsedStake >= 0 ? parsedStake : 0,
          ntfyTopic: ntfyTopic.trim(),
          bookmakerUrl: bookmakerUrl.trim(),
          exchangeOnly,
          repeatAlerts,
        },
        editingAlarm?.id
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save alarm');
    } finally {
      setSaving(false);
    }
  };

  const updateBatchRow = (rowId: string, patch: Partial<BatchMatchRow>) => {
    setBatchRows((prev) => prev.map((r) => (r.rowId === rowId ? { ...r, ...patch } : r)));
  };

  const addPresetToBatch = (preset: (typeof QUICK_MATCH_PRESETS)[number]) => {
    setBatchRows((prev) => [
      ...prev,
      {
        rowId: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        matchLabel: preset.matchLabel,
        team: preset.team,
        sportKey: preset.sportKey,
        targetOddsStr: preset.target,
        side: 'back',
      },
    ]);
  };

  const validBatchCount = batchRows.filter((r) => r.team.trim().length > 0).length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="alarm-modal-title"
    >
      <div
        className={`w-full ${
          mode === 'batch' ? 'max-w-3xl' : 'max-w-xl'
        } rounded-xl border border-slate-800 bg-[#121826] shadow-2xl my-8 transition-all`}
      >
        <div className="flex items-center justify-between gap-4 px-6 py-4 border-b border-slate-800">
          <div>
            <h2 id="alarm-modal-title" className="text-lg font-semibold text-white">
              {editingAlarm
                ? 'Edit Odds Alarm'
                : mode === 'batch'
                  ? 'Watch Multiple Matches Simultaneously'
                  : 'New Odds Alarm'}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {mode === 'batch'
                ? 'Pick different matches and a favorite team for each — all alarms poll in parallel.'
                : 'Ring browser siren and phone push the instant your target odds hit.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-800 hover:text-white transition-colors shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode switcher when creating new alarms */}
        {!editingAlarm && (
          <div className="px-6 pt-4">
            <div className="inline-flex items-center gap-1 rounded-lg bg-[#0B0F17] p-1 border border-slate-800">
              <button
                type="button"
                onClick={() => setMode('single')}
                className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  mode === 'single' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Single Match
              </button>
              <button
                type="button"
                onClick={() => setMode('batch')}
                className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                  mode === 'batch' ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Multiple Matches Simultaneously
              </button>
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-sm text-rose-200">
              {error}
            </div>
          )}

          {mode === 'batch' && !editingAlarm ? (
            <div className="space-y-4">
              {/* Quick-add match presets */}
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-slate-400">Quick add match:</span>
                {QUICK_MATCH_PRESETS.map((preset) => (
                  <button
                    key={preset.matchLabel}
                    type="button"
                    onClick={() => addPresetToBatch(preset)}
                    className="rounded-md border border-slate-800 bg-[#0B0F17] px-2.5 py-1 text-xs text-slate-300 hover:border-emerald-500/40 hover:text-emerald-300 transition-colors whitespace-nowrap"
                  >
                    + {preset.matchLabel} ({preset.team})
                  </button>
                ))}
              </div>

              {/* Multi-match editable rows */}
              <div className="space-y-2.5 max-h-[300px] overflow-y-auto pr-1">
                {batchRows.map((row, idx) => (
                  <div
                    key={row.rowId}
                    className="grid grid-cols-1 md:grid-cols-12 gap-2.5 rounded-lg border border-slate-800 bg-[#0B0F17] p-3 items-end"
                  >
                    <div className="md:col-span-3">
                      <label className="block text-[11px] text-slate-400 mb-1">
                        Match #{idx + 1} (optional)
                      </label>
                      <input
                        type="text"
                        value={row.matchLabel}
                        onChange={(e) => updateBatchRow(row.rowId, { matchLabel: e.target.value })}
                        placeholder="e.g. India vs Australia"
                        className="w-full rounded-md border border-slate-700 bg-[#121826] px-2.5 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>

                    <div className="md:col-span-3">
                      <label className="block text-[11px] text-slate-400 mb-1">
                        Favorite Team
                      </label>
                      <input
                        type="text"
                        value={row.team}
                        onChange={(e) => updateBatchRow(row.rowId, { team: e.target.value })}
                        placeholder="e.g. India"
                        className="w-full rounded-md border border-slate-700 bg-[#121826] px-2.5 py-1.5 text-xs font-medium text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>

                    <div className="md:col-span-3">
                      <label className="block text-[11px] text-slate-400 mb-1">Competition</label>
                      <select
                        value={row.sportKey}
                        onChange={(e) => updateBatchRow(row.rowId, { sportKey: e.target.value })}
                        className="w-full rounded-md border border-slate-700 bg-[#121826] px-2 py-1.5 text-xs text-white focus:border-emerald-500 focus:outline-none"
                      >
                        {SPORT_OPTIONS.map((opt) => (
                          <option key={opt.key} value={opt.key}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="md:col-span-2 flex gap-1.5">
                      <div className="flex-1">
                        <label className="block text-[11px] text-slate-400 mb-1">Target</label>
                        <input
                          type="number"
                          step="0.01"
                          min="1.01"
                          max="1000"
                          value={row.targetOddsStr}
                          onChange={(e) =>
                            updateBatchRow(row.rowId, { targetOddsStr: e.target.value })
                          }
                          className="w-full rounded-md border border-slate-700 bg-[#121826] px-2 py-1.5 font-mono text-xs font-semibold text-emerald-400 tabular-nums focus:border-emerald-500 focus:outline-none"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">Side</label>
                        <button
                          type="button"
                          onClick={() =>
                            updateBatchRow(row.rowId, {
                              side: row.side === 'back' ? 'lay' : 'back',
                            })
                          }
                          className={`rounded-md border px-2 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                            row.side === 'back'
                              ? 'border-sky-500/40 bg-sky-500/15 text-sky-300'
                              : 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                          }`}
                        >
                          {row.side === 'back' ? 'Back' : 'Lay'}
                        </button>
                      </div>
                    </div>

                    <div className="md:col-span-1 flex justify-end">
                      <button
                        type="button"
                        onClick={() =>
                          setBatchRows((prev) =>
                            prev.length > 1 ? prev.filter((r) => r.rowId !== row.rowId) : prev
                          )
                        }
                        disabled={batchRows.length <= 1}
                        aria-label="Remove match row"
                        className="flex h-8 w-8 items-center justify-center rounded-md border border-slate-800 text-slate-400 hover:text-rose-300 hover:border-rose-500/40 disabled:opacity-30 transition-colors"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <button
                type="button"
                onClick={() => setBatchRows((prev) => [...prev, createEmptyRow('1.30')])}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Another Match
              </button>
            </div>
          ) : (
            <>
              {/* Single Mode: Team Name & Match Label */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="alarm-team" className="block text-sm font-medium text-slate-200 mb-1.5">
                    Favorite Team
                  </label>
                  <input
                    id="alarm-team"
                    type="text"
                    value={team}
                    onChange={(e) => setTeam(e.target.value)}
                    placeholder="e.g. India, Mumbai Indians"
                    autoFocus
                    className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  />
                </div>
                <div>
                  <label htmlFor="alarm-match" className="block text-sm font-medium text-slate-200 mb-1.5">
                    Specific Match (optional)
                  </label>
                  <input
                    id="alarm-match"
                    type="text"
                    value={matchLabel}
                    onChange={(e) => setMatchLabel(e.target.value)}
                    placeholder="e.g. India vs Australia"
                    className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5 -mt-2">
                {POPULAR_TEAMS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setTeam(preset)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                      team.toLowerCase() === preset.toLowerCase()
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                        : 'bg-[#0B0F17] text-slate-400 border border-slate-800 hover:text-slate-200 hover:border-slate-700'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>

              {/* Target Odds & Market Side */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="alarm-target" className="block text-sm font-medium text-slate-200 mb-1.5">
                    Target Decimal Odds
                  </label>
                  <div className="relative">
                    <input
                      id="alarm-target"
                      type="number"
                      step="0.01"
                      min="1.01"
                      max="1000"
                      value={targetOddsStr}
                      onChange={(e) => setTargetOddsStr(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2.5 font-mono text-base font-semibold text-emerald-400 tabular-nums focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                    />
                    {validTarget && (
                      <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 font-mono text-xs text-slate-400 tabular-nums">
                        {impliedProbability(parsedTarget)}
                      </span>
                    )}
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {TARGET_PRESETS.map((val) => (
                      <button
                        key={val}
                        type="button"
                        onClick={() => setTargetOddsStr(val.toFixed(2))}
                        className={`rounded-md px-2 py-1 font-mono text-xs tabular-nums transition-colors ${
                          Math.abs(parsedTarget - val) < 0.001
                            ? 'bg-emerald-500 text-slate-950 font-semibold'
                            : 'bg-[#0B0F17] text-slate-400 border border-slate-800 hover:text-white'
                        }`}
                      >
                        {val.toFixed(2)}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <span className="block text-sm font-medium text-slate-200 mb-1.5">Market Side</span>
                  <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#0B0F17] p-1 border border-slate-800">
                    <button
                      type="button"
                      onClick={() => setSide('back')}
                      className={`rounded-md py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                        side === 'back'
                          ? 'bg-sky-500/20 text-sky-300 border border-sky-500/40'
                          : 'text-slate-400 hover:text-slate-200 border border-transparent'
                      }`}
                    >
                      Back (Win)
                    </button>
                    <button
                      type="button"
                      onClick={() => setSide('lay')}
                      className={`rounded-md py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                        side === 'lay'
                          ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                          : 'text-slate-400 hover:text-slate-200 border border-transparent'
                      }`}
                    >
                      Lay (Against)
                    </button>
                  </div>
                  <p className="mt-2 text-xs text-slate-400">
                    {side === 'back'
                      ? 'Tracks highest available Back odds on exchange.'
                      : 'Tracks lowest available Lay odds on Betfair Exchange.'}
                  </p>
                </div>
              </div>

              {/* Competition & Trigger Condition */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="alarm-sport" className="block text-sm font-medium text-slate-200 mb-1.5">
                    Competition / League
                  </label>
                  <select
                    id="alarm-sport"
                    value={sportKey}
                    onChange={(e) => setSportKey(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2.5 text-sm text-white focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  >
                    {SPORT_OPTIONS.map((opt) => (
                      <option key={opt.key} value={opt.key}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="alarm-dir" className="block text-sm font-medium text-slate-200 mb-1.5">
                    Trigger Condition
                  </label>
                  <select
                    id="alarm-dir"
                    value={direction}
                    onChange={(e) => setDirection(e.target.value as TriggerDirection)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2.5 text-sm text-white focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  >
                    <option value="auto">Auto-detect from first live price</option>
                    <option value="down">Drops to or below target (≤)</option>
                    <option value="up">Rises to or above target (≥)</option>
                  </select>
                </div>
              </div>
            </>
          )}

          {/* Custom Check Interval & Timed Checking Duration */}
          <div className="space-y-4 pt-3 border-t border-slate-800">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-4">
              <div className="sm:col-span-5">
                <label htmlFor="alarm-interval" className="block text-sm font-medium text-slate-200 mb-1.5">
                  Custom Check Interval
                </label>
                <div className="flex gap-1.5">
                  <input
                    id="alarm-interval"
                    type="number"
                    min={1}
                    max={intervalUnit === 'sec' ? 86400 : 1440}
                    step="1"
                    value={intervalValueStr}
                    onChange={(e) => setIntervalValueStr(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 font-mono text-sm font-semibold text-white tabular-nums focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  />
                  <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#0B0F17] p-1 border border-slate-800 shrink-0">
                    <button
                      type="button"
                      onClick={() => setIntervalUnit('sec')}
                      className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                        intervalUnit === 'sec'
                          ? 'bg-slate-800 text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Sec
                    </button>
                    <button
                      type="button"
                      onClick={() => setIntervalUnit('min')}
                      className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                        intervalUnit === 'min'
                          ? 'bg-slate-800 text-white'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Min
                    </button>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {INTERVAL_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => applyIntervalSeconds(preset.seconds)}
                      className={`rounded-md px-2 py-1 font-mono text-xs tabular-nums transition-colors ${
                        computedIntervalSec === preset.seconds
                          ? 'bg-emerald-500 text-slate-950 font-semibold'
                          : 'bg-[#0B0F17] text-slate-400 border border-slate-800 hover:text-white'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="sm:col-span-7">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <span className="text-sm font-medium text-slate-200">Checking Duration</span>
                  <div className="inline-flex items-center gap-0.5 rounded-lg bg-[#0B0F17] p-0.5 border border-slate-800">
                    {(
                      [
                        { id: 'timed', label: 'Timed' },
                        { id: 'relative', label: 'Relative' },
                        { id: 'unlimited', label: 'Unlimited' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setDurationMode(opt.id)}
                        className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                          durationMode === opt.id
                            ? 'bg-slate-800 text-white'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {durationMode === 'timed' ? (
                  <div className="space-y-2">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <div>
                        <label
                          htmlFor="alarm-sched-date"
                          className="block text-[11px] text-slate-400 mb-1"
                        >
                          Date
                        </label>
                        <input
                          id="alarm-sched-date"
                          type="date"
                          value={scheduleDate}
                          onChange={(e) => setScheduleDate(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-2.5 py-2 font-mono text-xs text-white tabular-nums focus:border-emerald-500 focus:outline-none [color-scheme:dark]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="alarm-sched-start"
                          className="block text-[11px] text-slate-400 mb-1"
                        >
                          From
                        </label>
                        <input
                          id="alarm-sched-start"
                          type="time"
                          value={scheduleStartTime}
                          onChange={(e) => setScheduleStartTime(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-2.5 py-2 font-mono text-xs text-white tabular-nums focus:border-emerald-500 focus:outline-none [color-scheme:dark]"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="alarm-sched-end"
                          className="block text-[11px] text-slate-400 mb-1"
                        >
                          To{timedWindow?.spansNextDay ? ' (+1 day)' : ''}
                        </label>
                        <input
                          id="alarm-sched-end"
                          type="time"
                          value={scheduleEndTime}
                          onChange={(e) => setScheduleEndTime(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-2.5 py-2 font-mono text-xs text-white tabular-nums focus:border-emerald-500 focus:outline-none [color-scheme:dark]"
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] text-slate-400">Span:</span>
                      {TIMED_SPAN_BUMPS.map((bump) => (
                        <button
                          key={bump.label}
                          type="button"
                          onClick={() => bumpTimedEndByMinutes(bump.minutes)}
                          className={`rounded-md px-2 py-1 font-mono text-xs tabular-nums transition-colors ${
                            timedDurationMin === bump.minutes
                              ? 'bg-emerald-500 text-slate-950 font-semibold'
                              : 'bg-[#0B0F17] text-slate-400 border border-slate-800 hover:text-white'
                          }`}
                        >
                          {bump.label}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : durationMode === 'relative' ? (
                  <div>
                    <div className="flex gap-1.5">
                      <input
                        id="alarm-duration"
                        type="number"
                        min="1"
                        max={durationUnit === 'hr' ? 24 : 1440}
                        step="1"
                        value={durationValueStr}
                        onChange={(e) => setDurationValueStr(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 font-mono text-sm font-semibold text-white tabular-nums focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                      />
                      <div className="grid grid-cols-2 gap-1 rounded-lg bg-[#0B0F17] p-1 border border-slate-800 shrink-0">
                        <button
                          type="button"
                          onClick={() => setDurationUnit('min')}
                          className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                            durationUnit === 'min'
                              ? 'bg-slate-800 text-white'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          Min
                        </button>
                        <button
                          type="button"
                          onClick={() => setDurationUnit('hr')}
                          className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                            durationUnit === 'hr'
                              ? 'bg-slate-800 text-white'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          Hrs
                        </button>
                      </div>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {DURATION_PRESETS.map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => applyRelativeMinutes(preset.minutes)}
                          className={`rounded-md px-2 py-1 font-mono text-xs tabular-nums transition-colors ${
                            computedRelativeDurationMin === preset.minutes
                              ? 'bg-emerald-500 text-slate-950 font-semibold'
                              : 'bg-[#0B0F17] text-slate-400 border border-slate-800 hover:text-white'
                          }`}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="rounded-lg border border-slate-800 bg-[#0B0F17] px-3.5 py-2.5 text-xs text-slate-300">
                    Unlimited — starts immediately and checks until target odds hit.
                  </div>
                )}
              </div>
            </div>

            {validInterval && validDuration && (
              <p className="font-mono text-xs text-slate-400 tabular-nums">
                {durationMode === 'timed' && timedWindow
                  ? `${formatScheduleWindow(timedWindow.startAt, timedWindow.endAt)} · ~${(estimatedChecks ?? 1).toLocaleString()} checks every ${formatInterval(computedIntervalSec)} (auto-starts & stops).`
                  : durationMode === 'relative' && estimatedChecks !== null
                    ? `Checks every ${formatInterval(computedIntervalSec)} for ${formatDurationLabel(resolvedDurationMin)} (~${estimatedChecks.toLocaleString()} checks, then stops automatically).`
                    : `Checks every ${formatInterval(computedIntervalSec)} until target odds are reached.`}
              </p>
            )}
          </div>

          {/* Shared Stake */}
          <div className="pt-2 border-t border-slate-800">
            <label htmlFor="alarm-stake" className="block text-sm font-medium text-slate-200 mb-1.5">
              Planned Stake ({CURRENCY_SYMBOLS[preferences.currency]})
            </label>
            <input
              id="alarm-stake"
              type="number"
              min="0"
              step="10"
              value={stakeStr}
              onChange={(e) => setStakeStr(e.target.value)}
              className="w-full sm:max-w-xs rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2.5 font-mono text-sm text-white tabular-nums focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
            />
            {mode === 'single' && validTarget && parsedStake > 0 && (
              <p className="mt-1.5 font-mono text-xs text-slate-400 tabular-nums">
                {side === 'lay'
                  ? `Win ${formatMoney(calc.profit, preferences.currency)} · Liability ${formatMoney(calc.liability, preferences.currency)}`
                  : `Est. profit ${formatMoney(calc.profit, preferences.currency)} · Return ${formatMoney(calc.payout, preferences.currency)}`}
              </p>
            )}
          </div>

          {/* Exchange source & Optional overrides */}
          <div className="space-y-3">
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <div>
                <span className="text-sm font-medium text-slate-200">Betfair Exchange Only</span>
                <p className="text-xs text-slate-400">
                  Matches in the same league share a single API credit per poll cycle.
                </p>
              </div>
              <input
                type="checkbox"
                checked={exchangeOnly}
                onChange={(e) => setExchangeOnly(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-[#0B0F17] accent-emerald-500"
              />
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
              <div>
                <label htmlFor="alarm-topic" className="block text-xs font-medium text-slate-300 mb-1">
                  ntfy.sh Phone Topic (optional)
                </label>
                <input
                  id="alarm-topic"
                  type="text"
                  value={ntfyTopic}
                  onChange={(e) => setNtfyTopic(e.target.value)}
                  placeholder="my-secret-topic-123"
                  className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 font-mono text-xs text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="alarm-url" className="block text-xs font-medium text-slate-300 mb-1">
                  Quick-Bet Exchange URL (https://)
                </label>
                <input
                  id="alarm-url"
                  type="url"
                  value={bookmakerUrl}
                  onChange={(e) => setBookmakerUrl(e.target.value)}
                  placeholder="https://www.betfair.com/exchange/plus/cricket"
                  className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-xs text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* Actions */}
          <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 px-4 py-2 text-sm font-medium text-slate-300 hover:bg-slate-800 hover:text-white transition-colors whitespace-nowrap"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-emerald-500 px-5 py-2 text-sm font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
            >
              {saving
                ? 'Arming...'
                : editingAlarm
                  ? 'Save Changes'
                  : mode === 'batch'
                    ? `Arm ${validBatchCount} ${validBatchCount === 1 ? 'Match' : 'Matches'} Simultaneously`
                    : 'Start Watching'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
