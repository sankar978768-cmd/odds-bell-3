import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bell,
  BellRing,
  Clock,
  KeyRound,
  Layers,
  Menu,
  Pause,
  Pencil,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import { AlarmModal, type AlarmFormValues } from './components/AlarmModal';
import { EnvSecretsView } from './components/EnvSecretsView';
import { HistoryView } from './components/HistoryView';
import { LiveMarketsView, type SelectedMarketPick } from './components/LiveMarketsView';
import { PhoneAudioView } from './components/PhoneAudioView';
import { Sparkline } from './components/Sparkline';
import { TriggeredBanner } from './components/TriggeredBanner';
import type {
  AlertLogEntry,
  MarketSide,
  OddsAlarm,
  ServerStatus,
  UserPreferences,
} from './types';
import {
  apiAcknowledgeAlarm,
  apiBulkStatus,
  apiCheckAlarm,
  apiCheckAllAlarms,
  apiClearHistory,
  apiCreateAlarm,
  apiCreateAlarmsBatch,
  apiDeleteAlarm,
  apiDrillHit,
  apiGetAlarms,
  apiGetHistory,
  apiGetStatus,
  apiResendNtfy,
  apiSyncAlarms,
  apiUpdateAlarm,
  pullNativeBackgroundUpdates,
  syncBackgroundAlarmService,
  tickStandaloneScheduler,
} from './utils/apiClient';
import { audioAlarm } from './utils/audioAlarm';
import {
  getNativeBackgroundStatus,
  requestBatteryOptimizationExemption,
  stopNativeAlarmSound,
  type NativeBackgroundStatus,
} from './utils/nativeBackground';
import {
  ensureAndroidNotificationChannel,
  getNotificationPermissionStatus,
  isNativeApp,
  requestNotificationPermission,
  sendSystemNotification,
  type NotificationPermissionState,
} from './utils/notifications';
import {
  calculateBetOutcome,
  computeScheduleTimestamps,
  formatCountdown,
  formatDurationRemaining,
  formatInterval,
  formatMoney,
  formatOdds,
  formatRelativeTime,
  formatScheduleWindow,
  formatStartsIn,
  impliedProbability,
  toLocalDateInput,
  toLocalTimeInput,
} from './utils/format';

type NavTab = 'watchlist' | 'markets' | 'history' | 'settings' | 'env';
type StatusFilter = 'all' | 'scheduled' | 'watching' | 'triggered' | 'paused' | 'expired';

const PREFS_STORAGE_KEY = 'oddsbell_prefs_v1';
const ALARMS_STORAGE_KEY = 'oddsbell_alarms_v1';
const WATCHLIST_AUTO_REFRESH_KEY = 'oddsbell_watchlist_autorefresh_sec_v1';
const WATCH_AUTO_REFRESH_PRESETS = [1, 2, 3, 5, 10, 30] as const;

function loadSavedWatchAutoRefreshSec(): number {
  try {
    const raw = Number(localStorage.getItem(WATCHLIST_AUTO_REFRESH_KEY) || '0');
    if (Number.isFinite(raw) && raw >= 1 && raw <= 3600) {
      return Math.round(raw);
    }
    return 0;
  } catch {
    return 0;
  }
}

const DEFAULT_PREFERENCES: UserPreferences = {
  ntfyTopic: '',
  soundPreset: 'exchange_bell',
  soundEnabled: true,
  browserNotificationsEnabled: false,
  currency: 'INR',
  defaultStake: 1000,
  defaultBookmakerUrl: 'https://www.betfair.com/exchange/plus/cricket',
  defaultPollIntervalSec: 300,
  defaultWatchDurationMin: null,
};

