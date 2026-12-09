package com.oddsbell.app;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.graphics.Color;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.SystemClock;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;
import androidx.core.app.NotificationCompat;
import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

public class OddsAlarmService extends Service {
    public static final String PREFS_NAME = "oddsbell_bg_prefs";
    public static final String KEY_API_KEY = "odds_api_key";
    public static final String KEY_NTFY_TOPIC = "ntfy_topic";
    public static final String KEY_ALARMS_JSON = "alarms_json";
    public static final String KEY_HISTORY_JSON = "history_json";
    public static final String KEY_SOUND_ENABLED = "sound_enabled";
    public static final String KEY_LAST_BG_UPDATE_TS = "last_bg_update_ts";

    public static final String ACTION_SYNC = "com.oddsbell.app.ACTION_SYNC";
    public static final String ACTION_STOP_ALARM = "com.oddsbell.app.ACTION_STOP_ALARM";
    public static final String ACTION_STOP_SERVICE = "com.oddsbell.app.ACTION_STOP_SERVICE";

    public static final Object STATE_LOCK = new Object();
    public static volatile boolean isServiceRunning = false;
    public static volatile boolean isAlarmRinging = false;

    private static final String CHANNEL_STATUS_ID = "oddsbell_monitor_bg";
    private static final String CHANNEL_ALARM_ID = "oddsbell_alarms";
    private static final int STATUS_NOTIF_ID = 7001;
    private static final int ALARM_NOTIF_BASE_ID = 7100;

    private static final String ODDS_API_BASE = "https://raspy-mud-6530.cineandseries360.workers.dev";
    private static final String CREX_EXCHANGE_BOOKMAKERS = "betfair_ex_uk,betfair_ex_eu,betfair_ex_au";
    private static final String NTFY_BASE = "https://ntfy.sh";
    private static final long CACHE_TTL_MS = 800L;

    private static MediaPlayer activeMediaPlayer = null;
    private static Vibrator activeVibrator = null;
    private static final Object AUDIO_LOCK = new Object();

    private ScheduledExecutorService scheduler;
    private final Map<String, CachedEvents> sportCache = new HashMap<>();
    private volatile boolean tickBusy = false;
    private String lastStatusSummary = "";

    private static class CachedEvents {
        final long ts;
        final JSONArray events;

        CachedEvents(long ts, JSONArray events) {
            this.ts = ts;
            this.events = events;
        }
    }

    private static class PriceCandidate {
        final double price;
        final String bookmaker;

        PriceCandidate(double price, String bookmaker) {
            this.price = price;
            this.bookmaker = bookmaker;
        }
    }

