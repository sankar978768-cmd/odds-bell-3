import React, { useEffect, useState } from 'react';
import { Bell, Play, Send, Smartphone, Volume2 } from 'lucide-react';
import type { SoundPreset, UserPreferences } from '../types';
import { apiTestNtfy } from '../utils/apiClient';
import { audioAlarm } from '../utils/audioAlarm';
import {
  getNativeBackgroundStatus,
  openNativeAppSettings,
  requestBatteryOptimizationExemption,
  type NativeBackgroundStatus,
} from '../utils/nativeBackground';
import {
  getNotificationPermissionStatus,
  isNativeApp,
  requestNotificationPermission,
  sendSystemNotification,
  type NotificationPermissionState,
} from '../utils/notifications';

interface PhoneAudioViewProps {
  preferences: UserPreferences;
  onUpdatePreferences: (patch: Partial<UserPreferences>) => void;
  onPermissionChange?: (perm: NotificationPermissionState) => void;
}

const SOUND_OPTIONS: Array<{ id: SoundPreset; name: string; desc: string }> = [
  {
    id: 'exchange_bell',
    name: 'Exchange Bell',
    desc: 'Bright three-note trading floor chime — clear without distortion.',
  },
  {
    id: 'urgent_siren',
    name: 'Urgent Siren',
    desc: 'Alternating high-priority two-tone alarm designed to cut through room noise.',
  },
  {
    id: 'sharp_pulse',
    name: 'Sharp Pulse',
    desc: 'Rapid triple digital beep for immediate desk attention.',
  },
];

