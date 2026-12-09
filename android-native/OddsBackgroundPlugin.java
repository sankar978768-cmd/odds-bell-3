package com.oddsbell.app;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "OddsBackground")
public class OddsBackgroundPlugin extends Plugin {

    private boolean isIgnoringBatteryOptimizations(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            return true;
        }
        PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        if (pm == null) return true;
        return pm.isIgnoringBatteryOptimizations(context.getPackageName());
    }

    private boolean areNotificationsEnabled(Context context) {
        try {
            if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
                return false;
            }
            if (Build.VERSION.SDK_INT >= 33) {
                return ContextCompat.checkSelfPermission(
                    context,
                    "android.permission.POST_NOTIFICATIONS"
                ) == android.content.pm.PackageManager.PERMISSION_GRANTED;
            }
            return true;
        } catch (Exception e) {
            return true;
        }
    }

    @PluginMethod
    public void syncState(PluginCall call) {
        Context context = getContext();
        String apiKey = call.getString("apiKey", "");
        String ntfyTopic = call.getString("ntfyTopic", "");
        String alarmsJson = call.getString("alarmsJson", "[]");
        Boolean soundEnabled = call.getBoolean("soundEnabled", true);

        synchronized (OddsAlarmService.STATE_LOCK) {
            SharedPreferences prefs = context.getSharedPreferences(
                OddsAlarmService.PREFS_NAME,
                Context.MODE_PRIVATE
            );
            prefs
                .edit()
                .putString(OddsAlarmService.KEY_API_KEY, apiKey != null ? apiKey.trim() : "")
                .putString(OddsAlarmService.KEY_NTFY_TOPIC, ntfyTopic != null ? ntfyTopic.trim() : "")
                .putString(OddsAlarmService.KEY_ALARMS_JSON, alarmsJson != null ? alarmsJson : "[]")
                .putBoolean(OddsAlarmService.KEY_SOUND_ENABLED, soundEnabled != null ? soundEnabled : true)
                .apply();
        }

        int activeCount = OddsAlarmService.countActiveAlarms(context);
        if (activeCount > 0) {
            Intent intent = new Intent(context, OddsAlarmService.class);
            intent.setAction(OddsAlarmService.ACTION_SYNC);
            try {
                ContextCompat.startForegroundService(context, intent);
            } catch (Exception e) {
                try {
                    context.startService(intent);
                } catch (Exception ignored) {
                    // Unable to launch service in current state
                }
            }
        } else if (!OddsAlarmService.isAlarmRinging) {
            Intent stopIntent = new Intent(context, OddsAlarmService.class);
            stopIntent.setAction(OddsAlarmService.ACTION_STOP_SERVICE);
            try {
                context.stopService(stopIntent);
            } catch (Exception ignored) {
                // Service not running
            }
        }

        JSObject ret = new JSObject();
        ret.put("running", OddsAlarmService.isServiceRunning || activeCount > 0);
        ret.put("ringing", OddsAlarmService.isAlarmRinging);
        ret.put("activeCount", activeCount);
        ret.put("ignoringBatteryOptimizations", isIgnoringBatteryOptimizations(context));
        ret.put("notificationsEnabled", areNotificationsEnabled(context));
        call.resolve(ret);
    }

    @PluginMethod
    public void getSyncedState(PluginCall call) {
        Context context = getContext();
        String alarmsJson;
        String historyJson;
        long lastBgUpdateTs;

        synchronized (OddsAlarmService.STATE_LOCK) {
            SharedPreferences prefs = context.getSharedPreferences(
                OddsAlarmService.PREFS_NAME,
                Context.MODE_PRIVATE
            );
            alarmsJson = prefs.getString(OddsAlarmService.KEY_ALARMS_JSON, "");
            historyJson = prefs.getString(OddsAlarmService.KEY_HISTORY_JSON, "[]");
            lastBgUpdateTs = prefs.getLong(OddsAlarmService.KEY_LAST_BG_UPDATE_TS, 0L);
            if (!"[]".equals(historyJson)) {
                prefs.edit().putString(OddsAlarmService.KEY_HISTORY_JSON, "[]").apply();
            }
        }

        JSObject ret = new JSObject();
        ret.put("alarmsJson", alarmsJson);
        ret.put("historyJson", historyJson);
        ret.put("lastBgUpdateTs", lastBgUpdateTs);
        ret.put("running", OddsAlarmService.isServiceRunning);
        ret.put("ringing", OddsAlarmService.isAlarmRinging);
        call.resolve(ret);
    }

    @PluginMethod
    public void stopAlarmSound(PluginCall call) {
        Context context = getContext();
        OddsAlarmService.silenceAlarmNow(context);
        if (OddsAlarmService.isServiceRunning && !OddsAlarmService.hasActiveAlarms(context)) {
            Intent stopIntent = new Intent(context, OddsAlarmService.class);
            stopIntent.setAction(OddsAlarmService.ACTION_STOP_ALARM);
            try {
                context.startService(stopIntent);
            } catch (Exception ignored) {
                // Ignore if service cannot be started in current background state
            }
        }

        JSObject ret = new JSObject();
        ret.put("ringing", OddsAlarmService.isAlarmRinging);
        call.resolve(ret);
    }

    @PluginMethod
    public void getBackgroundStatus(PluginCall call) {
        Context context = getContext();
        JSObject ret = new JSObject();
        ret.put("running", OddsAlarmService.isServiceRunning);
        ret.put("ringing", OddsAlarmService.isAlarmRinging);
        ret.put("activeCount", OddsAlarmService.countActiveAlarms(context));
        ret.put("ignoringBatteryOptimizations", isIgnoringBatteryOptimizations(context));
        ret.put("notificationsEnabled", areNotificationsEnabled(context));
        call.resolve(ret);
    }

    @PluginMethod
    public void requestIgnoreBatteryOptimizations(PluginCall call) {
        Context context = getContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            try {
                Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                intent.setData(Uri.parse("package:" + context.getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                context.startActivity(intent);
            } catch (Exception e) {
                try {
                    Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                    fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    context.startActivity(fallback);
                } catch (Exception ignored) {
                    // Settings activity unavailable
                }
            }
        }
        JSObject ret = new JSObject();
        ret.put("ignoringBatteryOptimizations", isIgnoringBatteryOptimizations(context));
        call.resolve(ret);
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        Context context = getContext();
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.parse("package:" + context.getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
        } catch (Exception ignored) {
            // Settings activity unavailable
        }
        call.resolve();
    }
}
