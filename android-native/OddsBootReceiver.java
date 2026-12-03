package com.oddsbell.app;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import androidx.core.content.ContextCompat;

public class OddsBootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (
            Intent.ACTION_BOOT_COMPLETED.equals(action) ||
            Intent.ACTION_MY_PACKAGE_REPLACED.equals(action) ||
            "android.intent.action.QUICKBOOT_POWERON".equals(action)
        ) {
            if (OddsAlarmService.hasActiveAlarms(context)) {
                Intent serviceIntent = new Intent(context, OddsAlarmService.class);
                serviceIntent.setAction(OddsAlarmService.ACTION_SYNC);
                try {
                    ContextCompat.startForegroundService(context, serviceIntent);
                } catch (Exception ignored) {
                    // Android OS may defer background FGS launch on strict OEM boot policies
                }
            }
        }
    }
}
