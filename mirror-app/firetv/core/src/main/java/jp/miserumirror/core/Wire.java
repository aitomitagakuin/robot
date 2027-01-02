package jp.miserumirror.core;

import java.io.DataInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/** iOS版の Shared/Wire.swift と同じ通信形式。[長さ 4バイト(BE)] [種類 1バイト] [本体] */
public final class Wire {
    public static final int FRAME = 1;
    public static final int ACK = 2;
    public static final int STOP = 3;
    public static final int REQUEST_KEYFRAME = 4;
    private static final int MAX_LENGTH = 8 * 1024 * 1024;

    private Wire() {}

    public static final class Message {
        public final int type;
        public final byte[] body;

        Message(int type, byte[] body) {
            this.type = type;
            this.body = body;
        }
    }

    public static Message read(DataInputStream in) throws IOException {
        int length = in.readInt();
        if (length < 1 || length > MAX_LENGTH) throw new IOException("malformed message");
        int type = in.readUnsignedByte();
        if (type < FRAME || type > REQUEST_KEYFRAME) throw new IOException("malformed message");
        byte[] body = new byte[length - 1];
        in.readFully(body);
        return new Message(type, body);
    }

    /** 本体のないメッセージを送る。受け取る側が送るのはこれだけ。 */
    public static void write(OutputStream out, int type) throws IOException {
        out.write(new byte[] {0, 0, 0, 1, (byte) type});
        out.flush();
    }

    /** H.264の1フレーム。Androidのデコーダーに渡す形(Annex B)に直してある。 */
    public static final class Frame {
        /** CGImagePropertyOrientation の値 */
        public final int orientation;
        /** SPS/PPS。キーフレームだけが持つ。 */
        public final List<byte[]> parameterSets;
        public final byte[] data;

        private Frame(int orientation, List<byte[]> parameterSets, byte[] data) {
            this.orientation = orientation;
            this.parameterSets = parameterSets;
            this.data = data;
        }

        public boolean isKeyframe() { return !parameterSets.isEmpty(); }

        /** 正しい向きにするための、時計回り90度の回数。 */
        public int quarterTurns() {
            switch (orientation) {
                case 6: return 1;
                case 3: return 2;
                case 8: return 3;
                default: return 0;
            }
        }

        public static Frame decode(byte[] body) throws IOException {
            try {
                int count = body[1] & 255;
                int offset = 2;
                List<byte[]> sets = new ArrayList<>();
                for (int i = 0; i < count; i++) {
                    int length = (body[offset] & 255) << 8 | body[offset + 1] & 255;
                    offset += 2;
                    if (length == 0 || offset + length > body.length) throw new IOException("malformed frame");
                    sets.add(Arrays.copyOfRange(body, offset, offset + length));
                    offset += length;
                }
                byte[] data = Arrays.copyOfRange(body, offset, body.length);
                if (data.length == 0) throw new IOException("malformed frame");
                toAnnexB(data);
                return new Frame(body[0], sets, data);
            } catch (IndexOutOfBoundsException error) {
                throw new IOException("malformed frame", error);
            }
        }

        /** 各NALユニットの「4バイトの長さ」を、同じ4バイトの開始コードに置き換える。 */
        private static void toAnnexB(byte[] data) throws IOException {
            int offset = 0;
            while (offset < data.length) {
                int length = (data[offset] & 255) << 24 | (data[offset + 1] & 255) << 16
                        | (data[offset + 2] & 255) << 8 | data[offset + 3] & 255;
                if (length <= 0 || length > data.length - offset - 4) throw new IOException("malformed frame");
                data[offset] = data[offset + 1] = data[offset + 2] = 0;
                data[offset + 3] = 1;
                offset += 4 + length;
            }
        }
    }
}
