import type { AlertLogEntry, OddsAlarm } from '../types';

export interface NativeBackgroundStatus {
  available: boolean;
  running: boolean;
  ringing: boolean;
  activeCount: number;
  ignoringBatteryOptimizations: boolean;
  notificationsEnabled: boolean;
}

interface OddsBackgroundCapacitorPlugin {
  syncState: (options: {
    apiKey: string;
    ntfyTopic: string;
    alarmsJson: string;
    soundEnabled: boolean;
  }) => Promise<{
    running: boolean;
    ringing: boolean;
    activeCount: number;
    ignoringBatteryOptimizations: boolean;
    notificationsEnabled?: boolean;
  }>;
  getSyncedState: () => Promise<{
    alarmsJson: string;
    historyJson: string;
    lastBgUpdateTs: number;
    running: boolean;
    ringing: boolean;
  }>;
  stopAlarmSound: () => Promise<{ ringing: boolean }>;
  getBackgroundStatus: () => Promise<{
    running: boolean;
    ringing: boolean;
    activeCount: number;
    ignoringBatteryOptimizations: boolean;
    notificationsEnabled?: boolean;
  }>;
  requestIgnoreBatteryOptimizations: () => Promise<{
    ignoringBatteryOptimizations: boolean;
  }>;
  openAppSettings: () => Promise<void>;
}

interface CapacitorWindow {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    Plugins?: {
      OddsBackground?: OddsBackgroundCapacitorPlugin;
    };
  };
}

function getBackgroundPlugin(): OddsBackgroundCapacitorPlugin | null {
  if (typeof window === 'undefined') return null;
  const cap = (window as unknown as CapacitorWindow).Capacitor;
  if (!cap?.isNativePlatform?.()) return null;
  return cap.Plugins?.OddsBackground ?? null;
}

export function hasNativeBackgroundPlugin(): boolean {
  return Boolean(getBackgroundPlugin());
}

export async function syncNativeBackgroundState(params: {
  apiKey: string;
  ntfyTopic: string;
  alarms: OddsAlarm[];
  soundEnabled: boolean;
}): Promise<NativeBackgroundStatus | null> {
  const plugin = getBackgroundPlugin();
  if (!plugin) return null;
  try {
    const res = await plugin.syncState({
      apiKey: params.apiKey,
      ntfyTopic: params.ntfyTopic,
      alarmsJson: JSON.stringify(params.alarms),
      soundEnabled: params.soundEnabled,
    });
    return {
      available: true,
      running: Boolean(res?.running),
      ringing: Boolean(res?.ringing),
      activeCount: Number(res?.activeCount || 0),
      ignoringBatteryOptimizations: Boolean(res?.ignoringBatteryOptimizations),
      notificationsEnabled: res?.notificationsEnabled !== false,
    };
  } catch {
    return null;
  }
}

export async function pullNativeBackgroundState(): Promise<{
  alarms: OddsAlarm[] | null;
  history: AlertLogEntry[];
  lastBgUpdateTs: number;
  running: boolean;
  ringing: boolean;
} | null> {
  const plugin = getBackgroundPlugin();
  if (!plugin) return null;
  try {
    const res = await plugin.getSyncedState();
    let parsedAlarms: OddsAlarm[] | null = null;
    if (res?.alarmsJson && res.alarmsJson.trim()) {
      try {
        const arr = JSON.parse(res.alarmsJson);
        if (Array.isArray(arr)) {
          parsedAlarms = arr as OddsAlarm[];
        }
      } catch {
        parsedAlarms = null;
      }
    }

    let parsedHistory: AlertLogEntry[] = [];
    if (res?.historyJson && res.historyJson.trim()) {
      try {
        const arr = JSON.parse(res.historyJson);
        if (Array.isArray(arr)) {
          parsedHistory = arr as AlertLogEntry[];
        }
      } catch {
        parsedHistory = [];
      }
    }

    return {
      alarms: parsedAlarms,
      history: parsedHistory,
      lastBgUpdateTs: Number(res?.lastBgUpdateTs || 0),
      running: Boolean(res?.running),
      ringing: Boolean(res?.ringing),
    };
  } catch {
    return null;
  }
}

export async function stopNativeAlarmSound(): Promise<void> {
  const plugin = getBackgroundPlugin();
  if (!plugin) return;
  try {
    await plugin.stopAlarmSound();
  } catch {
    // Ignore
  }
}

export async function getNativeBackgroundStatus(): Promise<NativeBackgroundStatus> {
  const plugin = getBackgroundPlugin();
  if (!plugin) {
    return {
      available: false,
      running: false,
      ringing: false,
      activeCount: 0,
      ignoringBatteryOptimizations: true,
      notificationsEnabled: true,
    };
  }
  try {
    const res = await plugin.getBackgroundStatus();
    return {
      available: true,
      running: Boolean(res?.running),
      ringing: Boolean(res?.ringing),
      activeCount: Number(res?.activeCount || 0),
      ignoringBatteryOptimizations: Boolean(res?.ignoringBatteryOptimizations),
      notificationsEnabled: res?.notificationsEnabled !== false,
    };
  } catch {
    return {
      available: true,
      running: false,
      ringing: false,
      activeCount: 0,
      ignoringBatteryOptimizations: false,
      notificationsEnabled: false,
    };
  }
}

export async function requestBatteryOptimizationExemption(): Promise<boolean> {
  const plugin = getBackgroundPlugin();
  if (!plugin) return true;
  try {
    const res = await plugin.requestIgnoreBatteryOptimizations();
    return Boolean(res?.ignoringBatteryOptimizations);
  } catch {
    return false;
  }
}

export async function openNativeAppSettings(): Promise<void> {
  const plugin = getBackgroundPlugin();
  if (!plugin) return;
  try {
    await plugin.openAppSettings();
  } catch {
    // Ignore
  }
}
