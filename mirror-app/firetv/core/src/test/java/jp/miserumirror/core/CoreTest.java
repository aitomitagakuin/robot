package jp.miserumirror.core;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.io.IOException;
import org.junit.Test;

public class CoreTest {
    private static byte[] hex(String text) {
        byte[] out = new byte[text.length() / 2];
        for (int i = 0; i < out.length; i++) out[i] = (byte) Integer.parseInt(text.substring(i * 2, i * 2 + 2), 16);
        return out;
    }

    /** 期待値は、ffmpegで読めることを確かめたWindows版(sps.js)の結果。 */
    @Test public void spsGetsNoReorderingMark() {
        Sps bare = new Sps(hex("6764000cacb60a0cfce8"));
        assertEquals(320, bare.width);
        assertEquals(180, bare.height);
        assertArrayEquals(hex("6764000cacb60a0cfcf00f08846e"), bare.withoutReordering);
        assertArrayEquals(bare.withoutReordering, new Sps(bare.withoutReordering).withoutReordering);
        // 既にVUIがあるとき
        assertArrayEquals(hex("6764000cacb60a0cfcf80880000003008000001907844237"),
                new Sps(hex("6764000cacb60a0cfcf808800000030080000019078a1570")).withoutReordering);
        assertThrows(IllegalArgumentException.class, () -> new Sps(hex("6764")));
    }

    @Test public void frameIsConvertedToAnnexB() throws IOException {
        Wire.Frame frame = Wire.Frame.decode(hex("0602" + "00020708" + "000109" + "000000026501" + "0000000106"));
        assertEquals(1, frame.quarterTurns());
        assertEquals(2, frame.parameterSets.size());
        assertArrayEquals(hex("000000016501" + "0000000106"), frame.data);
    }

    @Test public void malformedDataIsRejected() {
        for (String body : new String[] {"", "01", "0100", "010100", "01010005aa", "0100000000", "010000000005aa", "0100ffffffffaa"}) {
            assertThrows(body, IOException.class, () -> Wire.Frame.decode(hex(body)));
        }
        for (String data : new String[] {"ffffffff01", "0000000001", "0000000163"}) {
            assertThrows(data, IOException.class,
                    () -> Wire.read(new DataInputStream(new ByteArrayInputStream(hex(data)))));
        }
    }
}
