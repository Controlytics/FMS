package com.digilog.filtermanagement;

import android.os.Bundle;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.Bridge;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Register the RFID plugin BEFORE super.onCreate so the bridge picks it up
        registerPlugin(RfidPlugin.class);
        // Finds the API on the LAN after a DHCP address change (AUTO-IP-RECOVERY-PLAN)
        registerPlugin(ServerScanPlugin.class);
        // Tells the page when a USB reader makes Android hide the on-screen keyboard
        registerPlugin(KeyboardPlugin.class);
        super.onCreate(savedInstanceState);
    }

    @Override
    public void onStart() {
        super.onStart();
        Bridge bridge = getBridge();
        if (bridge != null) {
            WebView webView = bridge.getWebView();
            if (webView != null) {
                // No http content inside the https app (FE-01, 2026-12-10). This was
                // ALWAYS_ALLOW for an http API; the API is https-only now.
                webView.getSettings().setMixedContentMode(android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW);
                // Allow DOM storage for offline cache
                webView.getSettings().setDomStorageEnabled(true);
            }
        }
    }
}
