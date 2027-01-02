package jp.miserumirror.tv;

import android.app.Activity;
import android.content.Context;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.SurfaceTexture;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.Surface;
import android.view.TextureView;
import android.view.View;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.NetworkInterface;
import java.net.SocketException;
import java.util.Collections;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import jp.miserumirror.core.ReceiverServer;
import jp.miserumirror.core.Wire;

/** テレビに「コード」を出して待ち、つながったら相手の画面を映す。 */
public final class MainActivity extends Activity
        implements TextureView.SurfaceTextureListener, VideoDecoder.Listener {
    private static final String TAG = "MiseruMirror";

    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService background = Executors.newSingleThreadExecutor();
    private final String code = ReceiverServer.newCode();
    private final VideoDecoder decoder = new VideoDecoder(this);
    private final Runnable refresh = this::refreshAddress;

    private TextureView video;
    private View waiting;
    private TextView address;
    private NsdManager.RegistrationListener registration;
    private WifiManager.MulticastLock multicast;
    private volatile ReceiverServer server;
    private volatile boolean showing;

    // 画面スレッドだけが使う
    private int videoWidth;
    private int videoHeight;
    private int videoTurns;
    private int extraTurns;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        video = new TextureView(this);
        video.setSurfaceTextureListener(this);
        video.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> updateTransform());
        waiting = createWaitingView();
        FrameLayout root = new FrameLayout(this);
        root.addView(video);
        root.addView(waiting);
        setContentView(root);
    }

    @Override protected void onStart() {
        super.onStart();
        String name = deviceName();
        ReceiverServer.Listener listener = new ReceiverServer.Listener() {
            @Override public void onShowing() {
                decoder.reset();
                Log.i(TAG, "showing");
                showing = true;
                ui.post(() -> extraTurns = 0);
            }

            @Override public void onWaiting() {
                Log.i(TAG, "waiting");
                showing = false;
                decoder.reset();
                ui.post(() -> { if (!showing) waiting.setVisibility(View.VISIBLE); });
            }

            @Override public void onFrame(Wire.Frame frame) { decoder.decode(frame); }
        };
        try {
            server = new ReceiverServer(code, ReceiverServer.DEFAULT_PORT, listener);
        } catch (IOException error) {
            Log.e(TAG, "listen", error);
            address.setText(R.string.failed);
            return;
        }
        advertise(name, server.port());
        refreshAddress();
    }

    @Override protected void onStop() {
        super.onStop();
        ui.removeCallbacks(refresh);
        stopAdvertising();
        ReceiverServer current = server;
        server = null;
        showing = false;
        waiting.setVisibility(View.VISIBLE);
        if (current != null) background.execute(current::close);
    }

    @Override protected void onDestroy() {
        super.onDestroy();
        background.shutdown();
    }

    @Override public boolean onKeyDown(int key, KeyEvent event) {
        ReceiverServer current = server;
        if (!showing || current == null) return super.onKeyDown(key, event);
        if (key == KeyEvent.KEYCODE_BACK) {
            background.execute(current::disconnect);
            return true;
        }
        if (key == KeyEvent.KEYCODE_DPAD_CENTER || key == KeyEvent.KEYCODE_ENTER) {
            extraTurns = (extraTurns + 1) % 4;
            updateTransform();
            return true;
        }
        return super.onKeyDown(key, event);
    }

    // ---- 近くの端末に公開する ----

    private void advertise(String name, int port) {
        WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (wifi != null) {
            multicast = wifi.createMulticastLock(TAG);
            multicast.acquire();
        }
        NsdServiceInfo info = new NsdServiceInfo();
        info.setServiceName(name);
        info.setServiceType("_miserumirror._tcp");
        info.setPort(port);
        registration = new NsdManager.RegistrationListener() {
            @Override public void onRegistrationFailed(NsdServiceInfo service, int error) { Log.w(TAG, "nsd " + error); }
            @Override public void onUnregistrationFailed(NsdServiceInfo service, int error) { }
            @Override public void onServiceRegistered(NsdServiceInfo service) { Log.i(TAG, "nsd " + service.getServiceName()); }
            @Override public void onServiceUnregistered(NsdServiceInfo service) { }
        };
        ((NsdManager) getSystemService(Context.NSD_SERVICE))
                .registerService(info, NsdManager.PROTOCOL_DNS_SD, registration);
    }

    private void stopAdvertising() {
        if (registration != null) {
            try {
                ((NsdManager) getSystemService(Context.NSD_SERVICE)).unregisterService(registration);
            } catch (IllegalArgumentException ignored) {
                // 公開できていなかった。アドレス入力ではつながるので問題ない
            }
            registration = null;
        }
        if (multicast != null) multicast.release();
        multicast = null;
    }

    private String deviceName() {
        String name = Settings.Global.getString(getContentResolver(), "device_name");
        if (name == null || name.trim().isEmpty()) name = "Fire TV";
        name = name.trim();
        return name.length() > 15 ? name.substring(0, 15) : name;
    }

    private void refreshAddress() {
        ReceiverServer current = server;
        if (current == null) return;
        String ip = localAddress();
        if (ip != null && current.port() != ReceiverServer.DEFAULT_PORT) ip += ":" + current.port();
        address.setText(ip == null ? getString(R.string.no_network) : getString(R.string.address, ip));
        ui.postDelayed(refresh, 3000);
    }

    private static String localAddress() {
        try {
            for (NetworkInterface item : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!item.isUp() || !(item.getName().startsWith("wlan") || item.getName().startsWith("eth"))) continue;
                for (InetAddress ip : Collections.list(item.getInetAddresses())) {
                    if (ip instanceof Inet4Address && !ip.isLinkLocalAddress()) return ip.getHostAddress();
                }
            }
        } catch (SocketException error) {
            Log.w(TAG, "address", error);
        }
        return null;
    }

    // ---- 映像 ----

    @Override public void onRendered(int width, int height, int turns) {
        ui.post(() -> {
            if (!showing) return;
            if (width != videoWidth || height != videoHeight || turns != videoTurns) {
                videoWidth = width;
                videoHeight = height;
                videoTurns = turns;
                Log.i(TAG, "video " + width + "x" + height + " turns " + turns);
                updateTransform();
            }
            waiting.setVisibility(View.GONE);
        });
    }

    @Override public void onNeedsKeyframe() {
        ReceiverServer current = server;
        if (current != null) background.execute(current::requestKeyframe);
    }

    /** TextureViewは映像を画面いっぱいに引き伸ばすので、縦横比と向きを直す。 */
    private void updateTransform() {
        float viewWidth = video.getWidth();
        float viewHeight = video.getHeight();
        if (viewWidth == 0 || viewHeight == 0 || videoWidth == 0) return;
        int turns = (videoTurns + extraTurns) % 4;
        float shownWidth = turns % 2 == 0 ? videoWidth : videoHeight;
        float shownHeight = turns % 2 == 0 ? videoHeight : videoWidth;
        float scale = Math.min(viewWidth / shownWidth, viewHeight / shownHeight);
        Matrix matrix = new Matrix();
        matrix.postScale(videoWidth * scale / viewWidth, videoHeight * scale / viewHeight, viewWidth / 2, viewHeight / 2);
        matrix.postRotate(90 * turns, viewWidth / 2, viewHeight / 2);
        video.setTransform(matrix);
        video.invalidate();
    }

    @Override public void onSurfaceTextureAvailable(SurfaceTexture texture, int width, int height) {
        decoder.setSurface(new Surface(texture));
    }

    @Override public boolean onSurfaceTextureDestroyed(SurfaceTexture texture) {
        decoder.setSurface(null);
        return true;
    }

    @Override public void onSurfaceTextureSizeChanged(SurfaceTexture texture, int width, int height) { }
    @Override public void onSurfaceTextureUpdated(SurfaceTexture texture) { }

    // ---- 待ち受け画面 ----

    private View createWaitingView() {
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setGravity(Gravity.CENTER);
        layout.setBackgroundColor(Color.rgb(20, 20, 22));
        int muted = Color.rgb(190, 190, 198);
        layout.addView(text(getString(R.string.code_label), 22, muted));
        TextView codeView = text(code, 110, Color.rgb(255, 160, 64));
        codeView.setLetterSpacing(0.08f);
        codeView.setContentDescription("code " + code);
        layout.addView(codeView);
        layout.addView(text(getString(R.string.instructions, deviceName()), 24, Color.WHITE));
        address = text("", 18, muted);
        layout.addView(address);
        layout.addView(text(getString(R.string.controls), 18, muted));
        return layout;
    }

    private TextView text(String value, int size, int color) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextColor(color);
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, size);
        view.setGravity(Gravity.CENTER);
        view.setLineSpacing(0, 1.2f);
        view.setPadding(0, 10, 0, 10);
        return view;
    }
}