export const PhoneAudioView: React.FC<PhoneAudioViewProps> = ({
  preferences,
  onUpdatePreferences,
  onPermissionChange,
}) => {
  const [testingPush, setTestingPush] = useState(false);
  const [pushFeedback, setPushFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [notifPermission, setNotifPermission] = useState<NotificationPermissionState>('default');
  const [notifFeedback, setNotifFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [bgStatus, setBgStatus] = useState<NativeBackgroundStatus>({
    available: false,
    running: false,
    ringing: false,
    activeCount: 0,
    ignoringBatteryOptimizations: true,
    notificationsEnabled: true,
  });
  const nativeApp = isNativeApp();

  useEffect(() => {
    let active = true;
    const syncPermAndBg = () => {
      void getNotificationPermissionStatus().then((perm) => {
        if (!active) return;
        setNotifPermission(perm);
        onPermissionChange?.(perm);
      });
      if (nativeApp) {
        void getNativeBackgroundStatus().then((st) => {
          if (active) setBgStatus(st);
        });
      }
    };
    syncPermAndBg();
    const onResume = () => {
      if (document.visibilityState === 'visible') syncPermAndBg();
    };
    document.addEventListener('visibilitychange', onResume);
    window.addEventListener('focus', syncPermAndBg);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onResume);
      window.removeEventListener('focus', syncPermAndBg);
    };
  }, [nativeApp, onPermissionChange]);

  const handleTestPhonePush = async () => {
    const topic = preferences.ntfyTopic.trim();
    if (!topic) {
      setPushFeedback({
        ok: false,
        text: 'Enter your secret ntfy.sh topic name first (e.g., my-cricket-odds-91).',
      });
      return;
    }

    setTestingPush(true);
    setPushFeedback(null);
    try {
      await apiTestNtfy(topic, preferences.defaultBookmakerUrl);
      setPushFeedback({
        ok: true,
        text: `Priority push sent to ntfy.sh/${topic}. Check your phone.`,
      });
    } catch (err) {
      setPushFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Test push failed',
      });
    } finally {
      setTestingPush(false);
    }
  };

  const handleRequestBrowserNotif = async () => {
    setNotifFeedback(null);
    const perm = await requestNotificationPermission();
    setNotifPermission(perm);
    onPermissionChange?.(perm);
    if (perm === 'granted') {
      onUpdatePreferences({ browserNotificationsEnabled: true });
      await sendSystemNotification({
        title: 'Odds Bell Alerts Enabled',
        body: 'You will get instant alerts the second your team hits target odds.',
      });
      setNotifFeedback({
        ok: true,
        text: nativeApp
          ? 'Android system notifications enabled. Check your notification shade.'
          : 'Desktop notifications enabled.',
      });
    } else if (perm === 'denied') {
      setNotifFeedback({
        ok: false,
        text: nativeApp
          ? 'Permission denied. Open Android Settings → Apps → Odds Bell → Notifications to enable them.'
          : 'Notifications are blocked in your browser site settings.',
      });
    }
  };

  const handleTestSystemNotif = async () => {
    const sent = await sendSystemNotification({
      title: 'Odds Bell Test Alert',
      body: 'System notifications are active with sound and banner alerts.',
    });
    setNotifFeedback(
      sent
        ? { ok: true, text: 'Test notification sent.' }
        : { ok: false, text: 'Enable notification permission first.' }
    );
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Left column: Phone Push */}
      <div className="xl:col-span-6 space-y-6">
        {/* ntfy.sh Phone Push */}
        <section className="rounded-xl border border-slate-800 bg-[#121826] p-6">
          <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-800">
            <div>
              <h2 className="text-lg font-semibold text-white">Phone Push Alarm (ntfy.sh)</h2>
              <p className="mt-1 text-sm text-slate-400">
                Install the free ntfy app on Android or iOS, subscribe to any private topic name,
                and enter that same topic below to ring your phone at maximum priority.
              </p>
            </div>
            <Smartphone className="h-5 w-5 text-emerald-400 shrink-0 mt-0.5" />
          </div>

          <div className="mt-5 space-y-4">
            <div>
              <label htmlFor="ntfy-topic" className="block text-sm font-medium text-slate-200 mb-1.5">
                Your Secret ntfy Topic
              </label>
              <div className="flex flex-col sm:flex-row gap-2.5">
                <div className="relative flex-1">
                  <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 font-mono text-xs text-slate-500">
                    ntfy.sh/
                  </span>
                  <input
                    id="ntfy-topic"
                    type="text"
                    value={preferences.ntfyTopic}
                    onChange={(e) => onUpdatePreferences({ ntfyTopic: e.target.value })}
                    placeholder="my-secret-topic-123"
                    className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] pl-[72px] pr-3.5 py-2.5 font-mono text-sm text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => void handleTestPhonePush()}
                  disabled={testingPush}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <Send className="h-4 w-4" />
                  {testingPush ? 'Sending...' : 'Send Test Push'}
                </button>
              </div>
              <p className="mt-2 text-xs text-slate-400">
                Use 3–64 letters, numbers, hyphens, or underscores. Keep the topic name hard to
                guess so only you subscribe to it.
              </p>
            </div>

            {pushFeedback && (
              <div
                className={`rounded-lg border px-4 py-2.5 text-sm ${
                  pushFeedback.ok
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                    : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                }`}
              >
                {pushFeedback.text}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Right column: Browser Siren & Alerts */}
      <div className="xl:col-span-6 space-y-6">

        {/* Browser Siren & Desktop Alerts */}
        <section className="rounded-xl border border-slate-800 bg-[#121826] p-6">
          <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-800">
            <div>
              <h2 className="text-lg font-semibold text-white">Browser Siren & Desktop Alerts</h2>
              <p className="mt-1 text-sm text-slate-400">
                Choose the alarm sound that loops immediately in this tab when target odds are hit.
              </p>
            </div>
            <Volume2 className="h-5 w-5 text-sky-400 shrink-0 mt-0.5" />
          </div>

          <div className="mt-5 space-y-3">
            {SOUND_OPTIONS.map((opt) => {
              const selected = preferences.soundPreset === opt.id;
              return (
                <div
                  key={opt.id}
                  className={`flex items-center justify-between gap-4 rounded-lg border px-4 py-3 transition-colors ${
                    selected
                      ? 'border-emerald-500/50 bg-emerald-500/10'
                      : 'border-slate-800 bg-[#0B0F17] hover:border-slate-700'
                  }`}
                >
                  <label className="flex items-start gap-3 cursor-pointer flex-1 min-w-0">
                    <input
                      type="radio"
                      name="soundPreset"
                      checked={selected}
                      onChange={() => onUpdatePreferences({ soundPreset: opt.id })}
                      className="mt-1 accent-emerald-500"
                    />
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-white">{opt.name}</div>
                      <div className="text-xs text-slate-400">{opt.desc}</div>
                    </div>
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      audioAlarm.unlock();
                      audioAlarm.playOnce(opt.id);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                  >
                    <Play className="h-3.5 w-3.5" />
                    Preview
                  </button>
                </div>
              );
            })}

            <div className="pt-3 flex flex-wrap items-center justify-between gap-4 border-t border-slate-800">
              <label className="flex items-center gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={preferences.soundEnabled}
                  onChange={(e) => onUpdatePreferences({ soundEnabled: e.target.checked })}
                  className="h-4 w-4 accent-emerald-500"
                />
                <span className="text-sm text-slate-200">Play continuous siren when triggered</span>
              </label>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleRequestBrowserNotif()}
                  disabled={notifPermission === 'unsupported'}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  <Bell className="h-3.5 w-3.5" />
                  {notifPermission === 'granted'
                    ? nativeApp
                      ? 'Android Alerts Active'
                      : 'Desktop Alerts Active'
                    : notifPermission === 'denied'
                      ? nativeApp
                        ? 'Blocked in Android Settings'
                        : 'Notifications Blocked in Browser'
                      : nativeApp
                        ? 'Enable Android Notifications'
                        : 'Enable Desktop Notifications'}
                </button>

                {notifPermission === 'granted' && (
                  <button
                    type="button"
                    onClick={() => void handleTestSystemNotif()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-300 hover:bg-emerald-500/20 transition-colors whitespace-nowrap"
                  >
                    <Send className="h-3.5 w-3.5" />
                    Test Alert
                  </button>
                )}
              </div>
            </div>

            {notifFeedback && (
              <div
                className={`rounded-lg border px-4 py-2.5 text-xs ${
                  notifFeedback.ok
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                    : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                }`}
              >
                {notifFeedback.text}
              </div>
            )}

            {nativeApp && bgStatus.available && (
              <div className="pt-4 mt-2 border-t border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-medium text-white">
                      Background Alarm Service (Works When App Closed)
                    </div>
                    <div className="text-xs text-slate-400">
                      {bgStatus.running
                        ? `Active in background — monitoring ${bgStatus.activeCount} ${
                            bgStatus.activeCount === 1 ? 'alarm' : 'alarms'
                          }.`
                        : 'Standby — starts automatically whenever you arm an alarm.'}
                    </div>
                  </div>
                  <span
                    className={`font-mono text-xs font-semibold ${
                      bgStatus.ignoringBatteryOptimizations ? 'text-emerald-400' : 'text-amber-300'
                    }`}
                  >
                    {bgStatus.ignoringBatteryOptimizations
                      ? 'Battery: Unrestricted'
                      : 'Battery: Restricted'}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {!bgStatus.ignoringBatteryOptimizations && (
                    <button
                      type="button"
                      onClick={async () => {
                        const ok = await requestBatteryOptimizationExemption();
                        setBgStatus((prev) => ({
                          ...prev,
                          ignoringBatteryOptimizations: ok,
                        }));
                        window.setTimeout(() => {
                          void getNativeBackgroundStatus().then(setBgStatus);
                        }, 1500);
                      }}
                      className="rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 transition-colors whitespace-nowrap"
                    >
                      Allow Unrestricted Background
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void openNativeAppSettings()}
                    className="rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 transition-colors whitespace-nowrap"
                  >
                    Open Android App Settings
                  </button>
                </div>

                <p className="text-[11px] text-slate-400 leading-relaxed">
                  On Xiaomi / Redmi / POCO (MIUI / HyperOS) or Samsung phones, also enable{' '}
                  <span className="text-slate-200">Autostart</span> and set Battery Saver to{' '}
                  <span className="text-slate-200">No restrictions</span> in Android App Settings so
                  alarms keep ringing after closing the app.
                </p>
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
