package app.dramaticer.android;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.FileWriter;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * 托管内置 Node.js 24 LTS（node:sqlite + FTS5）本地叙事引擎的生命周期。
 * 首次启动将 assets/runtime.zip 解压至应用私有 filesDir/runtime/，之后秒级冷启。
 */
public final class EngineManager {
    private static final String TAG = "DramaticerEngine";
    private static final Pattern LOOPBACK_URL = Pattern.compile("http://127\\.0\\.0\\.1:\\d+");
    private static final int PREFERRED_PORT_START = 18787;
    private static final int PREFERRED_PORT_END = 18799;
    private static final String SHUTDOWN_TOKEN_ENV = "DRAMATICER_SHUTDOWN_TOKEN";
    private static final String SHUTDOWN_TOKEN_HEADER = "X-Dramaticer-Shutdown-Token";
    private static final long GRACEFUL_SHUTDOWN_WAIT_MS = 5000L;
    private static final EngineManager INSTANCE = new EngineManager();

    public enum State {
        STOPPED,
        EXTRACTING,
        STARTING,
        RUNNING,
        FAILED
    }

    public interface Listener {
        void onEngineStateChanged(State state, String message, String url);
    }

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final List<Listener> listeners = new CopyOnWriteArrayList<>();
    private final Object lock = new Object();

    private volatile State state = State.STOPPED;
    private volatile String statusMessage = "准备启动本地引擎…";
    private volatile String runningUrl = null;
    private final AtomicBoolean resumeProbeInFlight = new AtomicBoolean(false);
    private Process childProcess = null;
    private String shutdownToken = null;
    private Thread bootThread = null;

    private EngineManager() {}

    public static EngineManager getInstance() {
        return INSTANCE;
    }

    public State getState() {
        return state;
    }

    public String getStatusMessage() {
        return statusMessage;
    }

    public String getRunningUrl() {
        return runningUrl;
    }

    public void addListener(Listener listener) {
        listeners.add(listener);
        mainHandler.post(() -> listener.onEngineStateChanged(state, statusMessage, runningUrl));
    }

    public void removeListener(Listener listener) {
        listeners.remove(listener);
    }

    private void updateState(State nextState, String message, String url) {
        this.state = nextState;
        this.statusMessage = message;
        this.runningUrl = url;
        mainHandler.post(() -> {
            for (Listener listener : listeners) {
                listener.onEngineStateChanged(nextState, message, url);
            }
        });
    }

    private String legacyMigrationFailure(String detail) {
        if (detail != null && detail.contains("检测到旧版数据库")) {
            return "检测到旧版数据库。当前应用无法在设备内迁移，需要在电脑端使用桌面版或绿色便携版的迁移入口处理。";
        }
        return null;
    }

    public void ensureStarted(Context appContext) {
        synchronized (lock) {
            if (state == State.RUNNING && isProcessAlive(childProcess) && runningUrl != null) {
                return;
            }
            if (state == State.EXTRACTING || state == State.STARTING) {
                return;
            }
            final Context ctx = appContext.getApplicationContext();
            updateState(State.EXTRACTING, "正在准备本地叙事引擎…", null);
            bootThread = new Thread(() -> runBootSequence(ctx), "dramaticer-boot");
            bootThread.setDaemon(true);
            bootThread.start();
        }
    }

    public void restart(Context appContext) {
        stop();
        ensureStarted(appContext);
    }

    /**
     * 前台切回轻量探活：若本地 Node 子进程或 HTTP 端口在后台被系统回收，自动触发重启恢复。
     */
    public void verifyAliveOrRecover(Context appContext, Runnable onRecovering) {
        final State current = state;
        if (current == State.EXTRACTING || current == State.STARTING) {
            return;
        }
        final Context ctx = appContext.getApplicationContext();
        if (current == State.STOPPED || current == State.FAILED) {
            if (onRecovering != null) {
                mainHandler.post(onRecovering);
            }
            ensureStarted(ctx);
            return;
        }
        final Process proc;
        final String url;
        synchronized (lock) {
            proc = childProcess;
            url = runningUrl;
        }
        if (!isProcessAlive(proc) || url == null) {
            if (onRecovering != null) {
                mainHandler.post(onRecovering);
            }
            restart(ctx);
            return;
        }
        if (!resumeProbeInFlight.compareAndSet(false, true)) {
            return;
        }
        Thread probe = new Thread(() -> {
            try {
                if (probeHealth(url, 800)) {
                    return;
                }
                boolean stillSameInstance;
                synchronized (lock) {
                    stillSameInstance = (state == State.RUNNING && url.equals(runningUrl));
                }
                if (!stillSameInstance) {
                    return;
                }
                Log.w(TAG, "前台切回探活失败，自动重启本地引擎：" + url);
                if (onRecovering != null) {
                    mainHandler.post(onRecovering);
                }
                restart(ctx);
            } finally {
                resumeProbeInFlight.set(false);
            }
        }, "dramaticer-resume-probe");
        probe.setDaemon(true);
        probe.start();
    }

