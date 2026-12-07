package app.dramaticer.android;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Locale;
import java.util.UUID;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * 系统分享与「打开方式」文件暂存助手：
 * - 零额外存储权限，严格仅接收 content:// URI 并经 ContentResolver 流式拷入应用私有缓存 getCacheDir()/shared-imports/；
 * - 限制单文件 64 MiB 上限并清洗文件名防路径穿越；
 * - 消费时一次性编码为 JSON 交付前端并立即清理缓存文件。
 */
public final class SharedImportHelper {
    static final long MAX_IMPORT_BYTES = 64L * 1024L * 1024L;
    static final String CACHE_SUBDIR = "shared-imports";
    private static final long STALE_CACHE_MS = 60L * 60L * 1000L;
    private static final int IO_BUFFER_SIZE = 16384;

    private SharedImportHelper() {}

    static final class StagedImport {
        final File cachedFile;
        final String fileName;
        final String mimeType;
        final long byteSize;
        final String error;

        private StagedImport(
                File cachedFile,
                String fileName,
                String mimeType,
                long byteSize,
                String error) {
            this.cachedFile = cachedFile;
            this.fileName = fileName;
            this.mimeType = mimeType;
            this.byteSize = byteSize;
            this.error = error;
        }

        static StagedImport ready(File cachedFile, String fileName, String mimeType, long byteSize) {
            return new StagedImport(cachedFile, fileName, mimeType, byteSize, null);
        }

        static StagedImport failed(String error) {
            return new StagedImport(null, null, null, 0L, error);
        }
    }

