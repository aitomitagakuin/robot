package jp.miserumirror.core;

/** Windows版の送信部とつなぐテスト(windows/test/firetv-core.js)から起動される。標準入力の1行で終了を送る。 */
public final class ReceiverMain {
    public static void main(String[] args) throws Exception {
        ReceiverServer server = new ReceiverServer(args[0], 0, new ReceiverServer.Listener() {
            @Override public void onShowing() { System.out.println("showing"); }
            @Override public void onWaiting() { System.out.println("waiting"); }
            @Override public void onFrame(Wire.Frame frame) {
                System.out.println("frame " + frame.orientation + " " + frame.parameterSets.size() + " " + frame.data.length);
            }
        });
        System.out.println("port " + server.port());
        while (System.in.read() != '\n') { }
        server.disconnect();
        while (System.in.read() != -1) { }
        server.close();
    }
}
