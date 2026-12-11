package app.dramaticer.android;

public final class MainActivityOriginTest {
    private MainActivityOriginTest() {}

    public static void main(String[] args) {
        assertProxyChoice("https://example.com", false);
        assertProxyChoice("http://192.168.1.8:8787", true);
        assertProxyChoice("HTTPS://example.com", false);
        assertProxyChoice(null, false);
        System.out.println("MainActivity.shouldUseLanProxy assertions passed");
    }

    private static void assertProxyChoice(String url, boolean expected) {
        boolean actual = MainActivity.shouldUseLanProxy(url);
        if (actual != expected) {
            throw new AssertionError(url + ": expected " + expected + ", got " + actual);
        }
    }
}
