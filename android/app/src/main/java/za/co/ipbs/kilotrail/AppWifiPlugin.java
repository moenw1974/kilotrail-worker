package za.co.ipbs.kilotrail;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.wifi.WifiNetworkSpecifier;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.PermissionState;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/**
 * Joins a Wi-Fi network for this app only (Android 10+). Android does not give the connection to
 * other apps, and this app's traffic is bound to it while it is up.
 */
@CapacitorPlugin(
    name = "AppWifi",
    permissions = {@Permission(alias = "nearby", strings = {"android.permission.NEARBY_WIFI_DEVICES"})}
)
public class AppWifiPlugin extends Plugin {

    private ConnectivityManager.NetworkCallback callback;
    private String current = "";
    private boolean connected;

    private ConnectivityManager manager() {
        return (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
    }

    @PluginMethod
    public synchronized void connect(PluginCall call) {
        String ssid = call.getString("ssid", "");
        String password = call.getString("password", "");
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || ssid == null || ssid.isEmpty()) {
            answer(call, false);
            return;
        }
        // Android 13 and newer only lets Android list nearby Wi-Fi networks for the app once it holds this permission.
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("nearby") != PermissionState.GRANTED) {
            requestPermissionForAlias("nearby", call, "nearbyResult");
            return;
        }
        String wanted = ssid + "\n" + password;
        if (connected && wanted.equals(current)) {
            answer(call, true);
            return;
        }
        // Wi-Fi switched off on the phone: Android cannot join anything, so say so at once instead of
        // putting up its own window. The app asks again by itself when Wi-Fi comes back on.
        android.net.wifi.WifiManager wm = (android.net.wifi.WifiManager) getContext().getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (wm != null && !wm.isWifiEnabled()) {
            call.resolve(new JSObject().put("connected", false).put("off", true));
            return;
        }
        drop();
        current = wanted;
        try {
            WifiNetworkSpecifier.Builder wifi = new WifiNetworkSpecifier.Builder().setSsid(ssid);
            if (password != null && !password.isEmpty()) wifi.setWpa2Passphrase(password);
            NetworkRequest request = new NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .setNetworkSpecifier(wifi.build())
                .build();
            callback = new ConnectivityManager.NetworkCallback() {
                private boolean answered;

                @Override
                public void onAvailable(Network network) {
                    manager().bindProcessToNetwork(network);
                    connected = true;
                    if (!answered) answer(call, true);
                    answered = true;
                }

                @Override
                public void onLost(Network network) {
                    manager().bindProcessToNetwork(null);
                    connected = false;
                    notifyListeners("lost", new JSObject());
                }

                @Override
                public void onUnavailable() {
                    // Not in range, wrong password, or the person pressed Cancel.
                    if (!answered) answer(call, false);
                    answered = true;
                }
            };
            manager().requestNetwork(request, callback, 120000);
        } catch (IllegalArgumentException | SecurityException e) {
            drop();
            call.reject(e.getMessage());
        }
    }

    @PermissionCallback
    private void nearbyResult(PluginCall call) {
        if (getPermissionState("nearby") == PermissionState.GRANTED) connect(call);
        else answer(call, false);
    }

    @PluginMethod
    public synchronized void release(PluginCall call) {
        drop();
        call.resolve();
    }

    private void drop() {
        if (callback != null) {
            try {
                manager().unregisterNetworkCallback(callback);
            } catch (IllegalArgumentException ignored) {
                // Already gone.
            }
            callback = null;
        }
        manager().bindProcessToNetwork(null);
        connected = false;
        current = "";
    }

    private static void answer(PluginCall call, boolean isConnected) {
        call.resolve(new JSObject().put("connected", isConnected));
    }

    @Override
    protected void handleOnDestroy() {
        drop();
    }
}
