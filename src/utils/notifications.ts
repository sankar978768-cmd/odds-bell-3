export type NotificationPermissionState = 'granted' | 'denied' | 'default' | 'unsupported';

interface CapacitorLocalNotificationsPlugin {
  checkPermissions: () => Promise<{ display: string }>;
  requestPermissions: () => Promise<{ display: string }>;
  createChannel?: (channel: {
    id: string;
    name: string;
    description?: string;
    importance?: number;
    visibility?: number;
    vibration?: boolean;
    lights?: boolean;
    lightColor?: string;
  }) => Promise<void>;
  schedule: (options: {
    notifications: Array<{
      id: number;
      title: string;
      body: string;
      channelId?: string;
      schedule?: { at: Date };
      autoCancel?: boolean;
    }>;
  }) => Promise<unknown>;
  getDeliveredNotifications?: () => Promise<{ notifications: Array<{ id: number }> }>;
  removeDeliveredNotifications?: (options: {
    notifications: Array<{ id: number }>;
  }) => Promise<void>;
  removeAllDeliveredNotifications?: () => Promise<void>;
}

interface CapacitorGlobal {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  Plugins?: {
    LocalNotifications?: CapacitorLocalNotificationsPlugin;
  };
}

const ALARM_CHANNEL_ID = 'oddsbell_alarms';
let channelInitialized = false;
let nextNotifSeq = 1;

function getCapacitor(): CapacitorGlobal | null {
  if (typeof window === 'undefined') return null;
  return ((window as unknown as { Capacitor?: CapacitorGlobal }).Capacitor ?? null);
}

function getNativeLocalNotifications(): CapacitorLocalNotificationsPlugin | null {
  const cap = getCapacitor();
  if (!cap?.isNativePlatform?.()) return null;
  return cap.Plugins?.LocalNotifications ?? null;
}

export function isNativeApp(): boolean {
  return Boolean(getCapacitor()?.isNativePlatform?.());
}

export function hasNativeNotificationPlugin(): boolean {
  return Boolean(getNativeLocalNotifications());
}

function mapCapacitorPermission(display?: string): NotificationPermissionState {
  if (display === 'granted') return 'granted';
  if (display === 'denied') return 'denied';
  return 'default';
}

export async function ensureAndroidNotificationChannel(): Promise<void> {
  if (channelInitialized) return;
  const plugin = getNativeLocalNotifications();
  if (!plugin?.createChannel) return;

  try {
    await plugin.createChannel({
      id: ALARM_CHANNEL_ID,
      name: 'OddsBell Target Alerts',
      description: 'High-priority alerts when watched teams reach your target odds.',
      importance: 5, // IMPORTANCE_HIGH / MAX for heads-up popups + sound + lock screen
      visibility: 1, // VISIBILITY_PUBLIC
      vibration: true,
      lights: true,
      lightColor: '#10B981',
    });
    channelInitialized = true;
  } catch {
    // Channel creation may be unsupported on non-Android platforms
  }
}

export async function getNotificationPermissionStatus(): Promise<NotificationPermissionState> {
  const plugin = getNativeLocalNotifications();
  if (plugin) {
    try {
      const { getNativeBackgroundStatus } = await import('./nativeBackground');
      const [res, bg] = await Promise.all([
        plugin.checkPermissions(),
        getNativeBackgroundStatus(),
      ]);
      if (bg.available) {
        return bg.notificationsEnabled ? 'granted' : res?.display === 'denied' ? 'denied' : 'default';
      }
      return mapCapacitorPermission(res?.display);
    } catch {
      return 'default';
    }
  }

  if (typeof window !== 'undefined' && 'Notification' in window) {
    return Notification.permission as NotificationPermissionState;
  }

  return 'unsupported';
}

export async function clearDeliveredNotifications(): Promise<void> {
  const plugin = getNativeLocalNotifications();
  if (!plugin) return;
  try {
    if (plugin.removeAllDeliveredNotifications) {
      await plugin.removeAllDeliveredNotifications();
    } else if (plugin.getDeliveredNotifications && plugin.removeDeliveredNotifications) {
      const delivered = await plugin.getDeliveredNotifications();
      if (delivered?.notifications?.length) {
        await plugin.removeDeliveredNotifications({ notifications: delivered.notifications });
      }
    }
  } catch {
    // Ignore cleanup errors
  }
}

export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  const plugin = getNativeLocalNotifications();
  if (plugin) {
    try {
      await ensureAndroidNotificationChannel();
      const res = await plugin.requestPermissions();
      return mapCapacitorPermission(res?.display);
    } catch {
      return 'denied';
    }
  }

  if (typeof window !== 'undefined' && 'Notification' in window) {
    try {
      const perm = await Notification.requestPermission();
      return perm as NotificationPermissionState;
    } catch {
      return 'denied';
    }
  }

  return 'unsupported';
}

export async function sendSystemNotification(payload: {
  title: string;
  body: string;
}): Promise<boolean> {
  const plugin = getNativeLocalNotifications();
  if (plugin) {
    try {
      const status = await getNotificationPermissionStatus();
      if (status !== 'granted') return false;
      await ensureAndroidNotificationChannel();
      nextNotifSeq = (nextNotifSeq % 100000) + 1;
      const id = (Math.floor(Date.now() / 1000) % 2000000000) + nextNotifSeq;
      await plugin.schedule({
        notifications: [
          {
            id,
            title: payload.title,
            body: payload.body,
            channelId: ALARM_CHANNEL_ID,
            schedule: { at: new Date(Date.now() + 250) },
            autoCancel: true,
          },
        ],
      });
      return true;
    } catch {
      return false;
    }
  }

  if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification(payload.title, { body: payload.body });
      return true;
    } catch {
      return false;
    }
  }

  return false;
}