function loadPreferences(): UserPreferences {
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_PREFERENCES;
    return { ...DEFAULT_PREFERENCES, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

function loadSavedAlarms(): OddsAlarm[] {
  try {
    const raw = localStorage.getItem(ALARMS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('watchlist');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [preferences, setPreferences] = useState<UserPreferences>(loadPreferences);
  const [alarms, setAlarms] = useState<OddsAlarm[]>([]);
  const [history, setHistory] = useState<AlertLogEntry[]>([]);
  const [status, setStatus] = useState<ServerStatus | null>(null);
  const [loadingInitial, setLoadingInitial] = useState(true);

  // Quick-arm inline form state
  const [quickMatch, setQuickMatch] = useState('');
  const [quickTeam, setQuickTeam] = useState('India');
  const [quickTarget, setQuickTarget] = useState('1.30');
  const [quickSide, setQuickSide] = useState<MarketSide>('back');
  const [quickIntervalSec, setQuickIntervalSec] = useState(() =>
    String(loadPreferences().defaultPollIntervalSec || 60)
  );
  const [quickDate, setQuickDate] = useState('');
  const [quickStartTime, setQuickStartTime] = useState('');
  const [quickEndTime, setQuickEndTime] = useState('');
  const [quickSubmitting, setQuickSubmitting] = useState(false);

  // Watchlist search & status filter
  const [watchSearch, setWatchSearch] = useState('');
  const [watchFilter, setWatchFilter] = useState<StatusFilter>('all');

  // Modal & active actions
  const [modalOpen, setModalOpen] = useState(false);
  const [modalInitialMode, setModalInitialMode] = useState<'single' | 'batch'>('single');
  const [editingAlarm, setEditingAlarm] = useState<OddsAlarm | null>(null);
  const [modalPrefill, setModalPrefill] = useState<Partial<AlarmFormValues> | null>(null);

  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [checkingAll, setCheckingAll] = useState(false);
  const [sendingPushId, setSendingPushId] = useState<string | null>(null);
  const [drillingIds, setDrillingIds] = useState<Set<string>>(() => new Set());
  const [drillStepPrice, setDrillStepPrice] = useState<Record<string, number>>({});
  const [isSoundPlaying, setIsSoundPlaying] = useState(false);
  const [nativeNotifPerm, setNativeNotifPerm] = useState<NotificationPermissionState>('granted');
  const [nativeBgStatus, setNativeBgStatus] = useState<NativeBackgroundStatus>({
    available: false,
    running: false,
    ringing: false,
    activeCount: 0,
    ignoringBatteryOptimizations: true,
  });
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);
  const [watchAutoRefreshSec, setWatchAutoRefreshSec] = useState<number>(
    loadSavedWatchAutoRefreshSec
  );
  const [watchCustomRefreshMode, setWatchCustomRefreshMode] = useState<boolean>(() => {
    const saved = loadSavedWatchAutoRefreshSec();
    return saved > 0 && !(WATCH_AUTO_REFRESH_PRESETS as readonly number[]).includes(saved);
  });
  const [watchCustomRefreshInput, setWatchCustomRefreshInput] = useState<string>(() => {
    const saved = loadSavedWatchAutoRefreshSec();
    return saved > 0 ? String(saved) : '1';
  });
  const [autoRefreshingWatchlist, setAutoRefreshingWatchlist] = useState(false);
  const [, setTickNow] = useState(0);

  const notifiedTriggeredIdsRef = useRef<Set<string>>(new Set());
  const drillTimersByAlarmRef = useRef<Map<string, number[]>>(new Map());
  const snapshotInFlightRef = useRef(false);
  const autoCheckInFlightRef = useRef(false);

  const showToast = useCallback((text: string, tone: 'ok' | 'err' = 'ok') => {
    setToast({ text, tone });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 3600);
  }, []);

  const updatePreferences = useCallback((patch: Partial<UserPreferences>) => {
    setPreferences((prev) => {
      const next = { ...prev, ...patch };
      try {
        localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Storage quota ignored
      }
      if ('soundEnabled' in patch || 'ntfyTopic' in patch) {
        void syncBackgroundAlarmService();
      }
      return next;
    });
  }, []);

  const persistAlarmsLocal = useCallback((list: OddsAlarm[]) => {
    try {
      localStorage.setItem(ALARMS_STORAGE_KEY, JSON.stringify(list));
    } catch {
      // Storage quota ignored
    }
  }, []);

  const handleTriggeredSideEffects = useCallback(
    (updatedList: OddsAlarm[]) => {
      const triggeredList = updatedList.filter((a) => a.status === 'triggered');

      const newlyTriggered: OddsAlarm[] = [];
      for (const a of triggeredList) {
        const key = `${a.id}:${a.triggeredAt}`;
        if (!notifiedTriggeredIdsRef.current.has(key)) {
          notifiedTriggeredIdsRef.current.add(key);
          newlyTriggered.push(a);
        }
      }

      if (newlyTriggered.length > 0) {
        if (preferences.soundEnabled) {
          audioAlarm.startLoop(preferences.soundPreset);
          setIsSoundPlaying(true);
        }

        for (const hit of newlyTriggered) {
          const hitPrice = hit.triggeredPrice ?? hit.targetOdds;
          void sendSystemNotification({
            title: `${hit.team} hit ${hitPrice.toFixed(2)}!`,
            body: `${hit.matchLabel ? `${hit.matchLabel} · ` : ''}Target ${hit.targetOdds.toFixed(2)} (${hit.side.toUpperCase()}) reached.`,
          });
        }
      }

      if (triggeredList.length === 0 && (isSoundPlaying || nativeBgStatus.ringing)) {
        audioAlarm.stopLoop();
        void stopNativeAlarmSound();
        setIsSoundPlaying(false);
        setNativeBgStatus((prev) => ({ ...prev, ringing: false }));
      }
    },
    [preferences.soundEnabled, preferences.soundPreset, isSoundPlaying, nativeBgStatus.ringing]
  );

  const fetchServerSnapshot = useCallback(async () => {
    if (snapshotInFlightRef.current) return;
    snapshotInFlightRef.current = true;
    try {
      const [st, list, hist] = await Promise.all([
        apiGetStatus(),
        apiGetAlarms(),
        apiGetHistory(),
      ]);

      setStatus(st);
      if (st.defaultNtfyTopic && !preferences.ntfyTopic) {
        updatePreferences({ ntfyTopic: st.defaultNtfyTopic });
      }

      setAlarms(list);
      persistAlarmsLocal(list);
      handleTriggeredSideEffects(list);
      setHistory(hist);
    } catch {
      // Transient poll hiccup
    } finally {
      snapshotInFlightRef.current = false;
    }
  }, [handleTriggeredSideEffects, persistAlarmsLocal, preferences.ntfyTopic, updatePreferences]);

  const refreshNativeBgStatus = useCallback(async () => {
    if (!isNativeApp()) return;
    const bgStat = await getNativeBackgroundStatus();
    setNativeBgStatus(bgStat);
  }, []);

  useEffect(() => {
    let active = true;
    const init = async () => {
      try {
        if (isNativeApp()) {
          await ensureAndroidNotificationChannel();
          const currentPerm = await getNotificationPermissionStatus();
          if (currentPerm === 'default') {
            const requested = await requestNotificationPermission();
            if (active) setNativeNotifPerm(requested);
            if (requested === 'granted') {
              updatePreferences({ browserNotificationsEnabled: true });
            }
          } else if (active) {
            setNativeNotifPerm(currentPerm);
          }

          await pullNativeBackgroundUpdates();
          const bgStat = await getNativeBackgroundStatus();
          if (active) setNativeBgStatus(bgStat);
        }

        const saved = loadSavedAlarms();
        if (saved.length > 0) {
          await apiSyncAlarms(saved);
        }
        if (active) {
          await fetchServerSnapshot();
          await syncBackgroundAlarmService();
          await refreshNativeBgStatus();
        }
      } finally {
        if (active) setLoadingInitial(false);
      }
    };
    void init();
    return () => {
      active = false;
    };
  }, []);

  const updateWatchAutoRefreshSec = useCallback((nextSec: number, isCustom = false) => {
    const clamped = nextSec <= 0 ? 0 : Math.min(3600, Math.max(1, Math.round(nextSec)));
    setWatchAutoRefreshSec(clamped);
    setWatchCustomRefreshMode(isCustom);
    if (clamped > 0) {
      setWatchCustomRefreshInput(String(clamped));
    }
    try {
      localStorage.setItem(WATCHLIST_AUTO_REFRESH_KEY, String(clamped));
    } catch {
      // Ignore storage quota
    }
  }, []);

  const fastestActivePollSec = useMemo(() => {
    const active = alarms.filter((a) => a.status === 'watching');
    if (active.length === 0) return null;
    return Math.min(...active.map((a) => Math.max(1, a.pollIntervalSec || 300)));
  }, [alarms]);

  const uiSyncIntervalMs =
    fastestActivePollSec !== null
      ? fastestActivePollSec <= 2
        ? 1000
        : fastestActivePollSec <= 5
          ? 2000
          : fastestActivePollSec <= 15
            ? 3000
            : 5000
      : 6000;

  useEffect(() => {
    const id = window.setInterval(async () => {
      await tickStandaloneScheduler();
      await fetchServerSnapshot();
      await refreshNativeBgStatus();
    }, uiSyncIntervalMs);
    return () => clearInterval(id);
  }, [fetchServerSnapshot, refreshNativeBgStatus, uiSyncIntervalMs]);

  useEffect(() => {
    if (watchAutoRefreshSec <= 0) return;
    const hasWatching = alarms.some((a) => a.status === 'watching');
    if (!hasWatching) return;

    const id = window.setInterval(async () => {
      if (autoCheckInFlightRef.current) return;
      autoCheckInFlightRef.current = true;
      setAutoRefreshingWatchlist(true);
      try {
        await apiCheckAllAlarms();
        await fetchServerSnapshot();
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.includes('401') || msg.includes('429')) {
          updateWatchAutoRefreshSec(0, false);
          showToast(msg, 'err');
        }
      } finally {
        autoCheckInFlightRef.current = false;
        setAutoRefreshingWatchlist(false);
      }
    }, watchAutoRefreshSec * 1000);

    return () => clearInterval(id);
  }, [watchAutoRefreshSec, alarms, fetchServerSnapshot, updateWatchAutoRefreshSec, showToast]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const handleResume = () => {
      if (document.visibilityState === 'visible') {
        void (async () => {
          await pullNativeBackgroundUpdates();
          await fetchServerSnapshot();
          await refreshNativeBgStatus();
        })();
      }
    };
    document.addEventListener('visibilitychange', handleResume);
    window.addEventListener('focus', handleResume);
    return () => {
      document.removeEventListener('visibilitychange', handleResume);
      window.removeEventListener('focus', handleResume);
    };
  }, [fetchServerSnapshot, refreshNativeBgStatus]);

  useEffect(() => {
    const id = window.setInterval(() => {
      setTickNow((n) => (n + 1) % 10000);
    }, 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    return () => {
      audioAlarm.stopLoop();
      for (const timers of drillTimersByAlarmRef.current.values()) {
        timers.forEach((t) => clearTimeout(t));
      }
      drillTimersByAlarmRef.current.clear();
    };
  }, []);

  const handleSaveAlarm = async (values: AlarmFormValues, existingId?: string) => {
    audioAlarm.unlock();
    const payload = values as unknown as Record<string, unknown>;
    if (existingId) {
      await apiUpdateAlarm(existingId, payload);
    } else {
      await apiCreateAlarm(payload);
    }

    await fetchServerSnapshot();
    const isFutureScheduled =
      typeof values.scheduleStartAt === 'number' &&
      typeof values.scheduleEndAt === 'number' &&
      values.scheduleStartAt > Date.now();
    showToast(
      existingId
        ? `Updated ${values.team} alarm @ ${values.targetOdds.toFixed(2)}`
        : isFutureScheduled
          ? `Scheduled ${values.team} (${formatScheduleWindow(values.scheduleStartAt, values.scheduleEndAt)})`
          : `Watching ${values.team} for ${values.targetOdds.toFixed(2)} odds`
    );
  };

  const handleSaveBatchAlarms = async (items: AlarmFormValues[]) => {
    audioAlarm.unlock();
    const created = await apiCreateAlarmsBatch(
      items as unknown as Array<Record<string, unknown>>
    );
    await fetchServerSnapshot();
    const count = created.length || items.length;
    showToast(`Armed ${count} ${count === 1 ? 'match' : 'matches'} simultaneously`);
  };

  const handleBatchArmMarketPicks = async (
    picks: SelectedMarketPick[],
    exchangeOnly: boolean,
    timing: {
      pollIntervalSec: number;
      watchDurationMin: number | null;
      scheduleStartAt: number | null;
      scheduleEndAt: number | null;
    }
  ) => {
    const payload: AlarmFormValues[] = picks.map((p) => {
      const target = Number(p.targetOdds);
      return {
        team: p.team,
        matchLabel: p.matchLabel,
        eventId: p.eventId,
        commenceTime: p.commenceTime,
        resolvedSportTitle: p.sportTitle,
        sportKey: p.sportKey,
        targetOdds: Number.isFinite(target) && target >= 1.01 ? Number(target.toFixed(2)) : 1.3,
        side: p.side,
        direction: 'auto',
        pollIntervalSec: timing.pollIntervalSec,
        watchDurationMin: timing.watchDurationMin,
        scheduleStartAt: timing.scheduleStartAt,
        scheduleEndAt: timing.scheduleEndAt,
        stake: preferences.defaultStake,
        ntfyTopic: preferences.ntfyTopic,
        bookmakerUrl: preferences.defaultBookmakerUrl,
        exchangeOnly,
        repeatAlerts: 3,
      };
    });

    await handleSaveBatchAlarms(payload);
    setActiveTab('watchlist');
  };

  const quickTimedWindow = computeScheduleTimestamps(quickDate, quickStartTime, quickEndTime);

  const applyQuickSchedulePreset = (offsetHours: number, durationHours: number) => {
    const start = new Date();
    start.setMinutes(0, 0, 0);
    start.setHours(start.getHours() + offsetHours);
    const end = new Date(start.getTime() + durationHours * 60 * 60 * 1000);
    setQuickDate(toLocalDateInput(start.getTime()));
    setQuickStartTime(toLocalTimeInput(start.getTime()));
    setQuickEndTime(toLocalTimeInput(end.getTime()));
  };

  const handleQuickArm = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetNum = Number(quickTarget);
    const intervalNum = Math.round(Number(quickIntervalSec));

    if (!quickTeam.trim() || !Number.isFinite(targetNum) || targetNum < 1.01) {
      showToast('Enter a team name and decimal odds above 1.01.', 'err');
      return;
    }
    if (!Number.isFinite(intervalNum) || intervalNum < 1 || intervalNum > 86400) {
      showToast('Check interval must be between 1 and 86,400 seconds.', 'err');
      return;
    }

    const hasAnyQuickSched = Boolean(quickDate || quickStartTime || quickEndTime);
    let scheduleStartAt: number | null = null;
    let scheduleEndAt: number | null = null;
    let watchDurationMin: number | null = null;

    if (hasAnyQuickSched) {
      if (!quickTimedWindow) {
        showToast('Set Date, From, and To times for a timed window (or clear all 3).', 'err');
        return;
      }
      if (quickTimedWindow.endAt <= Date.now()) {
        showToast('Scheduled end time must be in the future.', 'err');
        return;
      }
      scheduleStartAt = quickTimedWindow.startAt;
      scheduleEndAt = quickTimedWindow.endAt;
      watchDurationMin = Math.max(
        1,
        Math.round((quickTimedWindow.endAt - quickTimedWindow.startAt) / 60000)
      );
    }

    setQuickSubmitting(true);
    try {
      await handleSaveAlarm({
        team: quickTeam.trim(),
        matchLabel: quickMatch.trim() || undefined,
        sportKey: 'auto_cricket',
        targetOdds: Number(targetNum.toFixed(2)),
        side: quickSide,
        direction: 'auto',
        pollIntervalSec: intervalNum,
        watchDurationMin,
        scheduleStartAt,
        scheduleEndAt,
        stake: preferences.defaultStake,
        ntfyTopic: preferences.ntfyTopic,
        bookmakerUrl: preferences.defaultBookmakerUrl,
        exchangeOnly: true,
        repeatAlerts: 3,
      });
      setQuickMatch('');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to create alarm', 'err');
    } finally {
      setQuickSubmitting(false);
    }
  };

  const handleCheckNow = async (alarmId: string) => {
    audioAlarm.unlock();
    setCheckingId(alarmId);
    try {
      const updated = await apiCheckAlarm(alarmId);
      await fetchServerSnapshot();
      if (updated.lastError) {
        showToast(updated.lastError, 'err');
      } else if (updated.currentPrice !== null) {
        showToast(`${updated.team} live odds: ${updated.currentPrice.toFixed(2)}`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Check failed', 'err');
    } finally {
      setCheckingId(null);
    }
  };

  const handleCheckAll = async () => {
    audioAlarm.unlock();
    setCheckingAll(true);
    try {
      const { checkedCount } = await apiCheckAllAlarms();
      await fetchServerSnapshot();
      showToast(`Checked ${checkedCount} active watchers simultaneously`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Check all failed', 'err');
    } finally {
      setCheckingAll(false);
    }
  };

  const handleBulkStatus = async (targetStatus: 'watching' | 'paused') => {
    try {
      await apiBulkStatus(targetStatus);
      await fetchServerSnapshot();
      showToast(targetStatus === 'paused' ? 'Paused all active watchers' : 'Resumed all watchers');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update watchers', 'err');
    }
  };

  const handleTogglePause = async (alarm: OddsAlarm) => {
    const nextStatus =
      alarm.status === 'watching' || alarm.status === 'scheduled' ? 'paused' : 'watching';
    try {
      await apiUpdateAlarm(alarm.id, { status: nextStatus });
      await fetchServerSnapshot();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update alarm', 'err');
    }
  };

  const handleDeleteAlarm = async (alarmId: string) => {
    try {
      await apiDeleteAlarm(alarmId);
      await fetchServerSnapshot();
      showToast('Alarm removed');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to remove alarm', 'err');
    }
  };

  const handleAcknowledge = async (alarmId: string) => {
    try {
      await apiAcknowledgeAlarm(alarmId);
      await fetchServerSnapshot();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to acknowledge alarm', 'err');
    }
  };

  const handleResendPhone = async (alarmId: string) => {
    setSendingPushId(alarmId);
    try {
      await apiResendNtfy(alarmId, preferences.ntfyTopic);
      showToast('Phone alert sent via ntfy.sh');
      await fetchServerSnapshot();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Phone push failed', 'err');
    } finally {
      setSendingPushId(null);
    }
  };

  // Supports simultaneous drills across multiple different matches independently!
  const handleRunDrill = (alarm: OddsAlarm) => {
    if (drillingIds.has(alarm.id)) return;
    audioAlarm.unlock();

    setDrillingIds((prev) => {
      const next = new Set(prev);
      next.add(alarm.id);
      return next;
    });

    const target = alarm.targetOdds;
    const isUp = alarm.direction === 'up';
    const steps = isUp
      ? [
          Number((target - 0.14).toFixed(2)),
          Number((target - 0.08).toFixed(2)),
          Number((target - 0.03).toFixed(2)),
          target,
        ]
      : [
          Number((target + 0.14).toFixed(2)),
          Number((target + 0.08).toFixed(2)),
          Number((target + 0.03).toFixed(2)),
          target,
        ];

    const existingTimers = drillTimersByAlarmRef.current.get(alarm.id);
    if (existingTimers) {
      existingTimers.forEach((t) => clearTimeout(t));
    }

    const timers: number[] = [];
    steps.forEach((price, idx) => {
      const timer = window.setTimeout(async () => {
        setDrillStepPrice((prev) => ({ ...prev, [alarm.id]: price }));

        if (idx === steps.length - 1) {
          try {
            await apiDrillHit(alarm.id, {
              price,
              sendPhonePush: Boolean(alarm.ntfyTopic || preferences.ntfyTopic),
              ntfyTopic: alarm.ntfyTopic || preferences.ntfyTopic,
            });
            await fetchServerSnapshot();
          } catch (err) {
            showToast(err instanceof Error ? err.message : 'Alarm drill failed', 'err');
          } finally {
            setDrillingIds((prev) => {
              const next = new Set(prev);
              next.delete(alarm.id);
              return next;
            });
            setDrillStepPrice((prev) => {
              const copy = { ...prev };
              delete copy[alarm.id];
              return copy;
            });
            drillTimersByAlarmRef.current.delete(alarm.id);
          }
        }
      }, idx * 950);
      timers.push(timer);
    });
    drillTimersByAlarmRef.current.set(alarm.id, timers);
  };

  const handleClearHistory = async () => {
    try {
      await apiClearHistory();
      setHistory([]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to clear history', 'err');
    }
  };

  const openNewModal = (mode: 'single' | 'batch') => {
    audioAlarm.unlock();
    setEditingAlarm(null);
    setModalPrefill(null);
    setModalInitialMode(mode);
    setModalOpen(true);
  };

  const triggeredAlarms = useMemo(
    () => alarms.filter((a) => a.status === 'triggered'),
    [alarms]
  );

  const watchingCount = useMemo(
    () => alarms.filter((a) => a.status === 'watching').length,
    [alarms]
  );

  const scheduledCount = useMemo(
    () => alarms.filter((a) => a.status === 'scheduled').length,
    [alarms]
  );

  const distinctMatchesCount = useMemo(() => {
    const keys = new Set(
      alarms.map((a) => a.eventId || a.matchLabel || `${a.sportKey}:${a.team.toLowerCase()}`)
    );
    return keys.size;
  }, [alarms]);

  const closestAlarm = useMemo(() => {
    const withPrice = alarms.filter(
      (a) => a.status === 'watching' && a.currentPrice !== null
    );
    if (withPrice.length === 0) return null;
    return withPrice.reduce((best, cur) => {
      const bestDist = Math.abs((best.currentPrice ?? 99) - best.targetOdds);
      const curDist = Math.abs((cur.currentPrice ?? 99) - cur.targetOdds);
      return curDist < bestDist ? cur : best;
    });
  }, [alarms]);

  const filteredAlarms = useMemo(() => {
    const q = watchSearch.trim().toLowerCase();
    return alarms.filter((alarm) => {
      if (watchFilter !== 'all' && alarm.status !== watchFilter) return false;
      if (!q) return true;
      return (
        alarm.team.toLowerCase().includes(q) ||
        (alarm.matchLabel || '').toLowerCase().includes(q) ||
        (alarm.resolvedSportTitle || alarm.sportKey).toLowerCase().includes(q)
      );
    });
  }, [alarms, watchFilter, watchSearch]);

  const navItems: Array<{
    id: NavTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    count?: number;
  }> = [
    { id: 'watchlist', label: 'Watchlist', icon: BellRing, count: alarms.length },
    { id: 'markets', label: 'Live Markets', icon: Radio },
    { id: 'history', label: 'Alert History', icon: Clock, count: history.length },
    { id: 'settings', label: 'Phone & Audio', icon: SlidersHorizontal },
    { id: 'env', label: 'Env & Secrets', icon: KeyRound },
  ];

  const pageMeta: Record<NavTab, { title: string }> = {
    watchlist: { title: 'Odds Watchlist' },
    markets: { title: 'Live Exchange Markets' },
    history: { title: 'Alert History' },
    settings: { title: 'Phone & Audio Setup' },
    env: { title: 'Environment & Secrets' },
  };

  return (
    <div className="min-h-screen bg-[#0B0F17] text-[#F8FAFC] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-[248px] lg:flex-col lg:fixed lg:inset-y-0 border-r border-slate-800/90 bg-[#0E131F]">
        <div className="flex h-16 items-center px-6 border-b border-slate-800/90">
          <button
            type="button"
            onClick={() => setActiveTab('watchlist')}
            className="font-display text-xl font-bold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            OddsBell
          </button>
        </div>

        <nav className="flex-1 px-3 py-5 space-y-1" aria-label="Primary navigation">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center justify-between gap-3 rounded-lg px-3.5 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-slate-800/90 text-white'
                    : 'text-slate-400 hover:bg-slate-800/40 hover:text-slate-200'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon className={`h-4 w-4 ${active ? 'text-emerald-400' : 'text-slate-400'}`} />
                  {item.label}
                </span>
                {typeof item.count === 'number' && item.count > 0 && (
                  <span className="font-mono text-xs text-slate-400 tabular-nums">
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom quick audio & feed summary */}
        <div className="p-4 border-t border-slate-800/90 space-y-3">
          <button
            type="button"
            onClick={() => {
              audioAlarm.unlock();
              updatePreferences({ soundEnabled: !preferences.soundEnabled });
              if (preferences.soundEnabled) {
                audioAlarm.stopLoop();
                setIsSoundPlaying(false);
              }
            }}
            className="w-full flex items-center justify-between rounded-lg border border-slate-800 bg-[#0B0F17] px-3 py-2 text-xs font-medium text-slate-300 hover:border-slate-700 transition-colors"
          >
            <span className="flex items-center gap-2">
              {preferences.soundEnabled ? (
                <Volume2 className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <VolumeX className="h-3.5 w-3.5 text-slate-500" />
              )}
              Siren Sound
            </span>
            <span className={preferences.soundEnabled ? 'text-emerald-400' : 'text-slate-500'}>
              {preferences.soundEnabled ? 'Armed' : 'Muted'}
            </span>
          </button>

          <div className="px-1 text-xs text-slate-400 space-y-1">
            <button
              type="button"
              onClick={() => setActiveTab('env')}
              className="w-full flex items-center justify-between hover:text-white transition-colors"
            >
              <span>Live Feed</span>
              <span
                className={
                  status?.oddsApiConfigured
                    ? 'text-emerald-400 font-medium'
                    : 'text-amber-300 font-medium'
                }
              >
                {status?.oddsApiConfigured ? 'Connected' : 'Enter Key'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('env')}
              className="w-full flex items-center justify-between hover:text-white transition-colors"
            >
              <span>Phone Push</span>
              <span
                className={
                  preferences.ntfyTopic
                    ? 'text-sky-300 font-mono truncate max-w-[110px]'
                    : 'text-slate-500'
                }
              >
                {preferences.ntfyTopic || 'Not set'}
              </span>
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="fixed inset-0 bg-black/70" onClick={() => setMobileMenuOpen(false)} />
          <div className="relative z-10 flex w-64 flex-col bg-[#0E131F] border-r border-slate-800">
            <div className="flex h-16 items-center justify-between px-5 border-b border-slate-800">
              <span className="font-display text-lg font-bold text-white">OddsBell</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close menu"
                className="p-2 text-slate-400 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <nav className="p-3 space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center justify-between rounded-lg px-3.5 py-2.5 text-sm font-medium ${
                      active ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    <span className="flex items-center gap-3">
                      <Icon className="h-4 w-4" />
                      {item.label}
                    </span>
                  </button>
                );
              })}
            </nav>
          </div>
        </div>
      )}

      {/* Main Viewport */}
      <div className="flex-1 lg:pl-[248px] flex flex-col min-w-0">
        {/* Top Bar Contract: 3 clean zones */}
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between gap-8 border-b border-slate-800/90 bg-[#0B0F17]/95 backdrop-blur px-4 sm:px-8">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden flex h-10 w-10 items-center justify-center rounded-lg border border-slate-800 text-slate-300 hover:text-white"
            >
              <Menu className="h-5 w-5" />
            </button>
            <h1 className="text-lg font-semibold text-white truncate whitespace-nowrap">
              {pageMeta[activeTab].title}
            </h1>
          </div>

          <div className="hidden md:flex items-center gap-6 text-sm text-slate-400">
            <button
              type="button"
              onClick={() => setActiveTab('watchlist')}
              className={`hover:text-white transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'watchlist' ? 'text-white font-medium' : ''
              }`}
            >
              Watchlist
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('markets')}
              className={`hover:text-white transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'markets' ? 'text-white font-medium' : ''
              }`}
            >
              Live Markets
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('history')}
              className={`hover:text-white transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'history' ? 'text-white font-medium' : ''
              }`}
            >
              History
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('settings')}
              className={`hover:text-white transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'settings' ? 'text-white font-medium' : ''
              }`}
            >
              Phone & Audio
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('env')}
              className={`hover:text-white transition-colors whitespace-nowrap shrink-0 ${
                activeTab === 'env' ? 'text-white font-medium' : ''
              }`}
            >
              Env & Secrets
            </button>
          </div>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => openNewModal('batch')}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-emerald-400 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
            >
              <Plus className="h-4 w-4" />
              Add Matches
            </button>
          </div>
        </header>

        {/* Main Content Area */}
        <main className="flex-1 w-full max-w-[1280px] mx-auto px-4 sm:px-8 py-6">
          {/* Triggered Alarm Execution Banner */}
          <TriggeredBanner
            alarms={triggeredAlarms}
            currency={preferences.currency}
            defaultBookmakerUrl={preferences.defaultBookmakerUrl}
            isSoundPlaying={isSoundPlaying || nativeBgStatus.ringing}
            onAcknowledge={(id) => void handleAcknowledge(id)}
            onResendPhone={(id) => void handleResendPhone(id)}
            onSilenceAll={() => {
              audioAlarm.stopLoop();
              void stopNativeAlarmSound();
              setIsSoundPlaying(false);
              setNativeBgStatus((prev) => ({ ...prev, ringing: false }));
            }}
            sendingPushId={sendingPushId}
          />

          {/* Android Native Notification Permission Notice */}
          {isNativeApp() && nativeNotifPerm !== 'granted' && activeTab === 'watchlist' && (
            <div className="mb-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-sky-500/35 bg-sky-500/10 px-5 py-3.5 text-sm">
              <div className="text-sky-100">
                <span className="font-semibold text-sky-300">App notifications are off:</span>{' '}
                {nativeNotifPerm === 'denied'
                  ? 'Enable notifications in Android Settings → Apps → Odds Bell → Notifications so target odds alarms can alert you.'
                  : 'Allow Android notifications so Odds Bell can alert you with sound and banner popups when target odds hit.'}
              </div>
              <button
                type="button"
                onClick={async () => {
                  const next = await requestNotificationPermission();
                  setNativeNotifPerm(next);
                  if (next === 'granted') {
                    updatePreferences({ browserNotificationsEnabled: true });
                    showToast('Android notifications enabled');
                    void sendSystemNotification({
                      title: 'Odds Bell Notifications Enabled',
                      body: 'You will receive high-priority alerts when target odds are reached.',
                    });
                  } else {
                    showToast(
                      'Open Android Settings → Apps → Odds Bell → Notifications to turn them on.',
                      'err'
                    );
                  }
                }}
                className="rounded-lg bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-sky-400 transition-colors whitespace-nowrap shrink-0"
              >
                Enable Notifications
              </button>
            </div>
          )}

          {/* Android Battery Optimization Notice (keeps alarms working when app is closed) */}
          {isNativeApp() &&
            nativeBgStatus.available &&
            !nativeBgStatus.ignoringBatteryOptimizations &&
            activeTab === 'watchlist' && (
              <div className="mb-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-5 py-3.5 text-sm">
                <div className="text-emerald-100">
                  <span className="font-semibold text-emerald-300">
                    Keep alarms running when closed:
                  </span>{' '}
                  Allow unrestricted battery usage so Android never pauses Odds Bell&apos;s background
                  watcher while the screen is off or the app is closed.
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const allowed = await requestBatteryOptimizationExemption();
                    setNativeBgStatus((prev) => ({
                      ...prev,
                      ignoringBatteryOptimizations: allowed,
                    }));
                    window.setTimeout(() => {
                      void refreshNativeBgStatus();
                    }, 1500);
                  }}
                  className="rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 transition-colors whitespace-nowrap shrink-0"
                >
                  Allow Background Running
                </button>
              </div>
            )}

          {/* API Key Notice when live key not yet configured */}
          {status && !status.oddsApiConfigured && activeTab === 'watchlist' && (
            <div className="mb-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/8 px-5 py-3.5 text-sm">
              <div className="text-amber-100">
                <span className="font-semibold text-amber-300">Live feed key needed:</span> Enter
                your free <span className="font-mono">ODDS_API_KEY</span> from{' '}
                <span className="font-mono">the-odds-api.com</span> in{' '}
                <span className="font-medium text-white">Env &amp; Secrets</span> for automatic
                Betfair Exchange polling. Use <span className="font-medium text-white">Run Drill</span>{' '}
                below to test alerts right now.
              </div>
              <button
                type="button"
                onClick={() => setActiveTab('env')}
                className="text-xs font-semibold text-amber-300 hover:text-amber-200 underline underline-offset-4 whitespace-nowrap shrink-0"
              >
                Open Env &amp; Secrets
              </button>
            </div>
          )}

          {activeTab === 'watchlist' && (
            <div className="space-y-6">
              {/* 4-Column Flat KPI Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 rounded-xl border border-slate-800 bg-[#121826] divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
                <div className="p-4 sm:p-5">
                  <div className="text-xs text-slate-400">Simultaneous Watchers</div>
                  <div className="mt-1.5 font-mono text-2xl font-bold text-white tabular-nums">
                    {watchingCount}
                  </div>
                  <div className="mt-0.5 text-xs text-slate-400">
                    {distinctMatchesCount} {distinctMatchesCount === 1 ? 'match' : 'matches'}
                    {scheduledCount > 0 ? ` · ${scheduledCount} scheduled` : ` · ${alarms.length} total`}
                  </div>
                </div>

                <div className="p-4 sm:p-5">
                  <div className="text-xs text-slate-400">Closest to Target</div>
                  <div className="mt-1.5 font-mono text-2xl font-bold text-sky-300 tabular-nums truncate">
                    {closestAlarm && closestAlarm.currentPrice !== null
                      ? formatOdds(closestAlarm.currentPrice)
                      : '—'}
                  </div>
                  <div className="mt-0.5 text-xs text-slate-400 truncate">
                    {closestAlarm
                      ? `${closestAlarm.team} → ${formatOdds(closestAlarm.targetOdds)}`
                      : 'Awaiting live price tick'}
                  </div>
                </div>

                <div className="p-4 sm:p-5">
                  <div className="text-xs text-slate-400">Triggered Alerts</div>
                  <div className="mt-1.5 font-mono text-2xl font-bold text-emerald-400 tabular-nums">
                    {triggeredAlarms.length}
                  </div>
                  <div className="mt-0.5 text-xs text-slate-400">
                    {history.filter((h) => h.type === 'ntfy_sent').length} phone pushes sent
                  </div>
                </div>

                <div className="p-4 sm:p-5">
                  <div className="text-xs text-slate-400">Odds API Credits</div>
                  <div className="mt-1.5 font-mono text-2xl font-bold text-white tabular-nums">
                    {status?.creditsRemaining !== null && status?.creditsRemaining !== undefined
                      ? status.creditsRemaining.toLocaleString()
                      : status?.oddsApiConfigured
                        ? 'Ready'
                        : 'Unset'}
                  </div>
                  <div className="mt-0.5 text-xs text-slate-400">
                    {status?.oddsApiConfigured
                      ? 'Shared cache per league'
                      : 'Enter ODDS_API_KEY in Env & Secrets'}
                  </div>
                </div>
              </div>

              {/* Quick-Arm Bar with Match + Team + Custom Interval + Timed Schedule Window */}
              <form
                onSubmit={handleQuickArm}
                className="rounded-xl border border-slate-800 bg-[#121826] p-4 sm:p-5 space-y-3.5"
              >
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-12 gap-3 items-end">
                  <div className="xl:col-span-2">
                    <label htmlFor="quick-match" className="block text-xs font-medium text-slate-300 mb-1.5">
                      Match (optional)
                    </label>
                    <input
                      id="quick-match"
                      type="text"
                      value={quickMatch}
                      onChange={(e) => setQuickMatch(e.target.value)}
                      placeholder="India vs Aus"
                      className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>

                  <div className="xl:col-span-3">
                    <label htmlFor="quick-team" className="block text-xs font-medium text-slate-300 mb-1.5">
                      Favorite Team
                    </label>
                    <input
                      id="quick-team"
                      type="text"
                      value={quickTeam}
                      onChange={(e) => setQuickTeam(e.target.value)}
                      placeholder="e.g. India"
                      className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-sm text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>

                  <div className="xl:col-span-2">
                    <label htmlFor="quick-target" className="block text-xs font-medium text-slate-300 mb-1.5">
                      Target Odds
                    </label>
                    <input
                      id="quick-target"
                      type="number"
                      step="0.01"
                      min="1.01"
                      max="1000"
                      value={quickTarget}
                      onChange={(e) => setQuickTarget(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 font-mono text-sm font-semibold text-emerald-400 tabular-nums focus:border-emerald-500 focus:outline-none"
                    />
                  </div>

                  <div className="xl:col-span-2">
                    <div className="flex items-center justify-between gap-1 mb-1.5">
                      <label htmlFor="quick-interval" className="text-xs font-medium text-slate-300">
                        Check Every (s)
                      </label>
                      <div className="flex items-center gap-1 font-mono text-[11px]">
                        {[1, 5, 30].map((sec) => (
                          <button
                            key={sec}
                            type="button"
                            onClick={() => setQuickIntervalSec(String(sec))}
                            className={`px-1 rounded transition-colors ${
                              Number(quickIntervalSec) === sec
                                ? 'text-emerald-400 font-semibold'
                                : 'text-slate-400 hover:text-white'
                            }`}
                          >
                            {sec}s
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      id="quick-interval"
                      type="number"
                      min="1"
                      max="86400"
                      step="1"
                      value={quickIntervalSec}
                      onChange={(e) => setQuickIntervalSec(e.target.value)}
                      placeholder="1"
                      className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 font-mono text-sm text-white tabular-nums focus:border-emerald-500 focus:outline-none"
                    />
                  </div>

                  <div className="xl:col-span-3 flex items-center gap-2">
                    <div className="grid grid-cols-2 gap-0.5 rounded-lg bg-[#0B0F17] p-1 border border-slate-800 shrink-0 h-[38px] items-center">
                      <button
                        type="button"
                        onClick={() => setQuickSide('back')}
                        className={`rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                          quickSide === 'back'
                            ? 'bg-sky-500/20 text-sky-300'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Back
                      </button>
                      <button
                        type="button"
                        onClick={() => setQuickSide('lay')}
                        className={`rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                          quickSide === 'lay'
                            ? 'bg-rose-500/20 text-rose-300'
                            : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        Lay
                      </button>
                    </div>

                    <button
                      type="submit"
                      disabled={quickSubmitting}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-sm font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 transition-colors whitespace-nowrap h-[38px]"
                    >
                      <Bell className="h-4 w-4 shrink-0" />
                      {quickSubmitting
                        ? 'Arming...'
                        : quickTimedWindow && quickTimedWindow.startAt > Date.now()
                          ? 'Schedule'
                          : `Arm ${quickTarget || '1.30'}`}
                    </button>

                    <button
                      type="button"
                      onClick={() => openNewModal('batch')}
                      title="Watch multiple matches simultaneously"
                      className="inline-flex items-center justify-center rounded-lg border border-slate-700 bg-[#0B0F17] px-2.5 py-2 text-slate-200 hover:bg-slate-800 transition-colors shrink-0 h-[38px]"
                    >
                      <Layers className="h-4 w-4 text-emerald-400" />
                    </button>
                  </div>
                </div>

                {/* Inline Timed Checking Duration Row (e.g. Dec 1, 2026 7am - 8am) */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-800/80">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-slate-300 whitespace-nowrap">
                      Timed Window:
                    </span>
                    <input
                      type="date"
                      value={quickDate}
                      onChange={(e) => setQuickDate(e.target.value)}
                      aria-label="Checking date"
                      className="rounded-lg border border-slate-700 bg-[#0B0F17] px-2.5 py-1.5 font-mono text-xs text-white tabular-nums focus:border-emerald-500 focus:outline-none [color-scheme:dark]"
                    />
                    <input
                      type="time"
                      value={quickStartTime}
                      onChange={(e) => setQuickStartTime(e.target.value)}
                      aria-label="Checking start time"
                      className="rounded-lg border border-slate-700 bg-[#0B0F17] px-2.5 py-1.5 font-mono text-xs text-white tabular-nums focus:border-emerald-500 focus:outline-none [color-scheme:dark]"
                    />
                    <span className="text-xs text-slate-400">to</span>
                    <input
                      type="time"
                      value={quickEndTime}
                      onChange={(e) => setQuickEndTime(e.target.value)}
                      aria-label="Checking end time"
                      className="rounded-lg border border-slate-700 bg-[#0B0F17] px-2.5 py-1.5 font-mono text-xs text-white tabular-nums focus:border-emerald-500 focus:outline-none [color-scheme:dark]"
                    />

                    <button
                      type="button"
                      onClick={() => applyQuickSchedulePreset(1, 1)}
                      className="rounded-md border border-slate-800 bg-[#0B0F17] px-2 py-1 font-mono text-xs text-slate-300 hover:border-slate-700 hover:text-white transition-colors whitespace-nowrap"
                    >
                      Next hr (1h)
                    </button>
                    <button
                      type="button"
                      onClick={() => applyQuickSchedulePreset(0, 2)}
                      className="rounded-md border border-slate-800 bg-[#0B0F17] px-2 py-1 font-mono text-xs text-slate-300 hover:border-slate-700 hover:text-white transition-colors whitespace-nowrap"
                    >
                      Now + 2h
                    </button>

                    {(quickDate || quickStartTime || quickEndTime) && (
                      <button
                        type="button"
                        onClick={() => {
                          setQuickDate('');
                          setQuickStartTime('');
                          setQuickEndTime('');
                        }}
                        className="text-xs text-slate-400 hover:text-white underline underline-offset-2 whitespace-nowrap"
                      >
                        Clear
                      </button>
                    )}
                  </div>

                  <div className="font-mono text-xs tabular-nums">
                    {quickTimedWindow ? (
                      <span className="text-emerald-300">
                        {formatScheduleWindow(quickTimedWindow.startAt, quickTimedWindow.endAt)}
                      </span>
                    ) : (
                      <span className="text-slate-500 font-sans">
                        Leave blank for unlimited checking
                      </span>
                    )}
                  </div>
                </div>
              </form>

              {/* Watchlist Filter & Bulk Action Toolbar */}
              {alarms.length > 0 && (
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5 flex-1">
                    <div className="relative flex-1 min-w-[200px] max-w-xs">
                      <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                      <input
                        type="text"
                        value={watchSearch}
                        onChange={(e) => setWatchSearch(e.target.value)}
                        placeholder="Filter by match, team, league..."
                        className="w-full rounded-lg border border-slate-800 bg-[#121826] pl-9 pr-3 py-1.5 text-xs text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                      />
                    </div>

                    <div className="flex items-center gap-1 rounded-lg bg-[#121826] p-1 border border-slate-800 overflow-x-auto">
                      {(
                        [
                          { id: 'all', label: 'All' },
                          { id: 'watching', label: 'Watching' },
                          { id: 'scheduled', label: 'Scheduled' },
                          { id: 'triggered', label: 'Triggered' },
                          { id: 'paused', label: 'Paused' },
                          { id: 'expired', label: 'Ended' },
                        ] as const
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setWatchFilter(tab.id)}
                          className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                            watchFilter === tab.id
                              ? 'bg-slate-800 text-white'
                              : 'text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <div className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#121826] px-2.5 py-1.5 text-xs">
                      <label
                        htmlFor="watch-auto-refresh"
                        className="text-slate-400 whitespace-nowrap"
                      >
                        Auto-refresh
                      </label>
                      <select
                        id="watch-auto-refresh"
                        aria-label="Auto-refresh watchlist odds interval"
                        value={watchCustomRefreshMode ? 'custom' : String(watchAutoRefreshSec)}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === 'custom') {
                            const parsed = Math.round(Number(watchCustomRefreshInput) || 1);
                            updateWatchAutoRefreshSec(parsed, true);
                          } else {
                            updateWatchAutoRefreshSec(Number(val) || 0, false);
                          }
                        }}
                        className="bg-transparent font-mono font-semibold text-emerald-400 focus:outline-none cursor-pointer"
                      >
                        <option value="0" className="bg-[#0B0F17] text-slate-300">
                          Per alarm
                        </option>
                        {WATCH_AUTO_REFRESH_PRESETS.map((sec) => (
                          <option key={sec} value={sec} className="bg-[#0B0F17] text-white">
                            Every {sec}s
                          </option>
                        ))}
                        <option value="custom" className="bg-[#0B0F17] text-white">
                          Custom
                        </option>
                      </select>

                      {watchCustomRefreshMode && (
                        <div className="flex items-center gap-1 border-l border-slate-800 pl-2">
                          <input
                            type="number"
                            min="1"
                            max="3600"
                            step="1"
                            value={watchCustomRefreshInput}
                            onChange={(e) => {
                              const raw = e.target.value;
                              setWatchCustomRefreshInput(raw);
                              const n = Math.round(Number(raw));
                              if (Number.isFinite(n) && n >= 1) {
                                updateWatchAutoRefreshSec(n, true);
                              }
                            }}
                            aria-label="Custom watchlist refresh interval in seconds"
                            className="w-11 rounded border border-slate-700 bg-[#0B0F17] px-1.5 py-0.5 font-mono text-xs text-white tabular-nums focus:border-emerald-500 focus:outline-none"
                          />
                          <span className="text-slate-400">s</span>
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => void handleCheckAll()}
                      disabled={checkingAll || watchingCount === 0}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#121826] px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${
                          checkingAll || autoRefreshingWatchlist
                            ? 'animate-spin text-emerald-400'
                            : ''
                        }`}
                      />
                      {checkingAll ? 'Checking All...' : 'Check All Live'}
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        void handleBulkStatus(
                          watchingCount + scheduledCount > 0 ? 'paused' : 'watching'
                        )
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#121826] px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-slate-800 hover:text-white transition-colors whitespace-nowrap"
                    >
                      {watchingCount + scheduledCount > 0 ? (
                        <>
                          <Pause className="h-3.5 w-3.5" />
                          Pause All
                        </>
                      ) : (
                        <>
                          <Play className="h-3.5 w-3.5" />
                          Resume All
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}

              {/* Watchlist Table / Rows */}
              {loadingInitial ? (
                <div className="rounded-xl border border-slate-800 bg-[#121826] p-6 space-y-4">
                  <div className="h-14 rounded-lg bg-slate-800/60 animate-pulse" />
                  <div className="h-14 rounded-lg bg-slate-800/60 animate-pulse" />
                </div>
              ) : alarms.length === 0 ? (
                <div className="rounded-xl border border-slate-800 bg-[#121826] p-10 text-center">
                  <Activity className="mx-auto h-8 w-8 text-slate-500" />
                  <h2 className="mt-3 text-lg font-semibold text-white">No Odds Alarms Armed Yet</h2>
                  <p className="mt-1.5 text-sm text-slate-400 max-w-md mx-auto">
                    Watch multiple matches and different favorite teams simultaneously at{' '}
                    <span className="font-mono text-emerald-400">1.30</span> odds. Use the quick bar
                    above or click Multi-Match to arm several fixtures at once.
                  </p>
                  <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => openNewModal('batch')}
                      className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-emerald-400 transition-colors whitespace-nowrap"
                    >
                      <Layers className="h-4 w-4" />
                      Add Multiple Matches
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveTab('markets')}
                      className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-4 py-2 text-sm font-medium text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap"
                    >
                      <Radio className="h-4 w-4" />
                      Browse Live Markets
                    </button>
                  </div>
                </div>
              ) : filteredAlarms.length === 0 ? (
                <div className="rounded-xl border border-slate-800 bg-[#121826] p-8 text-center text-sm text-slate-400">
                  No watched matches match your current search or filter.
                </div>
              ) : (
                <div className="rounded-xl border border-slate-800 bg-[#121826] divide-y divide-slate-800/90">
                  {filteredAlarms.map((alarm) => {
                    const activeDrillPrice = drillStepPrice[alarm.id];
                    const isDrillingThis = drillingIds.has(alarm.id);
                    const displayPrice =
                      activeDrillPrice !== undefined ? activeDrillPrice : alarm.currentPrice;
                    const calc = calculateBetOutcome(alarm.stake, alarm.targetOdds, alarm.side);
                    const delta =
                      displayPrice !== null
                        ? Number((displayPrice - alarm.targetOdds).toFixed(2))
                        : null;

                    const statusText = isDrillingThis
                      ? 'Running drill'
                      : alarm.status === 'triggered'
                        ? 'Target hit'
                        : alarm.status === 'scheduled'
                          ? 'Scheduled'
                          : alarm.status === 'expired'
                            ? 'Window ended'
                            : alarm.status === 'paused'
                              ? 'Paused'
                              : alarm.status === 'error'
                                ? 'Feed paused'
                                : 'Watching';

                    const statusColor = isDrillingThis
                      ? 'text-amber-300'
                      : alarm.status === 'triggered'
                        ? 'text-emerald-400'
                        : alarm.status === 'scheduled'
                          ? 'text-indigo-300'
                          : alarm.status === 'expired'
                            ? 'text-amber-300'
                            : alarm.status === 'paused'
                              ? 'text-slate-400'
                              : alarm.status === 'error'
                                ? 'text-rose-400'
                                : 'text-sky-300';

                    const dirSymbol =
                      alarm.resolvedDirection === 'up' || alarm.direction === 'up'
                        ? '≥'
                        : alarm.resolvedDirection === 'down' || alarm.direction === 'down'
                          ? '≤'
                          : '→';

                    const scheduleWindowLabel =
                      alarm.scheduleStartAt && alarm.scheduleEndAt
                        ? formatScheduleWindow(alarm.scheduleStartAt, alarm.scheduleEndAt)
                        : '';

                    return (
                      <div
                        key={alarm.id}
                        className="p-5 flex flex-col xl:flex-row xl:items-center justify-between gap-5 hover:bg-slate-800/20 transition-colors"
                      >
                        {/* Team & Match Metadata (Zero static pills) */}
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                            <h3 className="text-lg font-semibold text-white">{alarm.team}</h3>
                            <span className={`text-xs font-semibold ${statusColor}`}>
                              {statusText}
                            </span>
                            <span className="text-xs text-slate-400">
                              {alarm.side === 'lay' ? 'Lay' : 'Back'} ·{' '}
                              {alarm.resolvedSportTitle ||
                                (alarm.sportKey === 'auto_cricket'
                                  ? 'Auto Cricket'
                                  : alarm.sportKey)}
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
                            {alarm.matchLabel && (
                              <>
                                <span className="text-slate-200 font-medium">
                                  {alarm.matchLabel}
                                </span>
                                <span aria-hidden="true">·</span>
                              </>
                            )}
                            {scheduleWindowLabel && (
                              <>
                                <span className="font-mono tabular-nums text-slate-200">
                                  {scheduleWindowLabel}
                                </span>
                                <span aria-hidden="true">·</span>
                              </>
                            )}
                            <span className="font-mono tabular-nums">
                              Implied {impliedProbability(alarm.targetOdds)}
                            </span>
                            {alarm.stake > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono tabular-nums">
                                  Stake {formatMoney(alarm.stake, preferences.currency)} →{' '}
                                  {alarm.side === 'lay'
                                    ? `Win ${formatMoney(calc.profit, preferences.currency)}`
                                    : `Profit ${formatMoney(calc.profit, preferences.currency)}`}
                                </span>
                              </>
                            )}
                            <span aria-hidden="true">·</span>
                            {alarm.status === 'scheduled' ? (
                              <span className="font-mono tabular-nums text-indigo-300">
                                {formatStartsIn(alarm.scheduleStartAt)}
                              </span>
                            ) : (
                              <>
                                <span className="font-mono tabular-nums">
                                  {alarm.status === 'watching'
                                    ? `Next check ${formatCountdown(alarm.nextCheckAt)}`
                                    : `Last checked ${formatRelativeTime(alarm.lastCheckedAt)}`}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono tabular-nums text-slate-300">
                                  {alarm.status === 'expired'
                                    ? 'Window ended'
                                    : formatDurationRemaining(
                                        alarm.expiresAt,
                                        alarm.watchDurationMin
                                      )}
                                </span>
                              </>
                            )}
                          </div>

                          {alarm.lastError && (
                            <p className="text-xs text-amber-300/90 pt-0.5">{alarm.lastError}</p>
                          )}
                        </div>

                        {/* Live Price, Target & Sparkline */}
                        <div className="flex flex-wrap sm:flex-nowrap items-center gap-6 shrink-0">
                          <div className="grid grid-cols-2 gap-5 min-w-[175px]">
                            <div>
                              <div className="text-[11px] text-slate-400">Live Odds</div>
                              <div
                                className={`font-mono text-2xl font-bold tabular-nums ${
                                  alarm.status === 'triggered' ||
                                  activeDrillPrice === alarm.targetOdds
                                    ? 'text-emerald-400'
                                    : 'text-white'
                                }`}
                              >
                                {formatOdds(displayPrice)}
                              </div>
                              <div className="font-mono text-[11px] text-slate-400 tabular-nums">
                                {delta === null
                                  ? alarm.bestBookmaker || 'Waiting tick'
                                  : delta === 0
                                    ? 'At target'
                                    : `${delta > 0 ? '+' : ''}${delta.toFixed(2)} diff`}
                              </div>
                            </div>

                            <div>
                              <div className="text-[11px] text-slate-400">Target</div>
                              <div className="font-mono text-2xl font-bold text-emerald-400 tabular-nums">
                                <span className="text-base font-normal text-emerald-500/80 mr-0.5">
                                  {dirSymbol}
                                </span>
                                {formatOdds(alarm.targetOdds)}
                              </div>
                              <div className="font-mono text-[11px] text-slate-400 tabular-nums">
                                Every {formatInterval(alarm.pollIntervalSec)}
                              </div>
                            </div>
                          </div>

                          <div className="hidden md:block">
                            <Sparkline
                              points={
                                activeDrillPrice !== undefined
                                  ? [
                                      ...alarm.priceHistory,
                                      { ts: Date.now(), price: activeDrillPrice },
                                    ]
                                  : alarm.priceHistory
                              }
                              targetOdds={alarm.targetOdds}
                              triggered={alarm.status === 'triggered'}
                            />
                          </div>

                          {/* Row Controls */}
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleCheckNow(alarm.id)}
                              disabled={checkingId === alarm.id || isDrillingThis}
                              title="Poll live odds immediately"
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B0F17] px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
                            >
                              <RefreshCw
                                className={`h-3.5 w-3.5 ${
                                  checkingId === alarm.id ? 'animate-spin' : ''
                                }`}
                              />
                              Check
                            </button>

                            <button
                              type="button"
                              onClick={() => handleRunDrill(alarm)}
                              disabled={isDrillingThis}
                              title="Simulate odds reaching target to test audio siren and phone push"
                              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-200 hover:bg-amber-500/20 disabled:opacity-50 transition-colors whitespace-nowrap"
                            >
                              <Zap className="h-3.5 w-3.5" />
                              {isDrillingThis ? 'Drilling...' : 'Run Drill'}
                            </button>

                            <button
                              type="button"
                              onClick={() => void handleTogglePause(alarm)}
                              aria-label={
                                alarm.status === 'watching' || alarm.status === 'scheduled'
                                  ? 'Pause alarm'
                                  : 'Resume alarm'
                              }
                              title={
                                alarm.status === 'watching' || alarm.status === 'scheduled'
                                  ? 'Pause alarm'
                                  : 'Resume alarm'
                              }
                              className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-800 text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
                            >
                              {alarm.status === 'watching' || alarm.status === 'scheduled' ? (
                                <Pause className="h-4 w-4" />
                              ) : (
                                <Play className="h-4 w-4" />
                              )}
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                setEditingAlarm(alarm);
                                setModalPrefill(null);
                                setModalInitialMode('single');
                                setModalOpen(true);
                              }}
                              aria-label={`Edit ${alarm.team} alarm`}
                              title="Edit alarm"
                              className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-800 text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
                            >
                              <Pencil className="h-4 w-4" />
                            </button>

                            <button
                              type="button"
                              onClick={() => void handleDeleteAlarm(alarm.id)}
                              aria-label={`Delete ${alarm.team} alarm`}
                              title="Delete alarm"
                              className="flex h-9 w-9 items-center justify-center rounded-lg border border-slate-800 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300 hover:border-rose-500/30 transition-colors"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {activeTab === 'markets' && (
            <LiveMarketsView
              oddsApiConfigured={Boolean(status?.oddsApiConfigured)}
              existingAlarms={alarms}
              defaultPollIntervalSec={preferences.defaultPollIntervalSec}
              defaultWatchDurationMin={preferences.defaultWatchDurationMin}
              onBatchArmPicks={handleBatchArmMarketPicks}
              onOpenManualBatch={() => openNewModal('batch')}
              onOpenEnvSecrets={() => setActiveTab('env')}
            />
          )}

          {activeTab === 'history' && (
            <HistoryView entries={history} onClear={() => void handleClearHistory()} />
          )}

          {activeTab === 'settings' && (
            <PhoneAudioView
              preferences={preferences}
              primaryAlarm={alarms[0] || null}
              onUpdatePreferences={updatePreferences}
            />
          )}

          {activeTab === 'env' && (
            <EnvSecretsView
              status={status}
              preferences={preferences}
              onUpdatePreferences={updatePreferences}
              onRefreshStatus={fetchServerSnapshot}
              onToast={showToast}
            />
          )}
        </main>
      </div>

      {/* Create / Edit / Batch Alarm Modal */}
      <AlarmModal
        open={modalOpen}
        initialMode={modalInitialMode}
        editingAlarm={editingAlarm}
        prefill={modalPrefill}
        preferences={preferences}
        onClose={() => {
          setModalOpen(false);
          setEditingAlarm(null);
          setModalPrefill(null);
        }}
        onSave={handleSaveAlarm}
        onSaveBatch={handleSaveBatchAlarms}
      />

      {/* Ephemeral Toast */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-50 rounded-lg border px-4 py-2.5 text-sm shadow-xl ${
            toast.tone === 'err'
              ? 'border-rose-500/40 bg-[#1B1218] text-rose-200'
              : 'border-emerald-500/40 bg-[#0E1E19] text-emerald-100'
          }`}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}
