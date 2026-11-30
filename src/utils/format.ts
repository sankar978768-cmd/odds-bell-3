import type { MarketSide, OddsAlarm, UserPreferences } from '../types';

export const CURRENCY_SYMBOLS: Record<UserPreferences['currency'], string> = {
  INR: '₹',
  USD: '$',
  GBP: '£',
  EUR: '€',
  AUD: 'A$',
};

export function formatOdds(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return value.toFixed(2);
}

export function impliedProbability(odds: number): string {
  if (!Number.isFinite(odds) || odds <= 1) return '—';
  return `${((1 / odds) * 100).toFixed(1)}%`;
}

export function calculateBetOutcome(
  stake: number,
  odds: number,
  side: MarketSide
): { profit: number; payout: number; liability: number } {
  if (!Number.isFinite(stake) || stake <= 0 || !Number.isFinite(odds) || odds <= 1) {
    return { profit: 0, payout: 0, liability: 0 };
  }

  if (side === 'lay') {
    // Laying a team: you win the backer's stake, liability is stake * (odds - 1)
    const liability = stake * (odds - 1);
    return {
      profit: stake,
      payout: stake,
      liability,
    };
  }

  const profit = stake * (odds - 1);
  return {
    profit,
    payout: stake * odds,
    liability: stake,
  };
}

export function formatMoney(amount: number, currency: UserPreferences['currency']): string {
  const symbol = CURRENCY_SYMBOLS[currency] || '₹';
  return `${symbol}${amount.toLocaleString('en-US', {
    minimumFractionDigits: amount % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

export function formatRelativeTime(ts: number | null | undefined): string {
  if (!ts) return 'Never';
  const diffSec = Math.round((Date.now() - ts) / 1000);
  if (diffSec < 5) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(ts).toLocaleDateString();
}

export function formatCountdown(nextTs: number | null | undefined): string {
  if (!nextTs) return 'Paused';
  const remSec = Math.max(0, Math.ceil((nextTs - Date.now()) / 1000));
  if (remSec === 0) return 'Checking...';
  if (remSec < 60) return `${remSec}s`;
  const mins = Math.floor(remSec / 60);
  const secs = remSec % 60;
  return `${mins}m ${secs.toString().padStart(2, '0')}s`;
}

export function formatInterval(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  const mins = Math.floor(s / 60);
  const remSec = s % 60;
  if (mins < 60) {
    return remSec === 0 ? `${mins}m` : `${mins}m ${remSec}s`;
  }
  const hrs = Math.floor(mins / 60);
  const remMin = mins % 60;
  return remMin === 0 ? `${hrs}h` : `${hrs}h ${remMin}m`;
}

export function formatDurationLabel(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined || minutes <= 0) return 'Unlimited';
  if (minutes < 60) return `${minutes}m`;
  const hrs = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem === 0 ? `${hrs}h` : `${hrs}h ${rem}m`;
}

export function formatDurationRemaining(
  expiresAt: number | null | undefined,
  watchDurationMin?: number | null
): string {
  if (!expiresAt) {
    return watchDurationMin ? `${formatDurationLabel(watchDurationMin)} window` : 'No time limit';
  }
  const remMs = expiresAt - Date.now();
  if (remMs <= 0) return 'Duration ended';
  const remSec = Math.ceil(remMs / 1000);
  if (remSec < 60) return `Ends in ${remSec}s`;
  const remMin = Math.floor(remSec / 60);
  const sec = remSec % 60;
  if (remMin < 60) return `Ends in ${remMin}m ${sec.toString().padStart(2, '0')}s`;
  const hrs = Math.floor(remMin / 60);
  const mins = remMin % 60;
  if (hrs < 24) return `Ends in ${hrs}h ${mins.toString().padStart(2, '0')}m`;
  const days = Math.floor(hrs / 24);
  const remHrs = hrs % 24;
  return `Ends in ${days}d ${remHrs}h`;
}

export function formatStartsIn(startAt: number | null | undefined): string {
  if (!startAt) return 'Starting soon';
  const remMs = startAt - Date.now();
  if (remMs <= 0) return 'Starting now...';
  const remSec = Math.ceil(remMs / 1000);
  if (remSec < 60) return `Starts in ${remSec}s`;
  const remMin = Math.floor(remSec / 60);
  const sec = remSec % 60;
  if (remMin < 60) return `Starts in ${remMin}m ${sec.toString().padStart(2, '0')}s`;
  const hrs = Math.floor(remMin / 60);
  const mins = remMin % 60;
  if (hrs < 24) return `Starts in ${hrs}h ${mins.toString().padStart(2, '0')}m`;
  const days = Math.floor(hrs / 24);
  const remHrs = hrs % 24;
  return `Starts in ${days}d ${remHrs}h`;
}

export function formatScheduleWindow(
  startAt: number | null | undefined,
  endAt: number | null | undefined
): string {
  if (!startAt || !endAt) return '';
  const start = new Date(startAt);
  const end = new Date(endAt);

  const sameDay =
    start.getFullYear() === end.getFullYear() &&
    start.getMonth() === end.getMonth() &&
    start.getDate() === end.getDate();

  const datePart = start.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const timeFmt: Intl.DateTimeFormatOptions = {
    hour: 'numeric',
    minute: '2-digit',
  };
  const startTime = start.toLocaleTimeString('en-US', timeFmt);
  const endTime = end.toLocaleTimeString('en-US', timeFmt);

  if (sameDay) {
    return `${datePart}, ${startTime} – ${endTime}`;
  }

  const endDatePart = end.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
  return `${datePart} ${startTime} – ${endDatePart} ${endTime}`;
}

export function toLocalDateInput(ts: number): string {
  const d = new Date(ts);
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function toLocalTimeInput(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function computeScheduleTimestamps(
  dateStr: string,
  startTimeStr: string,
  endTimeStr: string
): { startAt: number; endAt: number; spansNextDay: boolean } | null {
  if (!dateStr || !startTimeStr || !endTimeStr) return null;
  const start = new Date(`${dateStr}T${startTimeStr}`);
  const end = new Date(`${dateStr}T${endTimeStr}`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;

  let spansNextDay = false;
  if (end.getTime() <= start.getTime()) {
    end.setDate(end.getDate() + 1);
    spansNextDay = true;
  }
  return {
    startAt: start.getTime(),
    endAt: end.getTime(),
    spansNextDay,
  };
}

export function isValidSafeHttpsUrl(raw: string): boolean {
  if (!raw.trim()) return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function buildCliCommand(alarm: OddsAlarm | null, defaultTopic: string): string {
  const team = alarm?.team || 'India';
  const target = (alarm?.targetOdds ?? 1.3).toFixed(2);
  const side = alarm?.side || 'back';
  const every = alarm?.pollIntervalSec ?? 300;
  const topic = alarm?.ntfyTopic || defaultTopic || 'my-secret-topic-123';
  const sportFlag =
    alarm?.sportKey && alarm.sportKey !== 'auto_cricket' ? ` --sport ${alarm.sportKey}` : '';

  const safeTeam = team.includes(' ') ? `"${team.replace(/"/g, '')}"` : team;
  return `python3 odds_alarm.py --team ${safeTeam} --target ${target} --side ${side} --every ${every} --topic ${topic} --key "$ODDS_API_KEY"${sportFlag}`;
}
