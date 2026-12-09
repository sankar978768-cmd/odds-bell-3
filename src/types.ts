export type MarketSide = 'back' | 'lay';

export type TriggerDirection = 'auto' | 'down' | 'up';

export type AlarmStatus = 'scheduled' | 'watching' | 'paused' | 'triggered' | 'expired' | 'error';

export type SoundPreset = 'exchange_bell' | 'urgent_siren' | 'sharp_pulse';

export interface PricePoint {
  ts: number;
  price: number;
  source?: string;
}

export interface OddsAlarm {
  id: string;
  team: string;
  sportKey: string; // e.g., 'auto_cricket' or 'cricket_ipl'
  eventId?: string;
  resolvedSportKey?: string;
  resolvedSportTitle?: string;
  matchLabel?: string;
  commenceTime?: string;
  targetOdds: number;
  side: MarketSide;
  direction: TriggerDirection;
  resolvedDirection?: 'down' | 'up';
  pollIntervalSec: number;
  watchDurationMin: number | null; // null = unlimited until target hit
  scheduleStartAt: number | null; // optional scheduled start epoch ms
  scheduleEndAt: number | null; // optional scheduled end epoch ms
  expiresAt: number | null;
  stake: number;
  ntfyTopic: string;
  bookmakerUrl: string;
  exchangeOnly: boolean;
  repeatAlerts: number; // 1 to 3
  status: AlarmStatus;
  currentPrice: number | null;
  bestBookmaker?: string;
  lastCheckedAt: number | null;
  nextCheckAt: number | null;
  triggeredAt: number | null;
  triggeredPrice: number | null;
  lastError: string | null;
  priceHistory: PricePoint[];
  createdAt: number;
}

export interface AlertLogEntry {
  id: string;
  alarmId: string;
  team: string;
  type: 'triggered' | 'ntfy_sent' | 'ntfy_failed' | 'drill' | 'started' | 'expired' | 'api_error';
  message: string;
  price?: number | null;
  targetOdds?: number;
  ts: number;
}

export interface ServerStatus {
  oddsApiConfigured: boolean;
  oddsApiKeySource?: 'manual' | 'env' | 'none';
  oddsApiKeyHint?: string | null;
  defaultNtfyTopic: string;
  ntfyTopicSource?: 'manual' | 'env' | 'none';
  connectionMode?: 'server' | 'standalone';
  creditsRemaining: number | null;
  creditsUsed: number | null;
  activeAlarms: number;
  serverTime: number;
}

export interface SportInfo {
  key: string;
  group: string;
  title: string;
  description: string;
  active: boolean;
}

export interface LiveEventOutcome {
  name: string;
  backPrice: number | null;
  backBookmaker: string | null;
  layPrice: number | null;
  layBookmaker: string | null;
}

export interface LiveEventSummary {
  id: string;
  sportKey: string;
  sportTitle: string;
  homeTeam: string;
  awayTeam: string;
  commenceTime: string;
  is_live?: boolean;
  has_active_odds?: boolean;
  outcomes: LiveEventOutcome[];
}

export interface UserPreferences {
  ntfyTopic: string;
  soundPreset: SoundPreset;
  soundEnabled: boolean;
  browserNotificationsEnabled: boolean;
  currency: 'INR' | 'USD' | 'GBP' | 'EUR' | 'AUD';
  defaultStake: number;
  defaultBookmakerUrl: string;
  defaultPollIntervalSec: number;
  defaultWatchDurationMin: number | null;
}