    public void stop() {
        final Process proc;
        final String url;
        final String token;
        synchronized (lock) {
            proc = childProcess;
            url = runningUrl;
            token = shutdownToken;
            childProcess = null;
            shutdownToken = null;
        }
        if (proc != null) {
            try {
                boolean requested = false;
                if (proc.isAlive() && url != null && token != null && !token.isEmpty()) {
                    requested = requestGracefulShutdown(url, token);
                }
                long waitMs = requested ? GRACEFUL_SHUTDOWN_WAIT_MS : 500L;
                if (!proc.waitFor(waitMs, TimeUnit.MILLISECONDS)) {
                    proc.destroy();
                    if (!proc.waitFor(2000L, TimeUnit.MILLISECONDS)) {
                        proc.destroyForcibly();
                    }
                }
            } catch (Exception e) {
                Log.w(TAG, "停止本地引擎进程时出错", e);
            }
        }
        updateState(State.STOPPED, "本地引擎已停止", null);
    }

    private static boolean isProcessAlive(Process proc) {
        return proc != null && proc.isAlive();
    }

    private void runBootSequence(Context ctx) {
        try {
            File filesDir = ctx.getFilesDir();
            File runtimeDir = new File(filesDir, "runtime");
            File dataDir = new File(filesDir, "data");
            if (!dataDir.exists() && !dataDir.mkdirs()) {
                throw new IOException("无法创建数据目录：" + dataDir.getAbsolutePath());
            }

            ensureRuntimeExtracted(ctx, runtimeDir);

            String nativeLibDir = ctx.getApplicationInfo().nativeLibraryDir;
            File nodeBin = new File(nativeLibDir, "libdramaticer_node.so");
            if (!nodeBin.exists()) {
                throw new IOException("未找到内置 Node 运行时：" + nodeBin.getAbsolutePath());
            }
            File cliJs = new File(runtimeDir, "packages/server/dist/cli.js");
            if (!cliJs.exists()) {
                throw new IOException("未找到服务端入口：" + cliJs.getAbsolutePath());
            }
            File webDir = new File(runtimeDir, "packages/web/dist");
            File docsDir = new File(runtimeDir, "docs");
            File caCert = new File(runtimeDir, "cacert.pem");

            updateState(State.STARTING, "正在启动本地 Dramaticer 引擎…", null);

            int targetPort = selectPreferredPort();
            String token = generateShutdownToken();

            List<String> cmd = new ArrayList<>();
            cmd.add(nodeBin.getAbsolutePath());
            cmd.add(cliJs.getAbsolutePath());
            cmd.add("--host");
            cmd.add("127.0.0.1");
            cmd.add("--port");
            cmd.add(String.valueOf(targetPort));
            cmd.add("--db");
            cmd.add(new File(dataDir, "dramaticer.db").getAbsolutePath());
            cmd.add("--env");
            cmd.add(new File(dataDir, ".env").getAbsolutePath());
            cmd.add("--channels");
            cmd.add(new File(dataDir, "channels.yaml").getAbsolutePath());
            cmd.add("--images");
            cmd.add(new File(dataDir, "images.yaml").getAbsolutePath());
            cmd.add("--media-dir");
            cmd.add(new File(dataDir, "images").getAbsolutePath());
            cmd.add("--docs-root");
            cmd.add(docsDir.getAbsolutePath());
            cmd.add("--web");
            cmd.add(webDir.getAbsolutePath());

            ProcessBuilder pb = new ProcessBuilder(cmd);
            pb.directory(runtimeDir);
            Map<String, String> env = pb.environment();
            env.put("LD_LIBRARY_PATH", nativeLibDir);
            env.put("DRAMATICER_SQLITE_DRIVER", "node");
            env.put(SHUTDOWN_TOKEN_ENV, token);
            env.put("HOME", dataDir.getAbsolutePath());
            env.put("TMPDIR", ctx.getCacheDir().getAbsolutePath());
            env.put("NODE_NO_WARNINGS", "1");
            if (caCert.exists()) {
                env.put("SSL_CERT_FILE", caCert.getAbsolutePath());
                env.put("NODE_EXTRA_CA_CERTS", caCert.getAbsolutePath());
            }

            Process proc = pb.start();
            synchronized (lock) {
                childProcess = proc;
                shutdownToken = token;
            }

            final String[] detectedUrl = new String[1];
            final StringBuilder stderrTail = new StringBuilder();

            Thread stdoutReader = new Thread(() -> {
                try (BufferedReader reader = new BufferedReader(
                        new InputStreamReader(proc.getInputStream(), StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = reader.readLine()) != null) {
                        Log.i(TAG, "[node] " + line);
                        if (detectedUrl[0] == null) {
                            Matcher m = LOOPBACK_URL.matcher(line);
                            if (m.find()) {
                                detectedUrl[0] = m.group();
                            }
                        }
                    }
                } catch (IOException ignored) {
                    // 进程退出后管道关闭
                }
            }, "dramaticer-stdout");
            stdoutReader.setDaemon(true);
            stdoutReader.start();

            Thread stderrReader = new Thread(() -> {
                try (BufferedReader reader = new BufferedReader(
                        new InputStreamReader(proc.getErrorStream(), StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = reader.readLine()) != null) {
                        Log.w(TAG, "[node:err] " + line);
                        synchronized (stderrTail) {
                            if (stderrTail.length() < 4096) {
                                stderrTail.append(line).append('\n');
                            }
                        }
                    }
                } catch (IOException ignored) {
                    // 进程退出后管道关闭
                }
            }, "dramaticer-stderr");
            stderrReader.setDaemon(true);
            stderrReader.start();

            long deadline = System.currentTimeMillis() + 35_000L;
            String readyUrl = null;
            while (System.currentTimeMillis() < deadline) {
                if (!proc.isAlive()) {
                    String errText;
                    synchronized (stderrTail) {
                        errText = stderrTail.toString().trim();
                    }
                    throw new IOException("内置引擎异常退出（退出码 " + proc.exitValue() + "）"
                            + (errText.isEmpty() ? "" : "\n" + errText));
                }
                String candidate = detectedUrl[0];
                if (candidate != null && probeHealth(candidate)) {
                    readyUrl = candidate;
                    break;
                }
                Thread.sleep(150L);
            }

            if (readyUrl == null) {
                proc.destroyForcibly();
                String errText;
                synchronized (stderrTail) {
                    errText = stderrTail.toString().trim();
                }
                throw new IOException("等待本地引擎就绪超时（35 秒）"
                        + (errText.isEmpty() ? "" : "\n" + errText));
            }

            writeTextFile(new File(dataDir, "runtime-url.txt"), readyUrl + "\n");
            Log.i(TAG, "DRAMATICER_READY " + readyUrl);
            updateState(State.RUNNING, "本地引擎已就绪", readyUrl);

            // 后台守护：若意外退出则反馈状态
            final Process monitored = proc;
            Thread watcher = new Thread(() -> {
                try {
                    int exitCode = monitored.waitFor();
                    synchronized (lock) {
                        if (childProcess == monitored) {
                            childProcess = null;
                            shutdownToken = null;
                            String errText;
                            synchronized (stderrTail) {
                                errText = stderrTail.toString().trim();
                            }
                            String legacyFailure = legacyMigrationFailure(errText);
                            updateState(
                                    State.FAILED,
                                    legacyFailure != null
                                            ? legacyFailure
                                            : "本地引擎已意外中止（退出码 " + exitCode + "）"
                                                    + (errText.isEmpty() ? "" : "\n" + errText),
                                    null);
                        }
                    }
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
            }, "dramaticer-watch");
            watcher.setDaemon(true);
            watcher.start();
        } catch (Exception e) {
            Log.e(TAG, "启动 Dramaticer 本地引擎失败", e);
            String legacyFailure = legacyMigrationFailure(e.getMessage());
            updateState(State.FAILED, legacyFailure != null ? legacyFailure : "启动失败：" + e.getMessage(), null);
        }
    }

    private void ensureRuntimeExtracted(Context ctx, File runtimeDir) throws IOException {
        String expectedVersion = readAssetText(ctx, "runtime-version.txt").trim();
        File marker = new File(runtimeDir, ".runtime-version");
        if (marker.exists()) {
            String installedVersion = readFileText(marker).trim();
            if (expectedVersion.equals(installedVersion)
                    && new File(runtimeDir, "packages/server/dist/cli.js").exists()) {
                return;
            }
        }
        updateState(State.EXTRACTING, "首次启动，正在解压内置叙事引擎（约 3 秒）…", null);
        if (runtimeDir.exists()) {
            deleteRecursive(runtimeDir);
        }
        if (!runtimeDir.mkdirs()) {
            throw new IOException("无法创建运行时目录：" + runtimeDir.getAbsolutePath());
        }
        String canonicalRoot = runtimeDir.getCanonicalPath() + File.separator;
        byte[] buffer = new byte[32768];
        try (InputStream raw = ctx.getAssets().open("runtime.zip");
             ZipInputStream zis = new ZipInputStream(new BufferedInputStream(raw, 65536))) {
            ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                String name = entry.getName();
                if (name == null || name.isEmpty() || name.contains("..")) {
                    throw new IOException("检测到非法压缩包路径：" + name);
                }
                File outFile = new File(runtimeDir, name);
                String canonicalTarget = outFile.getCanonicalPath();
                if (!canonicalTarget.startsWith(canonicalRoot)) {
                    throw new IOException("压缩包路径越界：" + name);
                }
                if (entry.isDirectory()) {
                    if (!outFile.exists() && !outFile.mkdirs()) {
                        throw new IOException("无法创建目录：" + outFile);
                    }
                } else {
                    File parent = outFile.getParentFile();
                    if (parent != null && !parent.exists() && !parent.mkdirs()) {
                        throw new IOException("无法创建父目录：" + parent);
                    }
                    try (BufferedOutputStream bos = new BufferedOutputStream(new FileOutputStream(outFile), 32768)) {
                        int read;
                        while ((read = zis.read(buffer)) != -1) {
                            bos.write(buffer, 0, read);
                        }
                    }
                }
                zis.closeEntry();
            }
        }
        try (InputStream certIn = ctx.getAssets().open("cacert.pem");
             FileOutputStream certOut = new FileOutputStream(new File(runtimeDir, "cacert.pem"))) {
            int read;
            while ((read = certIn.read(buffer)) != -1) {
                certOut.write(buffer, 0, read);
            }
        } catch (IOException ignored) {
            // 可选 CA 证书缺失时由系统默认兜底
        }
        writeTextFile(marker, expectedVersion + "\n");
    }

