package jp.miserumirror.core;

import java.io.DataInputStream;
import java.io.IOException;
import java.net.BindException;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Collections;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.bouncycastle.tls.CipherSuite;
import org.bouncycastle.tls.PSKTlsServer;
import org.bouncycastle.tls.ProtocolVersion;
import org.bouncycastle.tls.TlsPSKIdentityManager;
import org.bouncycastle.tls.TlsServerProtocol;
import org.bouncycastle.tls.crypto.impl.bc.BcTlsCrypto;

/** 画面を受け取る側。iOS版の ReceiverServer.swift と同じ動き。 */
public final class ReceiverServer {
    public static final int DEFAULT_PORT = 47810;
    private static final byte[] PSK_IDENTITY = "MiseruMirror".getBytes(StandardCharsets.UTF_8);

    /** 通信用のスレッドから呼ばれる。 */
    public interface Listener {
        void onShowing();
        void onWaiting();
        /** 戻ると「受け取った」と送る。処理が遅ければ、送信側も自然に遅くなる。 */
        void onFrame(Wire.Frame frame);
    }

    private final class Peer {
        final Socket socket;
        TlsServerProtocol tls;
        volatile long lastReceived = System.nanoTime();

        Peer(Socket socket) { this.socket = socket; }

        void send(int type) {
            run(() -> {
                try {
                    Wire.write(tls.getOutputStream(), type);
                } catch (IOException error) {
                    close();
                }
            });
        }

        void close() {
            try {
                socket.close();
            } catch (IOException ignored) {
                // もう閉じている
            }
        }
    }

    private final byte[] key;
    private final Listener listener;
    private final ServerSocket server;
    private final Set<Peer> peers = Collections.newSetFromMap(new ConcurrentHashMap<>());
    private final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
    private Peer active;

    public static String newCode() {
        return String.format(java.util.Locale.ROOT, "%06d", new SecureRandom().nextInt(1_000_000));
    }

    /** portが使えなければ、空いているポートで待つ。 */
    public ReceiverServer(String code, int port, Listener listener) throws IOException {
        this.listener = listener;
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(code.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            key = mac.doFinal("MiseruMirror-v1".getBytes(StandardCharsets.UTF_8));
        } catch (java.security.GeneralSecurityException error) {
            throw new IOException(error);
        }
        server = open(port);
        new Thread(this::acceptAll, "mirror-accept").start();
        worker.scheduleWithFixedDelay(this::checkActive, 1, 1, TimeUnit.SECONDS);
    }

    public int port() { return server.getLocalPort(); }

    /** 今映している相手の共有を終わらせる。 */
    public void disconnect() {
        Peer peer;
        synchronized (this) {
            peer = active;
            active = null;
        }
        if (peer == null) return;
        dismiss(peer);
        listener.onWaiting();
    }

    public synchronized void requestKeyframe() {
        if (active != null) active.send(Wire.REQUEST_KEYFRAME);
    }

    public void close() {
        synchronized (this) { active = null; }
        try {
            server.close();
        } catch (IOException ignored) {
            // もう閉じている
        }
        for (Peer peer : peers) peer.close();
        worker.shutdownNow();
    }

    private static ServerSocket open(int port) throws IOException {
        ServerSocket socket = new ServerSocket();
        socket.setReuseAddress(true);
        try {
            socket.bind(new InetSocketAddress(port));
            return socket;
        } catch (BindException error) {
            socket.close();
            return new ServerSocket(0);
        }
    }

    private void run(Runnable task) {
        try {
            worker.execute(task);
        } catch (RejectedExecutionException ignored) {
            // 終了したあと
        }
    }

    private void acceptAll() {
        while (!server.isClosed()) {
            try {
                Peer peer = new Peer(server.accept());
                peers.add(peer);
                if (server.isClosed()) peer.close();
                new Thread(() -> serve(peer), "mirror-peer").start();
            } catch (IOException ignored) {
                // closeされたか、接続がすぐ切れた
            }
        }
    }

    private void serve(Peer peer) {
        try {
            peer.socket.setTcpNoDelay(true);
            peer.socket.setSoTimeout(8000); // 接続だけして何もしない相手を待ち続けない
            peer.tls = new TlsServerProtocol(peer.socket.getInputStream(), peer.socket.getOutputStream());
            peer.tls.accept(new PskServer());
            peer.socket.setSoTimeout(0);
            DataInputStream in = new DataInputStream(peer.tls.getInputStream());
            while (true) {
                Wire.Message message = Wire.read(in);
                peer.lastReceived = System.nanoTime();
                if (message.type == Wire.FRAME && !show(Wire.Frame.decode(message.body), peer)) return;
            }
        } catch (IOException | RuntimeException ignored) {
            // コード違い、切断、不正なデータ。どれも相手を切るだけでよい
        } finally {
            drop(peer);
        }
    }

    /** もう映す対象でなければfalse。 */
    private boolean show(Wire.Frame frame, Peer peer) {
        Peer previous;
        synchronized (this) {
            if (!peers.contains(peer)) return false;
            previous = active;
            active = peer;
        }
        if (previous != peer) {
            if (previous != null) dismiss(previous); // 後から始めた人に切り替える
            listener.onShowing();
        }
        listener.onFrame(frame);
        peer.send(Wire.ACK);
        return true;
    }

    /** 「終了」を伝えてから切る。単に切ると、送信側が再接続してきてしまう。 */
    private void dismiss(Peer peer) {
        peers.remove(peer);
        peer.send(Wire.STOP);
        try {
            worker.schedule(peer::close, 1, TimeUnit.SECONDS);
        } catch (RejectedExecutionException ignored) {
            peer.close();
        }
    }

    private void drop(Peer peer) {
        boolean wasActive;
        if (!peers.remove(peer)) return; // dismissした相手は、終了を伝え終わってから閉じる
        peer.close();
        synchronized (this) {
            wasActive = active == peer;
            if (wasActive) active = null;
        }
        if (wasActive) listener.onWaiting();
    }

    /** 静止した画面では何も届かないので、画像を頼んでみて、返事がなければ切れたとみなす。 */
    private synchronized void checkActive() {
        if (active == null) return;
        long idle = TimeUnit.NANOSECONDS.toSeconds(System.nanoTime() - active.lastReceived);
        if (idle >= 15) active.close();
        else if (idle >= 5 && idle % 3 == 2) active.send(Wire.REQUEST_KEYFRAME);
    }

    private final class PskServer extends PSKTlsServer {
        PskServer() {
            super(new BcTlsCrypto(new SecureRandom()), new TlsPSKIdentityManager() {
                @Override public byte[] getHint() { return null; }

                @Override public byte[] getPSK(byte[] identity) {
                    return Arrays.equals(identity, PSK_IDENTITY) ? key.clone() : null;
                }
            });
        }

        @Override protected ProtocolVersion[] getSupportedVersions() {
            return ProtocolVersion.TLSv12.only();
        }

        @Override protected int[] getSupportedCipherSuites() {
            return new int[] {CipherSuite.TLS_PSK_WITH_AES_128_GCM_SHA256};
        }
    }
}
