package jp.miserumirror.core;

import java.io.ByteArrayOutputStream;

/**
 * H.264のSPSから画面の大きさを読み、「フレームの並べ替えなし」と書き込む(windows/ui/sps.js と同じ処理)。
 * この印がないと、デコーダーが次のフレームを待ち、静止した画面がいつまでも表示されない。
 */
public final class Sps {
    public final int width;
    public final int height;
    public final byte[] withoutReordering;

    private final String bits;
    private int position;

    /** 読めない形式なら IllegalArgumentException。 */
    public Sps(byte[] sps) {
        StringBuilder text = new StringBuilder();
        for (int i = 1; i < sps.length; i++) {
            if (i > 2 && sps[i] == 3 && sps[i - 1] == 0 && sps[i - 2] == 0) continue;
            text.append(Integer.toBinaryString((sps[i] & 255) | 256), 1, 9);
        }
        bits = text.toString();

        int profile = number(8);
        skip(16);
        ue();
        int chroma = 1;
        if (profile == 100 || profile == 110 || profile == 122 || profile == 244 || profile == 44
                || profile == 83 || profile == 86 || profile == 118 || profile == 128) {
            chroma = ue();
            if (chroma == 3) skip(1);
            ue();
            ue();
            skip(1);
            if (flag()) skipScalingLists(chroma == 3 ? 12 : 8);
        }
        ue();
        int orderType = ue();
        if (orderType == 0) ue();
        if (orderType == 1) {
            skip(1);
            ue();
            ue();
            for (int i = ue(); i > 0; i--) ue();
        }
        int references = ue();
        skip(1);
        int columns = ue() + 1;
        int rows = ue() + 1;
        boolean framesOnly = flag();
        if (!framesOnly) skip(1);
        skip(1);
        int cropX = 0;
        int cropY = 0;
        if (flag()) {
            cropX = ue() + ue();
            cropY = ue() + ue();
        }
        int fields = framesOnly ? 1 : 2;
        width = columns * 16 - cropX * (chroma == 1 || chroma == 2 ? 2 : 1);
        height = rows * 16 * fields - cropY * (chroma == 1 ? 2 : 1) * fields;
        if (width <= 0 || height <= 0) throw new IllegalArgumentException("bad SPS size");

        StringBuilder out = new StringBuilder(bits.substring(0, position)).append('1');
        if (flag()) {
            int start = position;
            skipVui();
            out.append(bits, start, position);
        } else {
            out.append("00000000"); // VUIの他の項目はすべて「なし」
        }
        out.append("11").append(ue(0)).append(ue(0)).append(ue(16)).append(ue(16))
                .append(ue(0)).append(ue(references)).append('1');
        while (out.length() % 8 != 0) out.append('0');
        withoutReordering = toBytes(sps[0], out);
    }

    private static byte[] toBytes(byte header, CharSequence bits) {
        ByteArrayOutputStream result = new ByteArrayOutputStream();
        result.write(header);
        int zeros = 0;
        for (int i = 0; i < bits.length(); i += 8) {
            int value = Integer.parseInt(bits.subSequence(i, i + 8).toString(), 2);
            if (zeros >= 2 && value <= 3) {
                result.write(3);
                zeros = 0;
            }
            result.write(value);
            zeros = value == 0 ? zeros + 1 : 0;
        }
        return result.toByteArray();
    }

    /** VUIをbitstream_restriction_flagの直前まで読む。 */
    private void skipVui() {
        if (flag() && number(8) == 255) skip(32);
        if (flag()) skip(1);
        if (flag()) {
            skip(4);
            if (flag()) skip(24);
        }
        if (flag()) {
            ue();
            ue();
        }
        if (flag()) skip(65);
        boolean nal = flag();
        if (nal) skipHrd();
        boolean vcl = flag();
        if (vcl) skipHrd();
        if (nal || vcl) skip(1);
        skip(1);
    }

    private void skipHrd() {
        int count = ue() + 1;
        skip(8);
        for (int i = 0; i < count; i++) {
            ue();
            ue();
            skip(1);
        }
        skip(20);
    }

    private void skipScalingLists(int count) {
        for (int list = 0; list < count; list++) {
            if (!flag()) continue;
            int last = 8;
            int next = 8;
            for (int i = 0; i < (list < 6 ? 16 : 64); i++) {
                if (next != 0) {
                    int value = ue();
                    next = (last + (value % 2 == 1 ? (value + 1) / 2 : -value / 2) + 256) % 256;
                }
                if (next != 0) last = next;
            }
        }
    }

    private void skip(int count) {
        position += count;
        if (position > bits.length()) throw new IllegalArgumentException("SPS too short");
    }

    private int number(int count) {
        skip(count);
        return count == 0 ? 0 : Integer.parseInt(bits.substring(position - count, position), 2);
    }

    private boolean flag() { return number(1) == 1; }

    private int ue() {
        int zeros = 0;
        while (!flag()) zeros++;
        if (zeros > 30) throw new IllegalArgumentException("bad SPS number");
        return (1 << zeros) - 1 + number(zeros);
    }

    private static String ue(int value) {
        String binary = Integer.toBinaryString(value + 1);
        StringBuilder out = new StringBuilder();
        for (int i = 1; i < binary.length(); i++) out.append('0');
        return out.append(binary).toString();
    }
}
