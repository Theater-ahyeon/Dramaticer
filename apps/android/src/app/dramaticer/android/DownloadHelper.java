package app.dramaticer.android;

import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.CookieManager;
import android.webkit.URLUtil;
import android.widget.Toast;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * 原生文件导出助手：支持将 .dramaticer.zip、SQLite 备份、对话导出与剧情插图保存到系统「下载/Dramaticer」。
 * Android 10+ 走 MediaStore.Downloads，无需任何额外存储权限弹窗。
 */
public final class DownloadHelper {
    private static final int MAX_DOWNLOAD_BYTES = 128 * 1024 * 1024;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());

    private DownloadHelper() {}

    public static void downloadHttpUrl(
            Context ctx,
            String urlStr,
            String contentDisposition,
            String mimeType) {
        final Context appCtx = ctx.getApplicationContext();
        final String guessedName = sanitizeFileName(
                URLUtil.guessFileName(urlStr, contentDisposition, mimeType));
        final String safeMime = (mimeType == null || mimeType.trim().isEmpty())
                ? "application/octet-stream"
                : mimeType.trim();
        final String cookie = CookieManager.getInstance().getCookie(urlStr);

        Thread worker = new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(urlStr);
                String proto = url.getProtocol();
                if (!"http".equalsIgnoreCase(proto) && !"https".equalsIgnoreCase(proto)) {
                    throw new IOException("不支持的下载协议：" + proto);
                }
                conn = (HttpURLConnection) url.openConnection();
                conn.setConnectTimeout(15_000);
                conn.setReadTimeout(60_000);
                if (cookie != null && !cookie.isEmpty()) {
                    conn.setRequestProperty("Cookie", cookie);
                }
                int code = conn.getResponseCode();
                if (code < 200 || code >= 300) {
                    throw new IOException("下载失败（HTTP " + code + "）");
                }
                try (InputStream in = conn.getInputStream()) {
                    saveStreamToDownloads(appCtx, guessedName, safeMime, in);
                }
                toast(appCtx, "已保存到 下载/Dramaticer/" + guessedName);
            } catch (Exception e) {
                toast(appCtx, "保存文件失败：" + e.getMessage());
            } finally {
                if (conn != null) conn.disconnect();
            }
        }, "dramaticer-download");
        worker.setDaemon(true);
        worker.start();
    }

    public static void saveBase64(Context ctx, String fileName, String mimeType, String base64Payload) {
        final Context appCtx = ctx.getApplicationContext();
        final String safeName = sanitizeFileName(fileName);
        final String safeMime = (mimeType == null || mimeType.trim().isEmpty())
                ? "application/octet-stream"
                : mimeType.trim();
        Thread worker = new Thread(() -> {
            try {
                if (base64Payload == null || base64Payload.isEmpty()) {
                    throw new IOException("文件内容为空");
                }
                int comma = base64Payload.indexOf(',');
                String pureB64 = comma >= 0 ? base64Payload.substring(comma + 1) : base64Payload;
                byte[] bytes = Base64.decode(pureB64, Base64.DEFAULT);
                if (bytes.length > MAX_DOWNLOAD_BYTES) {
                    throw new IOException("文件超过 128 MiB 限制");
                }
                try (InputStream in = new ByteArrayInputStream(bytes)) {
                    saveStreamToDownloads(appCtx, safeName, safeMime, in);
                }
                toast(appCtx, "已保存到 下载/Dramaticer/" + safeName);
            } catch (Exception e) {
                toast(appCtx, "保存导出文件失败：" + e.getMessage());
            }
        }, "dramaticer-b64-save");
        worker.setDaemon(true);
        worker.start();
    }

    private static void saveStreamToDownloads(
            Context ctx,
            String fileName,
            String mimeType,
            InputStream input) throws IOException {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, fileName);
            values.put(MediaStore.Downloads.MIME_TYPE, mimeType);
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Dramaticer");
            Uri uri = ctx.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) {
                throw new IOException("无法在系统下载目录创建文件");
            }
            try (OutputStream out = ctx.getContentResolver().openOutputStream(uri)) {
                if (out == null) {
                    throw new IOException("无法打开输出流");
                }
                copyLimited(input, out);
            }
        } else {
            File baseDir = ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (baseDir == null) {
                baseDir = new File(ctx.getFilesDir(), "downloads");
            }
            File outDir = new File(baseDir, "Dramaticer");
            if (!outDir.exists() && !outDir.mkdirs()) {
                throw new IOException("无法创建下载目录");
            }
            File target = new File(outDir, fileName);
            try (OutputStream out = new FileOutputStream(target)) {
                copyLimited(input, out);
            }
        }
    }

    private static void copyLimited(InputStream in, OutputStream out) throws IOException {
        byte[] buf = new byte[16384];
        int total = 0;
        int n;
        while ((n = in.read(buf)) != -1) {
            total += n;
            if (total > MAX_DOWNLOAD_BYTES) {
                throw new IOException("文件超过 128 MiB 限制");
            }
            out.write(buf, 0, n);
        }
        out.flush();
    }

    static String sanitizeFileName(String raw) {
        String name = raw == null ? "" : raw.trim();
        name = name.replaceAll("[\\\\/:*?\"<>|\\r\\n]+", "_");
        while (name.startsWith(".")) {
            name = name.substring(1);
        }
        if (name.isEmpty()) {
            return "dramaticer-export-" + System.currentTimeMillis() + ".bin";
        }
        if (name.length() > 120) {
            name = name.substring(0, 120);
        }
        return name;
    }

    private static void toast(Context ctx, String text) {
        MAIN.post(() -> Toast.makeText(ctx, text, Toast.LENGTH_LONG).show());
    }
}
