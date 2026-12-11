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
import android.util.Base64InputStream;
import android.webkit.CookieManager;
import android.webkit.URLUtil;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 原生文件导出助手：支持将 .dramaticer.zip、SQLite 备份、对话导出与剧情插图保存到系统「下载/Dramaticer」。
 * Android 10+ 走 MediaStore.Downloads，无需任何额外存储权限弹窗；HTTP 大文件直接流式落盘，避免整包读入内存 OOM。
 */
public final class DownloadHelper {
    private static final long MAX_STREAM_DOWNLOAD_BYTES = 512L * 1024L * 1024L;
    private static final int MAX_BASE64_BYTES = 128 * 1024 * 1024;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static final Pattern DISPOSITION_EXT_FILENAME = Pattern.compile(
            "filename\\*\\s*=\\s*(?:UTF-8''|utf-8'')([^;\\r\\n]+)");
    private static final Pattern DISPOSITION_FILENAME = Pattern.compile(
            "filename\\s*=\\s*(?:\"([^\"]+)\"|([^;\\r\\n]+))",
            Pattern.CASE_INSENSITIVE);

    private DownloadHelper() {}

    public static void downloadHttpUrl(
            Context ctx,
            String urlStr,
            String contentDisposition,
            String mimeType) {
        downloadHttpUrl(ctx, urlStr, contentDisposition, mimeType, null);
    }