    public static int countActiveAlarms(Context context) {
        synchronized (STATE_LOCK) {
            SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
            String raw = prefs.getString(KEY_ALARMS_JSON, "[]");
            try {
                JSONArray arr = new JSONArray(raw);
                int count = 0;
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject obj = arr.optJSONObject(i);
                    if (obj == null) continue;
                    String status = obj.optString("status", "");
                    if ("watching".equals(status) || "scheduled".equals(status)) {
                        count++;
                    }
                }
                return count;
            } catch (Exception e) {
                return 0;
            }
        }
    }

    public static boolean hasActiveAlarms(Context context) {
        return countActiveAlarms(context) > 0;
    }

    public static void silenceAlarmNow(Context context) {
        synchronized (AUDIO_LOCK) {
            if (activeMediaPlayer != null) {
                try {
                    if (activeMediaPlayer.isPlaying()) {
                        activeMediaPlayer.stop();
                    }
                } catch (Exception ignored) {}
                try {
                    activeMediaPlayer.release();
                } catch (Exception ignored) {}
                activeMediaPlayer = null;
            }
            if (activeVibrator != null) {
                try {
                    activeVibrator.cancel();
                } catch (Exception ignored) {}
                activeVibrator = null;
            }
            isAlarmRinging = false;
        }

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager vm = (VibratorManager) context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                if (vm != null) {
                    vm.cancel();
                    vm.getDefaultVibrator().cancel();
                }
            }
            Vibrator v = (Vibrator) context.getSystemService(Context.VIBRATOR_SERVICE);
            if (v != null) {
                v.cancel();
            }
        } catch (Exception ignored) {}

        try {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                for (int i = 0; i < 20; i++) {
                    nm.cancel(ALARM_NOTIF_BASE_ID + i);
                }
            }
        } catch (Exception ignored) {}
    }

    public static void pauseTriggeredAlarmsInPrefs(Context context) {
        synchronized (STATE_LOCK) {
            SharedPreferences prefs = context.getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
            String raw = prefs.getString(KEY_ALARMS_JSON, "[]");
            try {
                JSONArray arr = new JSONArray(raw);
                boolean modified = false;
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject obj = arr.optJSONObject(i);
                    if (obj == null) continue;
                    if ("triggered".equals(obj.optString("status", ""))) {
                        obj.put("status", "paused");
                        obj.put("nextCheckAt", JSONObject.NULL);
                        modified = true;
                    }
                }
                if (modified) {
                    prefs
                        .edit()
                        .putString(KEY_ALARMS_JSON, arr.toString())
                        .putLong(KEY_LAST_BG_UPDATE_TS, System.currentTimeMillis())
                        .apply();
                }
            } catch (Exception ignored) {}
        }
    }

    private boolean isAlarmPausedInPrefs(String alarmId) {
        if (alarmId == null || alarmId.isEmpty()) return false;
        synchronized (STATE_LOCK) {
            SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
            String raw = prefs.getString(KEY_ALARMS_JSON, "[]");
            try {
                JSONArray arr = new JSONArray(raw);
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject obj = arr.optJSONObject(i);
                    if (obj != null && alarmId.equals(obj.optString("id", ""))) {
                        String st = obj.optString("status", "");
                        return "paused".equals(st) || "expired".equals(st);
                    }
                }
            } catch (Exception ignored) {}
        }
        return false;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        ensureNotificationChannels();
        isServiceRunning = true;
        startForegroundSafe(buildStatusNotification("Background odds watcher active"));
        scheduler = Executors.newSingleThreadScheduledExecutor();
        scheduler.scheduleWithFixedDelay(this::runPollTickSafe, 500, 500, TimeUnit.MILLISECONDS);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        ensureNotificationChannels();
        String action = intent != null ? intent.getAction() : ACTION_SYNC;

        if (ACTION_STOP_ALARM.equals(action)) {
            silenceAlarmNow(this);
            pauseTriggeredAlarmsInPrefs(this);
            if (!hasActiveAlarms(this)) {
                stopForeground(true);
                stopSelf();
                return START_NOT_STICKY;
            }
        } else if (ACTION_STOP_SERVICE.equals(action)) {
            silenceAlarmNow(this);
            if (!hasActiveAlarms(this)) {
                stopForeground(true);
                stopSelf();
                return START_NOT_STICKY;
            }
        }

        int active = countActiveAlarms(this);
        if (active == 0 && !isAlarmRinging) {
            stopForeground(true);
            stopSelf();
            return START_NOT_STICKY;
        }

        String text = active == 1
            ? "Watching 1 active odds alarm in background"
            : "Watching " + active + " active odds alarms in background";
        startForegroundSafe(buildStatusNotification(text));

        if (scheduler != null && !scheduler.isShutdown()) {
            scheduler.execute(this::runPollTickSafe);
        }

        return START_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        super.onTaskRemoved(rootIntent);
        if (hasActiveAlarms(this)) {
            try {
                Intent restartIntent = new Intent(getApplicationContext(), OddsAlarmService.class);
                restartIntent.setAction(ACTION_SYNC);
                int flags = PendingIntent.FLAG_ONE_SHOT;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    flags |= PendingIntent.FLAG_IMMUTABLE;
                }
                PendingIntent pi = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    ? PendingIntent.getForegroundService(
                        getApplicationContext(),
                        7009,
                        restartIntent,
                        flags
                    )
                    : PendingIntent.getService(
                        getApplicationContext(),
                        7009,
                        restartIntent,
                        flags
                    );
                AlarmManager am = (AlarmManager) getSystemService(Context.ALARM_SERVICE);
                if (am != null) {
                    am.set(
                        AlarmManager.ELAPSED_REALTIME_WAKEUP,
                        SystemClock.elapsedRealtime() + 1500L,
                        pi
                    );
                }
            } catch (Exception ignored) {}
        }
    }

    @Override
    public void onDestroy() {
        isServiceRunning = false;
        if (scheduler != null) {
            scheduler.shutdownNow();
            scheduler = null;
        }
        if (!hasActiveAlarms(this)) {
            silenceAlarmNow(this);
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void startForegroundSafe(Notification notification) {
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(
                    STATUS_NOTIF_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
                );
            } else {
                startForeground(STATUS_NOTIF_ID, notification);
            }
        } catch (Exception e) {
            try {
                startForeground(STATUS_NOTIF_ID, notification);
            } catch (Exception ignored) {}
        }
    }

    private void ensureNotificationChannels() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm == null) return;

        NotificationChannel statusChannel = new NotificationChannel(
            CHANNEL_STATUS_ID,
            "Odds Bell Background Watcher",
            NotificationManager.IMPORTANCE_LOW
        );
        statusChannel.setDescription("Keeps your live odds alarms watching even when the app is closed.");
        statusChannel.setShowBadge(false);
        nm.createNotificationChannel(statusChannel);

        NotificationChannel alarmChannel = new NotificationChannel(
            CHANNEL_ALARM_ID,
            "OddsBell Target Alerts",
            NotificationManager.IMPORTANCE_HIGH
        );
        alarmChannel.setDescription("High-priority alerts when watched teams reach your target odds.");
        alarmChannel.enableVibration(true);
        alarmChannel.setVibrationPattern(new long[] { 0, 500, 250, 500, 250, 700 });
        alarmChannel.enableLights(true);
        alarmChannel.setLightColor(Color.parseColor("#10B981"));
        alarmChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        Uri alarmUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
        if (alarmUri == null) {
            alarmUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
        }
        if (alarmUri != null) {
            AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_ALARM)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build();
            alarmChannel.setSound(alarmUri, attrs);
        }
        nm.createNotificationChannel(alarmChannel);
    }

    private PendingIntent buildOpenAppPendingIntent() {
        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getActivity(this, 7002, launchIntent, flags);
    }

    private PendingIntent buildStopAlarmPendingIntent() {
        Intent stopIntent = new Intent(this, OddsAlarmService.class);
        stopIntent.setAction(ACTION_STOP_ALARM);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getService(this, 7003, stopIntent, flags);
    }

    private Notification buildStatusNotification(String contentText) {
        int smallIcon = getApplicationInfo().icon;
        if (smallIcon == 0) smallIcon = android.R.drawable.ic_lock_idle_alarm;
        return new NotificationCompat.Builder(this, CHANNEL_STATUS_ID)
            .setSmallIcon(smallIcon)
            .setContentTitle("Odds Bell Active")
            .setContentText(contentText)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(buildOpenAppPendingIntent())
            .build();
    }

    private void updateStatusNotification(String contentText) {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(STATUS_NOTIF_ID, buildStatusNotification(contentText));
        }
    }

    private void runPollTickSafe() {
        if (tickBusy) return;
        tickBusy = true;
        PowerManager.WakeLock wakeLock = null;
        try {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "OddsBell:BgPoll");
                wakeLock.acquire(25_000L);
            }
            runPollTick();
        } catch (Exception ignored) {
            // Keep scheduler alive on transient network errors
        } finally {
            if (wakeLock != null && wakeLock.isHeld()) {
                try {
                    wakeLock.release();
                } catch (Exception ignored) {}
            }
            tickBusy = false;
        }
    }

    private void runPollTick() {
        String apiKey;
        String defaultNtfyTopic;
        boolean soundEnabled;
        JSONArray alarms;

        synchronized (STATE_LOCK) {
            SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
            apiKey = prefs.getString(KEY_API_KEY, "").trim();
            defaultNtfyTopic = prefs.getString(KEY_NTFY_TOPIC, "").trim();
            soundEnabled = prefs.getBoolean(KEY_SOUND_ENABLED, true);
            String raw = prefs.getString(KEY_ALARMS_JSON, "[]");
            try {
                alarms = new JSONArray(raw);
            } catch (Exception e) {
                alarms = new JSONArray();
            }
        }

        long now = System.currentTimeMillis();
        boolean stateChanged = false;
        List<JSONObject> newHistoryEntries = new ArrayList<>();
        List<Integer> dueIndices = new ArrayList<>();
        int watchingCount = 0;
        int scheduledCount = 0;

        for (int i = 0; i < alarms.length(); i++) {
            JSONObject alarm = alarms.optJSONObject(i);
            if (alarm == null) continue;
            String status = alarm.optString("status", "");
            long scheduleStartAt = alarm.isNull("scheduleStartAt") ? -1L : alarm.optLong("scheduleStartAt", -1L);
            long expiresAt = alarm.isNull("expiresAt") ? -1L : alarm.optLong("expiresAt", -1L);

            if ("scheduled".equals(status) && scheduleStartAt > 0 && scheduleStartAt <= now) {
                stateChanged = true;
                try {
                    if (expiresAt > 0 && expiresAt <= now) {
                        alarm.put("status", "expired");
                        alarm.put("nextCheckAt", JSONObject.NULL);
                    } else {
                        alarm.put("status", "watching");
                        alarm.put("nextCheckAt", now);
                        status = "watching";
                        newHistoryEntries.add(makeHistoryEntry(
                            alarm.optString("id", ""),
                            alarm.optString("team", ""),
                            "started",
                            "Scheduled checking window started — watching live odds in background.",
                            alarm.isNull("currentPrice") ? null : alarm.optDouble("currentPrice"),
                            alarm.optDouble("targetOdds", 0)
                        ));
                    }
                } catch (Exception ignored) {}
            }

            if ("watching".equals(status) && expiresAt > 0 && expiresAt <= now) {
                stateChanged = true;
                try {
                    alarm.put("status", "expired");
                    alarm.put("nextCheckAt", JSONObject.NULL);
                    status = "expired";
                    newHistoryEntries.add(makeHistoryEntry(
                        alarm.optString("id", ""),
                        alarm.optString("team", ""),
                        "expired",
                        "Checking window ended — background polling stopped automatically.",
                        alarm.isNull("currentPrice") ? null : alarm.optDouble("currentPrice"),
                        alarm.optDouble("targetOdds", 0)
                    ));
                } catch (Exception ignored) {}
            }

            if ("watching".equals(status)) {
                watchingCount++;
                long nextCheckAt = alarm.isNull("nextCheckAt") ? 0L : alarm.optLong("nextCheckAt", 0L);
                if (nextCheckAt <= now) {
                    dueIndices.add(i);
                }
            } else if ("scheduled".equals(status)) {
                scheduledCount++;
            }
        }

        if (watchingCount == 0 && scheduledCount == 0 && !isAlarmRinging) {
            if (stateChanged || !newHistoryEntries.isEmpty()) {
                saveStateBack(alarms, newHistoryEntries);
            }
            stopForeground(true);
            stopSelf();
            return;
        }

        if (!apiKey.isEmpty() && !dueIndices.isEmpty()) {
            for (int idx : dueIndices) {
                JSONObject alarm = alarms.optJSONObject(idx);
                if (alarm == null) continue;
                boolean evaluated = evaluateAlarm(alarm, apiKey, defaultNtfyTopic, soundEnabled, newHistoryEntries);
                if (evaluated) {
                    stateChanged = true;
                }
            }
        }

        // Recount after evaluation
        int postWatching = 0;
        int postScheduled = 0;
        for (int i = 0; i < alarms.length(); i++) {
            JSONObject alarm = alarms.optJSONObject(i);
            if (alarm == null) continue;
            String s = alarm.optString("status", "");
            if ("watching".equals(s)) postWatching++;
            else if ("scheduled".equals(s)) postScheduled++;
        }

        if (stateChanged || !newHistoryEntries.isEmpty()) {
            saveStateBack(alarms, newHistoryEntries);
        }

        if (postWatching == 0 && postScheduled == 0 && !isAlarmRinging) {
            stopForeground(true);
            stopSelf();
            return;
        }

        String summary;
        if (postWatching > 0) {
            summary = "Watching " + postWatching + (postWatching == 1 ? " team" : " teams")
                + (postScheduled > 0 ? " · " + postScheduled + " scheduled" : "")
                + (apiKey.isEmpty() ? " (API key needed)" : " · Works when closed");
        } else {
            summary = postScheduled + (postScheduled == 1 ? " scheduled alarm" : " scheduled alarms") + " waiting";
        }
        if (!summary.equals(lastStatusSummary)) {
            lastStatusSummary = summary;
            updateStatusNotification(summary);
        }
    }

    private void saveStateBack(JSONArray updatedAlarms, List<JSONObject> newHistoryEntries) {
        synchronized (STATE_LOCK) {
            SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
            // Re-read current stored alarms so we don't clobber newly added/deleted alarms from UI while polling
            String currentRaw = prefs.getString(KEY_ALARMS_JSON, "[]");
            JSONArray merged = updatedAlarms;
            try {
                JSONArray currentArr = new JSONArray(currentRaw);
                Map<String, JSONObject> updatedById = new HashMap<>();
                for (int i = 0; i < updatedAlarms.length(); i++) {
                    JSONObject u = updatedAlarms.optJSONObject(i);
                    if (u != null && u.has("id")) {
                        updatedById.put(u.optString("id"), u);
                    }
                }
                JSONArray out = new JSONArray();
                for (int i = 0; i < currentArr.length(); i++) {
                    JSONObject cur = currentArr.optJSONObject(i);
                    if (cur == null) continue;
                    String id = cur.optString("id", "");
                    String curStatus = cur.optString("status", "");
                    JSONObject upd = updatedById.get(id);
                    // Preserve user pause/acknowledge made while HTTP call was in flight
                    if (upd != null && !"paused".equals(curStatus)) {
                        out.put(upd);
                    } else {
                        out.put(cur);
                    }
                }
                merged = out;
            } catch (Exception ignored) {}

            JSONArray histArr;
            try {
                histArr = new JSONArray(prefs.getString(KEY_HISTORY_JSON, "[]"));
            } catch (Exception e) {
                histArr = new JSONArray();
            }
            for (JSONObject entry : newHistoryEntries) {
                histArr.put(entry);
            }

            prefs
                .edit()
                .putString(KEY_ALARMS_JSON, merged.toString())
                .putString(KEY_HISTORY_JSON, histArr.toString())
                .putLong(KEY_LAST_BG_UPDATE_TS, System.currentTimeMillis())
                .apply();
        }
    }

    private boolean evaluateAlarm(
        JSONObject alarm,
        String apiKey,
        String defaultNtfyTopic,
        boolean soundEnabled,
        List<JSONObject> newHistoryEntries
    ) {
        long now = System.currentTimeMillis();
        int pollIntervalSec = Math.max(1, alarm.optInt("pollIntervalSec", 5));
        try {
            alarm.put("lastCheckedAt", now);
            alarm.put("nextCheckAt", now + pollIntervalSec * 1000L);
        } catch (Exception ignored) {}

        String team = alarm.optString("team", "").trim();
        if (team.isEmpty()) return true;

        String side = "lay".equals(alarm.optString("side", "back")) ? "lay" : "back";
        boolean exchangeOnly = alarm.optBoolean("exchangeOnly", true);
        double targetOdds = alarm.optDouble("targetOdds", 1.30);
        String sportKey = alarm.optString("resolvedSportKey", "");
        if (sportKey.isEmpty()) {
            String rawSport = alarm.optString("sportKey", "auto_cricket");
            if (!"auto_cricket".equals(rawSport)) {
                sportKey = rawSport;
            }
        }

        try {
            JSONArray events = null;
            if (sportKey.isEmpty()) {
                JSONArray sports = httpGetJsonArray(ODDS_API_BASE + "/sports?apiKey=" + encode(apiKey));
                String needle = team.toLowerCase(Locale.US);
                for (int i = 0; i < sports.length(); i++) {
                    JSONObject s = sports.optJSONObject(i);
                    if (s == null || !s.optBoolean("active", false)) continue;
                    String key = s.optString("key", "");
                    if (!key.startsWith("cricket")) continue;
                    try {
                        JSONArray evs = fetchSportOdds(key, apiKey, exchangeOnly, true);
                        if (hasTeamMatch(evs, needle)) {
                            sportKey = key;
                            alarm.put("resolvedSportKey", key);
                            alarm.put("resolvedSportTitle", s.optString("title", key));
                            events = evs;
                            break;
                        }
                    } catch (Exception ignored) {}
                }
                if (sportKey.isEmpty() || events == null) {
                    alarm.put("lastError", "No active cricket match found for \"" + team + "\" right now.");
                    return true;
                }
            }

            if (events == null) {
                events = fetchSportOdds(sportKey, apiKey, exchangeOnly, "lay".equals(side));
            }

            JSONObject liveEvent = findMatchingEvent(events, alarm, team);
            if (liveEvent == null) {
                alarm.put("lastError", "No active match listed for \"" + team + "\" right now.");
                return true;
            }

            String home = liveEvent.optString("home_team", "");
            String away = liveEvent.optString("away_team", "");
            alarm.put("eventId", liveEvent.optString("id", ""));
            if (!home.isEmpty() && !away.isEmpty()) {
                alarm.put("matchLabel", home + " vs " + away);
            }
            String commenceTime = liveEvent.optString("commence_time", "");
            if (!commenceTime.isEmpty()) {
                alarm.put("commenceTime", commenceTime);
            }
            String sportTitle = liveEvent.optString("sport_title", "");
            if (!sportTitle.isEmpty()) {
                alarm.put("resolvedSportTitle", sportTitle);
            }

            PriceCandidate best = extractBestPrice(liveEvent, team, side);
            if (best == null) {
                alarm.put("lastError", "No " + side + " price available right now (market suspended or unlisted).");
                return true;
            }

            alarm.put("lastError", JSONObject.NULL);
            alarm.put("currentPrice", best.price);
            alarm.put("bestBookmaker", best.bookmaker);

            JSONArray historyArr = alarm.optJSONArray("priceHistory");
            if (historyArr == null) historyArr = new JSONArray();
            JSONObject point = new JSONObject();
            point.put("ts", now);
            point.put("price", best.price);
            point.put("source", best.bookmaker);
            historyArr.put(point);
            if (historyArr.length() > 48) {
                JSONArray trimmed = new JSONArray();
                for (int i = historyArr.length() - 48; i < historyArr.length(); i++) {
                    trimmed.put(historyArr.get(i));
                }
                historyArr = trimmed;
            }
            alarm.put("priceHistory", historyArr);

            String direction = alarm.optString("direction", "auto");
            String resolvedDir = alarm.optString("resolvedDirection", "");
            if ("down".equals(direction) || "up".equals(direction)) {
                resolvedDir = direction;
                alarm.put("resolvedDirection", resolvedDir);
            } else if (resolvedDir.isEmpty()) {
                resolvedDir = best.price > targetOdds ? "down" : "up";
                alarm.put("resolvedDirection", resolvedDir);
            }

            boolean isHit = "down".equals(resolvedDir)
                ? best.price <= targetOdds
                : best.price >= targetOdds;

            if (isHit && "watching".equals(alarm.optString("status", ""))) {
                String alarmId = alarm.optString("id", "");
                if (isAlarmPausedInPrefs(alarmId)) {
                    alarm.put("status", "paused");
                    alarm.put("nextCheckAt", JSONObject.NULL);
                    return true;
                }
                alarm.put("status", "triggered");
                alarm.put("triggeredAt", now);
                alarm.put("triggeredPrice", best.price);
                alarm.put("nextCheckAt", JSONObject.NULL);

                String priceStr = String.format(Locale.US, "%.2f", best.price);
                String targetStr = String.format(Locale.US, "%.2f", targetOdds);
                String title = team + " odds " + priceStr;
                String msg = team + " (" + side.toUpperCase(Locale.US) + ") reached " + priceStr
                    + " — target " + targetStr + " hit on " + best.bookmaker + ".";

                newHistoryEntries.add(makeHistoryEntry(
                    alarmId,
                    team,
                    "triggered",
                    msg,
                    best.price,
                    targetOdds
                ));

                fireTriggeredNotification(alarm, title, msg, soundEnabled);

                String alarmTopic = alarm.optString("ntfyTopic", "").trim();
                String topic = !alarmTopic.isEmpty() ? alarmTopic : defaultNtfyTopic;
                if (!topic.isEmpty()) {
                    String clickUrl = alarm.optString("bookmakerUrl", "").trim();
                    boolean sent = sendNtfyPush(topic, title, msg, clickUrl);
                    newHistoryEntries.add(makeHistoryEntry(
                        alarm.optString("id", ""),
                        team,
                        sent ? "ntfy_sent" : "ntfy_failed",
                        sent
                            ? "Background phone push sent to ntfy.sh/" + topic
                            : "Background phone push failed for ntfy.sh/" + topic,
                        best.price,
                        targetOdds
                    ));
                }
            }

            return true;
        } catch (Exception e) {
            String message = e.getMessage() != null ? e.getMessage() : "Failed to fetch live odds";
            try {
                alarm.put("lastError", message);
                if (message.contains("401")) {
                    alarm.put("status", "error");
                    alarm.put("nextCheckAt", JSONObject.NULL);
                } else if (message.contains("429")) {
                    alarm.put("nextCheckAt", System.currentTimeMillis() + Math.max(pollIntervalSec * 1000L, 10_000L));
                }
            } catch (Exception ignored) {}
            newHistoryEntries.add(makeHistoryEntry(
                alarm.optString("id", ""),
                team,
                "api_error",
                message,
                null,
                targetOdds
            ));
            return true;
        }
    }

    private void fireTriggeredNotification(
        JSONObject alarm,
        String title,
        String body,
        boolean soundEnabled
    ) {
        if (soundEnabled) {
            startAlarmSoundAndVibration();
        }

        int smallIcon = getApplicationInfo().icon;
        if (smallIcon == 0) smallIcon = android.R.drawable.ic_lock_idle_alarm;

        int notifId = ALARM_NOTIF_BASE_ID + Math.abs(alarm.optString("id", "alarm").hashCode() % 20);
        PendingIntent openPi = buildOpenAppPendingIntent();
        PendingIntent stopPi = buildStopAlarmPendingIntent();

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ALARM_ID)
            .setSmallIcon(smallIcon)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setAutoCancel(true)
            .setContentIntent(openPi)
            .addAction(android.R.drawable.ic_lock_silent_mode, "Silence Alarm", stopPi);

        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(notifId, builder.build());
        }
    }

    private void startAlarmSoundAndVibration() {
        synchronized (AUDIO_LOCK) {
            if (activeMediaPlayer != null) {
                try {
                    if (activeMediaPlayer.isPlaying()) return;
                } catch (Exception ignored) {}
            }
            try {
                Uri alarmUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
                if (alarmUri == null) {
                    alarmUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
                }
                if (alarmUri == null) {
                    alarmUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
                }
                if (alarmUri != null) {
                    MediaPlayer mp = new MediaPlayer();
                    mp.setAudioAttributes(
                        new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ALARM)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build()
                    );
                    mp.setDataSource(this, alarmUri);
                    mp.setLooping(true);
                    mp.prepare();
                    mp.start();
                    activeMediaPlayer = mp;
                    isAlarmRinging = true;
                }
            } catch (Exception ignored) {}
        }

        try {
            long[] pattern = new long[] { 0, 500, 300, 500, 300, 800 };
            Vibrator targetVibrator = null;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager vm = (VibratorManager) getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                if (vm != null) {
                    targetVibrator = vm.getDefaultVibrator();
                }
            }
            if (targetVibrator == null) {
                targetVibrator = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            }
            if (targetVibrator != null && targetVibrator.hasVibrator()) {
                synchronized (AUDIO_LOCK) {
                    activeVibrator = targetVibrator;
                }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    targetVibrator.vibrate(VibrationEffect.createWaveform(pattern, 0));
                } else {
                    targetVibrator.vibrate(pattern, 0);
                }
            }
        } catch (Exception ignored) {}
    }

    private JSONArray fetchSportOdds(
        String sportKey,
        String apiKey,
        boolean exchangeOnly,
        boolean includeLay
    ) throws Exception {
        String cacheKey = sportKey + ":" + (exchangeOnly ? "ex" : "all") + ":" + (includeLay && exchangeOnly ? "lay" : "h2h");
        long now = System.currentTimeMillis();
        CachedEvents cached = sportCache.get(cacheKey);
        if (cached != null && now - cached.ts < CACHE_TTL_MS) {
            return cached.events;
        }

        String markets = (includeLay && exchangeOnly) ? "h2h,h2h_lay" : "h2h";
        StringBuilder sb = new StringBuilder();
        sb.append(ODDS_API_BASE).append("/sports/").append(encode(sportKey)).append("/odds");
        sb.append("?apiKey=").append(encode(apiKey));
        sb.append("&markets=").append(encode(markets));
        sb.append("&oddsFormat=decimal");
        if (exchangeOnly) {
            sb.append("&bookmakers=").append(encode(CREX_EXCHANGE_BOOKMAKERS));
        } else {
            sb.append("&regions=uk,eu,au");
        }

        JSONArray events = httpGetJsonArray(sb.toString());
        sportCache.put(cacheKey, new CachedEvents(System.currentTimeMillis(), events));
        return events;
    }

    private JSONArray httpGetJsonArray(String urlStr) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(15000);
            conn.setReadTimeout(18000);
            conn.setRequestProperty("Accept", "application/json");
            conn.setRequestProperty("User-Agent", "OddsBell-Android/1.0");

            int code = conn.getResponseCode();
            InputStream stream = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
            String body = readStream(stream);

            if (code == 401) {
                throw new Exception("Invalid ODDS_API_KEY (401 Unauthorized).");
            }
            if (code == 429) {
                throw new Exception("The Odds API rate limit or monthly quota reached (429).");
            }
            if (code < 200 || code >= 300) {
                throw new Exception("The Odds API error (" + code + ")");
            }
            if (body.trim().startsWith("<")) {
                throw new Exception("Odds feed returned an unexpected HTML response. Retrying shortly.");
            }
            return new JSONArray(body);
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private boolean sendNtfyPush(String topic, String title, String message, String clickUrl) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(NTFY_BASE + "/" + encode(topic));
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setDoOutput(true);
            conn.setConnectTimeout(10000);
            conn.setReadTimeout(12000);
            conn.setRequestProperty("Title", title.length() > 120 ? title.substring(0, 120) : title);
            conn.setRequestProperty("Priority", "5");
            conn.setRequestProperty("Tags", "rotating_light");
            conn.setRequestProperty("Content-Type", "text/plain; charset=utf-8");
            if (clickUrl != null && clickUrl.startsWith("https://")) {
                conn.setRequestProperty("Click", clickUrl);
            }
            byte[] payload = (message.length() > 500 ? message.substring(0, 500) : message)
                .getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(payload);
            }
            int code = conn.getResponseCode();
            return code >= 200 && code < 300;
        } catch (Exception e) {
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private boolean hasTeamMatch(JSONArray events, String needleLower) {
        for (int i = 0; i < events.length(); i++) {
            JSONObject ev = events.optJSONObject(i);
            if (ev == null) continue;
            String home = ev.optString("home_team", "").toLowerCase(Locale.US);
            String away = ev.optString("away_team", "").toLowerCase(Locale.US);
            if (home.contains(needleLower) || away.contains(needleLower)) {
                return true;
            }
        }
        return false;
    }

    private JSONObject findMatchingEvent(JSONArray events, JSONObject alarm, String team) {
        String eventId = alarm.optString("eventId", "");
        if (!eventId.isEmpty()) {
            for (int i = 0; i < events.length(); i++) {
                JSONObject ev = events.optJSONObject(i);
                if (ev != null && eventId.equals(ev.optString("id", ""))) {
                    return ev;
                }
            }
        }

        String matchLabel = alarm.optString("matchLabel", "").trim().toLowerCase(Locale.US);
        if (!matchLabel.isEmpty()) {
            for (int i = 0; i < events.length(); i++) {
                JSONObject ev = events.optJSONObject(i);
                if (ev == null) continue;
                String a = (ev.optString("home_team", "") + " vs " + ev.optString("away_team", "")).toLowerCase(Locale.US);
                String b = (ev.optString("away_team", "") + " vs " + ev.optString("home_team", "")).toLowerCase(Locale.US);
                if (matchLabel.equals(a) || matchLabel.equals(b)) {
                    return ev;
                }
            }
        }

        String needle = team.toLowerCase(Locale.US);
        List<JSONObject> matches = new ArrayList<>();
        for (int i = 0; i < events.length(); i++) {
            JSONObject ev = events.optJSONObject(i);
            if (ev == null) continue;
            String home = ev.optString("home_team", "").toLowerCase(Locale.US);
            String away = ev.optString("away_team", "").toLowerCase(Locale.US);
            if (home.contains(needle) || away.contains(needle)) {
                matches.add(ev);
            }
        }
        if (matches.isEmpty()) return null;
        Collections.sort(matches, Comparator.comparing(ev -> ev.optString("commence_time", "")));
        return matches.get(0);
    }

    private PriceCandidate extractBestPrice(JSONObject event, String team, String side) {
        String targetMarket = "lay".equals(side) ? "h2h_lay" : "h2h";
        String needle = team.toLowerCase(Locale.US);
        List<PriceCandidate> candidates = new ArrayList<>();

        JSONArray bookmakers = event.optJSONArray("bookmakers");
        if (bookmakers == null) return null;

        for (int i = 0; i < bookmakers.length(); i++) {
            JSONObject b = bookmakers.optJSONObject(i);
            if (b == null) continue;
            String bTitle = b.optString("title", b.optString("key", "Exchange"));
            JSONArray markets = b.optJSONArray("markets");
            if (markets == null) continue;
            for (int j = 0; j < markets.length(); j++) {
                JSONObject m = markets.optJSONObject(j);
                if (m == null || !targetMarket.equals(m.optString("key", ""))) continue;
                JSONArray outcomes = m.optJSONArray("outcomes");
                if (outcomes == null) continue;
                for (int k = 0; k < outcomes.length(); k++) {
                    JSONObject o = outcomes.optJSONObject(k);
                    if (o == null) continue;
                    String name = o.optString("name", "").toLowerCase(Locale.US);
                    if (name.contains(needle) && o.has("price") && !o.isNull("price")) {
                        double price = o.optDouble("price", Double.NaN);
                        if (!Double.isNaN(price) && price > 0) {
                            candidates.add(new PriceCandidate(price, bTitle));
                        }
                    }
                }
            }
        }

        if (candidates.isEmpty()) return null;
        Collections.sort(candidates, (a, b) -> "lay".equals(side)
            ? Double.compare(a.price, b.price)
            : Double.compare(b.price, a.price));
        return candidates.get(0);
    }

    private JSONObject makeHistoryEntry(
        String alarmId,
        String team,
        String type,
        String message,
        Double price,
        double targetOdds
    ) {
        JSONObject obj = new JSONObject();
        try {
            obj.put("id", UUID.randomUUID().toString());
            obj.put("ts", System.currentTimeMillis());
            obj.put("alarmId", alarmId);
            obj.put("team", team);
            obj.put("type", type);
            obj.put("message", message);
            if (price != null && !Double.isNaN(price)) {
                obj.put("price", price);
            }
            if (targetOdds > 0) {
                obj.put("targetOdds", targetOdds);
            }
        } catch (Exception ignored) {}
        return obj;
    }

    private static String readStream(InputStream stream) throws Exception {
        if (stream == null) return "";
        StringBuilder sb = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                sb.append(line);
            }
        }
        return sb.toString();
    }

    private static String encode(String val) {
        try {
            return URLEncoder.encode(val, "UTF-8");
        } catch (Exception e) {
            return val;
        }
    }
}
