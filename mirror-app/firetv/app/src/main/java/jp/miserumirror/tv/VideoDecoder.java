package jp.miserumirror.tv;

import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaCodecList;
import android.media.MediaFormat;
import android.os.Build;
import android.os.SystemClock;
import android.util.Log;
import android.view.Surface;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentSkipListMap;
import jp.miserumirror.core.Sps;
import jp.miserumirror.core.Wire;

/** 届いたフレームを復号してSurfaceに描く。decodeとresetは通信スレッドから呼ばれる。 */
final class VideoDecoder {
    interface Listener {
        /** 描いたフレームの大きさと向き。復号用のスレッドから呼ばれる。 */
        void onRendered(int width, int height, int quarterTurns);
        void onNeedsKeyframe();
    }

    private static final String TAG = "MiseruMirror";
    private static final String MIME = MediaFormat.MIMETYPE_VIDEO_AVC;
    private static final long FRAME_INTERVAL_US = 16_666;
    /** 出てこないフレームを押し出すために、画像を送り直してもらう回数の上限。 */
    private static final int MAX_NUDGES = 8;

    private final Listener listener;
    private Surface surface;
    private Session session;

    VideoDecoder(Listener listener) { this.listener = listener; }

    synchronized void setSurface(Surface surface) {
        reset();
        this.surface = surface;
        if (surface != null) listener.onNeedsKeyframe();
    }

    synchronized void reset() {
        if (session != null) session.stop();
        session = null;
    }

    synchronized void decode(Wire.Frame frame) {
        if (surface == null) return;
        try {
            if (frame.isKeyframe() && (session == null || session.failed || !session.matches(frame.parameterSets))) {
                reset();
                session = new Session(frame.parameterSets, surface);
            }
            if (session == null || session.failed || !session.queue(frame)) {
                reset();
                listener.onNeedsKeyframe();
            }
        } catch (Exception error) { // 機種ごとに様々な例外が出る。作り直せば復帰できる
            Log.w(TAG, "decode", error);
            reset();
            SystemClock.sleep(300); // 失敗が続くときに、作り直しを休みなく繰り返さない
            listener.onNeedsKeyframe();
        }
    }

    private final class Session {
        private final List<byte[]> parameterSets;
        private final int width;
        private final int height;
        private final MediaCodec codec;
        private final Thread output = new Thread(this::drain, "mirror-output");
        private final Map<Long, Integer> turns = new ConcurrentSkipListMap<>();
        private long queued;
        private volatile long lastQueuedTime;
        private volatile long lastQueuedAt;
        private volatile boolean stopped;
        volatile boolean failed;

        Session(List<byte[]> parameterSets, Surface surface) throws Exception {
            this.parameterSets = parameterSets;
            Sps sps = null;
            byte[] pps = new byte[0];
            for (byte[] set : parameterSets) {
                if ((set[0] & 31) == 7) sps = new Sps(set);
                if ((set[0] & 31) == 8) pps = set;
            }
            if (sps == null) throw new IllegalArgumentException("no SPS");
            width = sps.width;
            height = sps.height;

            MediaFormat format = MediaFormat.createVideoFormat(MIME, width, height);
            // 縦長の画面に対応しないハードウェアもあるので、この大きさを扱えるものを探す
            String name = new MediaCodecList(MediaCodecList.REGULAR_CODECS).findDecoderForFormat(format);
            format.setByteBuffer("csd-0", withStartCode(sps.withoutReordering));
            format.setByteBuffer("csd-1", withStartCode(pps));
            format.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 2 * 1024 * 1024);
            codec = name != null ? MediaCodec.createByCodecName(name) : MediaCodec.createDecoderByType(MIME);
            Log.i(TAG, "decoder " + codec.getName() + " " + width + "x" + height);
            try {
                // 対応していないデコーダーに指定すると、起動を拒まれる
                if (Build.VERSION.SDK_INT >= 30 && codec.getCodecInfo().getCapabilitiesForType(MIME)
                        .isFeatureSupported(MediaCodecInfo.CodecCapabilities.FEATURE_LowLatency)) {
                    format.setInteger(MediaFormat.KEY_LOW_LATENCY, 1);
                }
                codec.configure(format, surface, null, 0);
                codec.start();
            } catch (RuntimeException error) {
                codec.release();
                throw error;
            }
            output.start();
        }

        boolean matches(List<byte[]> other) {
            if (other.size() != parameterSets.size()) return false;
            for (int i = 0; i < other.size(); i++) {
                if (!Arrays.equals(other.get(i), parameterSets.get(i))) return false;
            }
            return true;
        }

        boolean queue(Wire.Frame frame) {
            int index = codec.dequeueInputBuffer(1_000_000);
            if (index < 0) return false;
            ByteBuffer buffer = codec.getInputBuffer(index);
            if (buffer == null || buffer.capacity() < frame.data.length) return false;
            buffer.clear();
            buffer.put(frame.data);
            long time = ++queued * FRAME_INTERVAL_US;
            turns.put(time, frame.quarterTurns());
            lastQueuedAt = System.nanoTime();
            lastQueuedTime = time;
            codec.queueInputBuffer(index, 0, frame.data.length, time,
                    frame.isKeyframe() ? MediaCodec.BUFFER_FLAG_KEY_FRAME : 0);
            return true;
        }

        private void drain() {
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            long renderedTime = 0;
            long goal = 0;
            int nudges = 0;
            try {
                while (!stopped) {
                    int index = codec.dequeueOutputBuffer(info, 20_000);
                    if (index >= 0) {
                        renderedTime = info.presentationTimeUs;
                        codec.releaseOutputBuffer(index, true);
                        listener.onRendered(width, height, takeTurns(renderedTime));
                    }
                    // 次のフレームが来るまで最後の1枚を出さない機種がある。静止した画面でも
                    // 最後の1枚が映るまで、画像を送り直してもらって押し出す。
                    if (renderedTime >= goal) {
                        goal = lastQueuedTime;
                        nudges = 0;
                    }
                    if (renderedTime < goal && nudges < MAX_NUDGES
                            && System.nanoTime() - lastQueuedAt > 150_000_000L) {
                        nudges++;
                        lastQueuedAt = System.nanoTime();
                        listener.onNeedsKeyframe();
                    }
                }
            } catch (IllegalStateException error) {
                if (stopped) return;
                Log.w(TAG, "output", error);
                failed = true;
                listener.onNeedsKeyframe();
            }
        }

        private int takeTurns(long time) {
            int result = 0;
            for (Iterator<Map.Entry<Long, Integer>> items = turns.entrySet().iterator(); items.hasNext();) {
                Map.Entry<Long, Integer> item = items.next();
                if (item.getKey() > time) break;
                result = item.getValue();
                items.remove();
            }
            return result;
        }

        void stop() {
            stopped = true;
            try {
                output.join(1000);
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
            }
            try {
                codec.stop();
            } catch (IllegalStateException ignored) {
                // 復号に失敗したあと
            }
            codec.release();
        }
    }

    private static ByteBuffer withStartCode(byte[] set) {
        ByteBuffer buffer = ByteBuffer.allocate(set.length + 4);
        buffer.put(new byte[] {0, 0, 0, 1}).put(set).flip();
        return buffer;
    }
}