    /**
     * 从 ACTION_SEND / ACTION_VIEW 提取合法的 content:// URI；
     * 非分享/打开 Intent 或非 content:// 协议一律返回 null，杜绝 file:// 本地路径探测。
     */
    static Uri extractSharedUri(Intent intent) {
        if (intent == null) return null;
        String action = intent.getAction();
        Uri candidate = null;
        if (Intent.ACTION_SEND.equals(action)) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                candidate = intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
            } else {
                @SuppressWarnings("deprecation")
                Uri legacy = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                candidate = legacy;
            }
            if (candidate == null) {
                ClipData clip = intent.getClipData();
                if (clip != null && clip.getItemCount() > 0) {
                    candidate = clip.getItemAt(0).getUri();
                }
            }
        } else if (Intent.ACTION_VIEW.equals(action)) {
            Uri data = intent.getData();
            if (data != null && !"dramaticer".equalsIgnoreCase(data.getScheme())) {
                candidate = data;
            }
        }
        if (candidate == null) return null;
        return "content".equalsIgnoreCase(candidate.getScheme()) ? candidate : null;
    }

    static boolean isSupportedImportFile(String fileName, String mimeType) {
        String lowerName = fileName == null ? "" : fileName.trim().toLowerCase(Locale.ROOT);
        if (lowerName.endsWith(".png")
                || lowerName.endsWith(".json")
                || lowerName.endsWith(".charx")
                || lowerName.endsWith(".zip")
                || lowerName.endsWith(".jsonl")) {
            return true;
        }
        String cleanMime = normalizeMimeType(mimeType).toLowerCase(Locale.ROOT);
        return "image/png".equals(cleanMime)
                || "application/json".equals(cleanMime)
                || "application/zip".equals(cleanMime)
                || "application/x-zip-compressed".equals(cleanMime)
                || "application/x-ndjson".equals(cleanMime)
                || "application/jsonl".equals(cleanMime);
    }

    static String sanitizeFileName(String rawName, String mimeType) {
        String candidate = rawName == null ? "" : rawName.trim();
        int lastSlash = Math.max(candidate.lastIndexOf('/'), candidate.lastIndexOf('\\'));
        if (lastSlash >= 0) {
            candidate = candidate.substring(lastSlash + 1);
        }
        candidate = candidate.replace("\u0000", "");
        candidate = candidate.replaceAll("\\.\\.+", ".");
        candidate = candidate.replaceAll("[\\\\/:*?\"<>|\\r\\n\\t]+", "_");
        while (candidate.startsWith(".")) {
            candidate = candidate.substring(1);
        }
        candidate = candidate.trim();
        String fallbackExt = inferExtensionFromMime(mimeType);
        if (candidate.isEmpty()) {
            return "shared-import" + fallbackExt;
        }
        int dot = candidate.lastIndexOf('.');
        if (dot <= 0 || dot == candidate.length() - 1) {
            if (!fallbackExt.isEmpty()) {
                candidate = candidate + fallbackExt;
            }
        }
        if (candidate.length() > 120) {
            int extDot = candidate.lastIndexOf('.');
            if (extDot > 0 && candidate.length() - extDot <= 20) {
                String ext = candidate.substring(extDot);
                candidate = candidate.substring(0, 120 - ext.length()) + ext;
            } else {
                candidate = candidate.substring(0, 120);
            }
        }
        return candidate;
    }

    static String normalizeMimeType(String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        int semi = trimmed.indexOf(';');
        if (semi >= 0) {
            trimmed = trimmed.substring(0, semi).trim();
        }
        return trimmed;
    }

    static String inferExtensionFromMime(String mimeType) {
        String clean = normalizeMimeType(mimeType).toLowerCase(Locale.ROOT);
        if ("image/png".equals(clean)) return ".png";
        if ("application/json".equals(clean) || clean.endsWith("+json")) return ".json";
        if ("application/zip".equals(clean) || "application/x-zip-compressed".equals(clean)) return ".zip";
        if ("application/x-ndjson".equals(clean) || "application/jsonl".equals(clean)) return ".jsonl";
        return "";
    }

    static String resolveEffectiveMime(String fileName, String resolvedMime, String intentMime) {
        String cleanResolved = normalizeMimeType(resolvedMime);
        String cleanIntent = normalizeMimeType(intentMime);
        String candidate = !cleanResolved.isEmpty() && !"*/*".equals(cleanResolved)
                ? cleanResolved
                : (!cleanIntent.isEmpty() && !"*/*".equals(cleanIntent) ? cleanIntent : "");
        String lowerName = fileName == null ? "" : fileName.toLowerCase(Locale.ROOT);
        if (lowerName.endsWith(".png")) return "image/png";
        if (lowerName.endsWith(".json")) return "application/json";
        if (lowerName.endsWith(".charx") || lowerName.endsWith(".zip")) return "application/zip";
        if (lowerName.endsWith(".jsonl")) return "application/x-ndjson";
        return candidate.isEmpty() ? "application/octet-stream" : candidate;
    }

    /**
     * 在后台线程调用：经 ContentResolver 流式读取到 getCacheDir()/shared-imports/，
     * 执行大小限制、格式校验与路径穿越防护。
     */
    static StagedImport stageFromUri(Context ctx, Uri uri, String intentMime) {
        if (ctx == null || uri == null || !"content".equalsIgnoreCase(uri.getScheme())) {
            return StagedImport.failed("无法读取分享文件：仅支持系统分享的内容链接");
        }
        ContentResolver resolver = ctx.getContentResolver();
        String displayName = null;
        long reportedSize = -1L;
        try (Cursor cursor = resolver.query(
                uri,
                new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE},
                null,
                null,
                null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                    displayName = cursor.getString(nameIdx);
                }
                int sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                    reportedSize = cursor.getLong(sizeIdx);
                }
            }
        } catch (Exception ignored) {
            // 部分第三方 Provider 不支持 OpenableColumns 查询，回退至 URI 尾段与 MIME。
        }
        if (reportedSize > MAX_IMPORT_BYTES) {
            return StagedImport.failed("分享文件超过 64 MiB 上限，无法导入");
        }
        if (displayName == null || displayName.trim().isEmpty()) {
            displayName = uri.getLastPathSegment();
        }
        String resolverMime = null;
        try {
            resolverMime = resolver.getType(uri);
        } catch (Exception ignored) {
            // 回退至 Intent MIME。
        }
        String preliminaryMime = !normalizeMimeType(resolverMime).isEmpty()
                ? normalizeMimeType(resolverMime)
                : normalizeMimeType(intentMime);
        String safeName = sanitizeFileName(displayName, preliminaryMime);
        String effectiveMime = resolveEffectiveMime(safeName, resolverMime, intentMime);
        if (!isSupportedImportFile(safeName, effectiveMime)) {
            return StagedImport.failed(
                    "暂不支持此分享文件格式；支持角色卡（.png/.json/.charx）、聊天记录（.jsonl）或故事包（.dramaticer.zip）");
        }

        File cacheDir = new File(ctx.getCacheDir(), CACHE_SUBDIR);
        if (!cacheDir.exists() && !cacheDir.mkdirs()) {
            return StagedImport.failed("无法创建应用临时导入目录");
        }
        purgeStaleCacheFiles(cacheDir);

        File target = new File(cacheDir, UUID.randomUUID().toString() + "-" + safeName);
        try {
            String canonicalDir = cacheDir.getCanonicalPath();
            String canonicalTarget = target.getCanonicalPath();
            if (!canonicalTarget.startsWith(canonicalDir + File.separator)) {
                return StagedImport.failed("分享文件名不合法，已拒绝读取");
            }
        } catch (IOException e) {
            return StagedImport.failed("无法校验临时导入路径");
        }

        long totalBytes = 0L;
        try (InputStream in = resolver.openInputStream(uri)) {
            if (in == null) {
                return StagedImport.failed("无法打开分享文件流，请重新分享");
            }
            try (FileOutputStream out = new FileOutputStream(target)) {
                byte[] buf = new byte[IO_BUFFER_SIZE];
                int n;
                while ((n = in.read(buf)) != -1) {
                    totalBytes += n;
                    if (totalBytes > MAX_IMPORT_BYTES) {
                        throw new SizeLimitExceededException();
                    }
                    out.write(buf, 0, n);
                }
                out.flush();
            }
            if (totalBytes <= 0L) {
                deleteFileQuietly(target);
                return StagedImport.failed("分享文件内容为空，无法导入");
            }
            return StagedImport.ready(target, safeName, effectiveMime, totalBytes);
        } catch (SizeLimitExceededException e) {
            deleteFileQuietly(target);
            return StagedImport.failed("分享文件超过 64 MiB 上限，无法导入");
        } catch (SecurityException e) {
            deleteFileQuietly(target);
            return StagedImport.failed("无权读取该分享文件，请重新从原应用分享");
        } catch (Exception e) {
            deleteFileQuietly(target);
            return StagedImport.failed("读取分享文件失败，请重试");
        }
    }

    /**
     * 消费暂存文件：读取并编码为 JSON 字符串后立即删除缓存文件（保证单次消费、不留残留）。
     */
    static String consumeToJsonAndCleanup(StagedImport staged) {
        if (staged == null) return null;
        if (staged.error != null) {
            return encodeErrorJson(staged.error);
        }
        File file = staged.cachedFile;
        if (file == null || !file.isFile()) {
            return encodeErrorJson("分享临时文件已失效，请重新分享");
        }
        try {
            long len = file.length();
            if (len <= 0L) {
                return encodeErrorJson("分享文件内容为空，无法导入");
            }
            if (len > MAX_IMPORT_BYTES) {
                return encodeErrorJson("分享文件超过 64 MiB 上限，无法导入");
            }
            byte[] bytes = readAllBytesLimited(file, MAX_IMPORT_BYTES);
            String base64 = Base64.encodeToString(bytes, Base64.NO_WRAP);
            JSONObject obj = new JSONObject();
            obj.put("name", staged.fileName);
            obj.put("mime", staged.mimeType);
            obj.put("base64", base64);
            return obj.toString();
        } catch (OutOfMemoryError e) {
            return encodeErrorJson("分享文件过大，内存不足无法导入");
        } catch (Exception e) {
            return encodeErrorJson("读取分享文件失败，请重试");
        } finally {
            deleteFileQuietly(file);
        }
    }

    static void deleteSilently(StagedImport staged) {
        if (staged != null && staged.cachedFile != null) {
            deleteFileQuietly(staged.cachedFile);
        }
    }

    private static byte[] readAllBytesLimited(File file, long maxBytes) throws IOException {
        int initial = (int) Math.min(Math.max(file.length(), 1024L), 1024L * 1024L);
        ByteArrayOutputStream baos = new ByteArrayOutputStream(initial);
        try (FileInputStream in = new FileInputStream(file)) {
            byte[] buf = new byte[IO_BUFFER_SIZE];
            long total = 0L;
            int n;
            while ((n = in.read(buf)) != -1) {
                total += n;
                if (total > maxBytes) {
                    throw new IOException("file exceeds limit");
                }
                baos.write(buf, 0, n);
            }
        }
        return baos.toByteArray();
    }

    private static String encodeErrorJson(String message) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("error", message == null || message.trim().isEmpty() ? "读取分享文件失败" : message);
            return obj.toString();
        } catch (JSONException e) {
            return "{\"error\":\"读取分享文件失败\"}";
        }
    }

    private static void purgeStaleCacheFiles(File cacheDir) {
        File[] children = cacheDir.listFiles();
        if (children == null) return;
        long cutoff = System.currentTimeMillis() - STALE_CACHE_MS;
        for (File child : children) {
            if (child.isFile() && child.lastModified() < cutoff) {
                deleteFileQuietly(child);
            }
        }
    }

    private static void deleteFileQuietly(File file) {
        if (file == null) return;
        try {
            //noinspection ResultOfMethodCallIgnored
            file.delete();
        } catch (Exception ignored) {
            // 忽略删除异常
        }
    }

    private static final class SizeLimitExceededException extends IOException {}
}
