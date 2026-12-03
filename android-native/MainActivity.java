package com.oddsbell.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(OddsBackgroundPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