    public static void downloadHttpUrl(
            Context ctx,
            String urlStr,
            String contentDisposition,
            String mimeType,
            String suggestedFilename) {
        final Context appCtx = ctx.getApplicationContext();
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
                conn.setReadTimeout(120_000);
                if (cookie != null && !cookie.isEmpty()) {
                    conn.setRequestProperty("Cookie", cookie);
                }
                int code = conn.getResponseCode();
                if (code < 200 || code >= 300) {
                    throw new IOException("下载失败（HTTP " + code + "）");
                }
                String respDisp = conn.getHeaderField("Content-Disposition");
                String respMime = normalizeMimeType(conn.getContentType());
                String effectiveMime = !respMime.isEmpty()
                        ? respMime
                        : normalizeMimeType(mimeType);
                if (effectiveMime.isEmpty()) {
                    effectiveMime = "application/octet-stream";
                }
                String finalName = resolveDownloadFileName(
                        urlStr,
                        respDisp,
                        contentDisposition,
                        suggestedFilename,
                        effectiveMime);
                try (InputStream in = conn.getInputStream()) {
                    saveStreamToDownloads(
                            appCtx,
                            finalName,
                            effectiveMime,
                            in,
                            MAX_STREAM_DOWNLOAD_BYTES);
                }
                toast(appCtx, "已保存到 下载/Dramaticer/" + finalName);
            } catch (Exception e) {
                String msg = e.getMessage();
                toast(appCtx, "保存文件失败：" + (msg == null || msg.trim().isEmpty() ? "请重试" : msg));
            } finally {
                if (conn != null) conn.disconnect();
            }
        }, "dramaticer-download");
        worker.setDaemon(true);
        worker.start();
    }

    public static void saveBase64(Context ctx, String fileName, String mimeType, String base64Payload) {
        final Context appCtx = ctx.getApplicationContext();
        final String safeMime = normalizeMimeType(mimeType).isEmpty()
                ? "application/octet-stream"
                : normalizeMimeType(mimeType);
        final String safeName = sanitizeFileName(ensureFileExtension(fileName, safeMime));
        Thread worker = new Thread(() -> {
            try {
                if (base64Payload == null || base64Payload.isEmpty()) {
                    throw new IOException("文件内容为空");
                }
                int comma = base64Payload.indexOf(',');
                int start = comma >= 0 ? comma + 1 : 0;
                int len = base64Payload.length();
                while (start < len && Character.isWhitespace(base64Payload.charAt(start))) {
                    start++;
                }
                if (start >= len) {
                    throw new IOException("文件内容为空");
                }
                // 流式分块 Base64 解码直写 MediaStore / OutputStream，避免整包 byte[] 撑爆 Java 堆
                try (InputStream asciiIn = new CharSequenceAsciiInputStream(base64Payload, start);
                     InputStream decodedIn = new Base64InputStream(asciiIn, Base64.DEFAULT)) {
                    saveStreamToDownloads(appCtx, safeName, safeMime, decodedIn, MAX_BASE64_BYTES);
                }
                toast(appCtx, "已保存到 下载/Dramaticer/" + safeName);
            } catch (Exception e) {
                String msg = e.getMessage();
                toast(appCtx, "保存导出文件失败：" + (msg == null || msg.trim().isEmpty() ? "请重试" : msg));
            }
        }, "dramaticer-b64-save");
        worker.setDaemon(true);
        worker.start();
    }

    private static final class CharSequenceAsciiInputStream extends InputStream {
        private final CharSequence source;
        private final int length;
        private int index;

        CharSequenceAsciiInputStream(CharSequence source, int startIndex) {
            this.source = source;
            this.length = source.length();
            this.index = startIndex;
        }

        @Override
        public int read() throws IOException {
            if (index >= length) {
                return -1;
            }
            char c = source.charAt(index++);
            if (c > 0x7F) {
                throw new IOException("无效的 Base64 字符");
            }
            return c & 0xFF;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            if (b == null) {
                throw new NullPointerException();
            }
            if (off < 0 || len < 0 || len > b.length - off) {
                throw new IndexOutOfBoundsException();
            }
            if (len == 0) {
                return 0;
            }
            if (index >= length) {
                return -1;
            }
            int count = Math.min(len, length - index);
            for (int i = 0; i < count; i++) {
                char c = source.charAt(index++);
                if (c > 0x7F) {
                    throw new IOException("无效的 Base64 字符");
                }
                b[off + i] = (byte) c;
            }
            return count;
        }
    }

    public static void notifyError(Context ctx, String message) {
        final Context appCtx = ctx.getApplicationContext();
        String trimmed = message == null ? "" : message.trim();
        if (trimmed.isEmpty()) {
            toast(appCtx, "导出文件失败，请重试");
            return;
        }
        if (trimmed.startsWith("导出") || trimmed.startsWith("保存") || trimmed.startsWith("已拒绝")) {
            toast(appCtx, trimmed);
        } else {
            toast(appCtx, "导出文件失败：" + trimmed);
        }
    }

    private static void saveStreamToDownloads(
            Context ctx,
            String fileName,
            String mimeType,
            InputStream input,
            long maxBytes) throws IOException {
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
                copyLimited(input, out, maxBytes);
            } catch (IOException e) {
                // 写入中断时清理半成品记录，避免下载目录残留损坏文件。
                try {
                    ctx.getContentResolver().delete(uri, null, null);
                } catch (Exception ignored) {
                    // 忽略清理异常，保留原始错误。
                }
                throw e;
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
                copyLimited(input, out, maxBytes);
            } catch (IOException e) {
                //noinspection ResultOfMethodCallIgnored
                target.delete();
                throw e;
            }
        }
    }

    private static void copyLimited(InputStream in, OutputStream out, long maxBytes) throws IOException {
        byte[] buf = new byte[16384];
        long total = 0L;
        int n;
        while ((n = in.read(buf)) != -1) {
            total += n;
            if (total > maxBytes) {
                throw new IOException("文件超过 " + (maxBytes / (1024L * 1024L)) + " MiB 限制");
            }
            out.write(buf, 0, n);
        }
        out.flush();
    }

    static String resolveDownloadFileName(
            String urlStr,
            String responseDisposition,
            String listenerDisposition,
            String suggestedFilename,
            String mimeType) {
        String fromResp = extractFilenameFromDisposition(responseDisposition);
        if (fromResp != null && !fromResp.isEmpty()) {
            return sanitizeFileName(ensureFileExtension(fromResp, mimeType));
        }
        if (suggestedFilename != null && !suggestedFilename.trim().isEmpty()) {
            return sanitizeFileName(ensureFileExtension(suggestedFilename.trim(), mimeType));
        }
        String fromListener = extractFilenameFromDisposition(listenerDisposition);
        if (fromListener != null && !fromListener.isEmpty()) {
            return sanitizeFileName(ensureFileExtension(fromListener, mimeType));
        }
        String effectiveDisp = responseDisposition != null ? responseDisposition : listenerDisposition;
        String guessed = URLUtil.guessFileName(urlStr, effectiveDisp, mimeType);
        return sanitizeFileName(ensureFileExtension(guessed, mimeType));
    }

    static String extractFilenameFromDisposition(String header) {
        if (header == null || header.trim().isEmpty()) {
            return null;
        }
        Matcher extMatcher = DISPOSITION_EXT_FILENAME.matcher(header);
        if (extMatcher.find()) {
            String encoded = extMatcher.group(1);
            if (encoded != null) {
                try {
                    String safeEncoded = encoded.trim().replace("+", "%2B");
                    String decoded = URLDecoder.decode(safeEncoded, StandardCharsets.UTF_8.name());
                    if (!decoded.trim().isEmpty()) {
                        return decoded.trim();
                    }
                } catch (Exception ignored) {
                    // 回退到普通 filename 解析
                }
            }
        }
        Matcher plainMatcher = DISPOSITION_FILENAME.matcher(header);
        if (plainMatcher.find()) {
            String quoted = plainMatcher.group(1);
            String unquoted = plainMatcher.group(2);
            String picked = quoted != null ? quoted : unquoted;
            if (picked != null && !picked.trim().isEmpty()) {
                return picked.trim();
            }
        }
        return null;
    }

    static String defaultFileNameForMime(String mimeType) {
        return "dramaticer-export" + inferExtensionFromMime(mimeType);
    }

    static String ensureFileExtension(String rawName, String mimeType) {
        String trimmed = rawName == null ? "" : rawName.trim();
        if (trimmed.isEmpty() || "dramaticer-export".equalsIgnoreCase(trimmed)) {
            return defaultFileNameForMime(mimeType);
        }
        int lastDot = trimmed.lastIndexOf('.');
        if (lastDot <= 0 || lastDot == trimmed.length() - 1) {
            return trimmed + inferExtensionFromMime(mimeType);
        }
        return trimmed;
    }

    static String inferExtensionFromMime(String mimeType) {
        String clean = normalizeMimeType(mimeType).toLowerCase(Locale.ROOT);
        if ("application/json".equals(clean) || clean.endsWith("+json")) return ".json";
        if ("application/x-ndjson".equals(clean) || "application/jsonl".equals(clean)) return ".jsonl";
        if ("application/zip".equals(clean)) return ".zip";
        if ("application/epub+zip".equals(clean)) return ".epub";
        if ("application/vnd.sqlite3".equals(clean) || "application/x-sqlite3".equals(clean)) return ".sqlite";
        if ("text/markdown".equals(clean)) return ".md";
        if ("text/plain".equals(clean)) return ".txt";
        if ("text/html".equals(clean)) return ".html";
        if ("image/png".equals(clean)) return ".png";
        if ("image/jpeg".equals(clean)) return ".jpg";
        if ("image/webp".equals(clean)) return ".webp";
        return ".bin";
    }

    private static String normalizeMimeType(String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        int semi = trimmed.indexOf(';');
        if (semi >= 0) {
            trimmed = trimmed.substring(0, semi).trim();
        }
        return trimmed;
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
            int dot = name.lastIndexOf('.');
            if (dot > 0 && name.length() - dot <= 16) {
                String ext = name.substring(dot);
                name = name.substring(0, 120 - ext.length()) + ext;
            } else {
                name = name.substring(0, 120);
            }
        }
        return name;
    }

    private static void toast(Context ctx, String text) {
        MAIN.post(() -> Toast.makeText(ctx, text, Toast.LENGTH_LONG).show());
    }
}