    private static int selectPreferredPort() {
        byte[] loopbackBytes = new byte[] { 127, 0, 0, 1 };
        for (int port = PREFERRED_PORT_START; port <= PREFERRED_PORT_END; port++) {
            try (ServerSocket socket = new ServerSocket()) {
                socket.setReuseAddress(true);
                socket.bind(new InetSocketAddress(InetAddress.getByAddress(loopbackBytes), port), 1);
                return port;
            } catch (IOException ignored) {
                // 端口已被占用，继续尝试下一候选端口
            }
        }
        return 0;
    }

    private static String generateShutdownToken() {
        byte[] bytes = new byte[32];
        new SecureRandom().nextBytes(bytes);
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(Character.forDigit((b >>> 4) & 0xF, 16));
            sb.append(Character.forDigit(b & 0xF, 16));
        }
        return sb.toString();
    }

    private static boolean requestGracefulShutdown(String baseUrl, String token) {
        if (baseUrl == null || token == null || token.isEmpty()) {
            return false;
        }
        final boolean[] ok = new boolean[] { false };
        Thread reqThread = new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(baseUrl + "/api/system/shutdown");
                conn = (HttpURLConnection) url.openConnection();
                conn.setConnectTimeout(500);
                conn.setReadTimeout(800);
                conn.setRequestMethod("POST");
                conn.setRequestProperty(SHUTDOWN_TOKEN_HEADER, token);
                conn.setFixedLengthStreamingMode(0);
                conn.setDoOutput(false);
                int code = conn.getResponseCode();
                ok[0] = (code == 200 || code == 204);
            } catch (IOException e) {
                Log.w(TAG, "发送优雅停服请求失败", e);
            } finally {
                if (conn != null) conn.disconnect();
            }
        }, "dramaticer-shutdown-http");
        reqThread.setDaemon(true);
        reqThread.start();
        try {
            reqThread.join(1000L);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        return ok[0];
    }

    private static boolean probeHealth(String baseUrl) {
        return probeHealth(baseUrl, 1500);
    }

    private static boolean probeHealth(String baseUrl, int timeoutMs) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(baseUrl + "/api/health");
            conn = (HttpURLConnection) url.openConnection();
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            conn.setRequestMethod("GET");
            int code = conn.getResponseCode();
            return code == 200;
        } catch (IOException e) {
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static String readAssetText(Context ctx, String assetName) throws IOException {
        try (InputStream in = ctx.getAssets().open(assetName);
             BufferedReader br = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) {
                sb.append(line).append('\n');
            }
            return sb.toString();
        }
    }

    private static String readFileText(File file) throws IOException {
        try (BufferedReader br = new BufferedReader(
                new InputStreamReader(new java.io.FileInputStream(file), StandardCharsets.UTF_8))) {
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = br.readLine()) != null) {
                sb.append(line).append('\n');
            }
            return sb.toString();
        }
    }

    private static void writeTextFile(File file, String content) throws IOException {
        try (FileWriter fw = new FileWriter(file, StandardCharsets.UTF_8)) {
            fw.write(content);
        }
    }

    private static void deleteRecursive(File target) {
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File child : children) {
                    deleteRecursive(child);
                }
            }
        }
        //noinspection ResultOfMethodCallIgnored
        target.delete();
    }
}
