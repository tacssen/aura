package app.aura.companion;

import android.content.Context;
import android.net.Uri;
import android.os.StatFs;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

/**
 * 应用私有媒体目录管理与 .aura.zip 媒体分离归档备份 / 成套暂存原子恢复引擎
 */
public class AuraMediaAndBackup {

    private final Context context;

    public AuraMediaAndBackup(Context context) {
        this.context = context.getApplicationContext();
    }

    public File getMediaRoot() {
        File dir = new File(context.getFilesDir(), "media");
        if (!dir.exists()) {
            dir.mkdirs();
        }
        return dir;
    }

    /**
     * 将 Base64 数据写入应用私有持久化目录 files/media/{subDir}/{fileName}
     * 返回相对路径如 "media/avatars/av_123.mp4" 及真实绝对路径
     */
    public JSONObject saveMediaBase64(String subDir, String fileName, String base64Data) throws Exception {
        String safeSub = subDir.replaceAll("[^a-zA-Z0-9_-]", "");
        String safeName = fileName.replaceAll("[^a-zA-Z0-9._-]", "_");
        if (safeSub.isEmpty()) safeSub = "misc";

        File folder = new File(getMediaRoot(), safeSub);
        if (!folder.exists()) {
            folder.mkdirs();
        }

        String cleanB64 = base64Data;
        int comma = cleanB64.indexOf(',');
        if (comma >= 0) {
            cleanB64 = cleanB64.substring(comma + 1);
        }
        byte[] bytes = Base64.decode(cleanB64, Base64.DEFAULT);

        File outFile = new File(folder, safeName);
        try (FileOutputStream fos = new FileOutputStream(outFile)) {
            fos.write(bytes);
            fos.flush();
        }

        String relPath = "media/" + safeSub + "/" + safeName;
        JSONObject res = new JSONObject();
        res.put("relPath", relPath);
        res.put("absPath", outFile.getAbsolutePath());
        res.put("sizeBytes", outFile.length());
        return res;
    }

    public File resolveMediaRelPath(String relPath) throws Exception {
        if (relPath == null || !relPath.startsWith("media/")) {
            return null;
        }
        File base = context.getFilesDir().getCanonicalFile();
        File target = new File(base, relPath).getCanonicalFile();
        if (!target.getPath().startsWith(base.getPath() + File.separator)) {
            throw new SecurityException("非法媒体路径访问");
        }
        return target;
    }

    public String readMediaAsDataUrl(String relPath, String fallbackMime) {
        try {
            File f = resolveMediaRelPath(relPath);
            if (f == null || !f.exists() || !f.isFile()) return "";
            byte[] bytes = readFileBytes(f);
            String mime = guessMime(f.getName(), fallbackMime);
            return "data:" + mime + ";base64," + Base64.encodeToString(bytes, Base64.NO_WRAP);
        } catch (Exception e) {
            return "";
        }
    }

    /**
     * 流式导出 .aura.zip 归档包到系统文件选择器选定的目标 Uri（固定排除 API Key 与邮箱密码）
     */
    public JSONObject exportBackupArchive(Uri targetUri, AuraDatabase db) throws Exception {
        JSONObject dbDump = db.exportAllTablesToJson();

        File mediaRoot = getMediaRoot();
        Map<String, File> mediaFiles = new HashMap<>();
        collectMediaFiles(mediaRoot, "media", mediaFiles);

        JSONObject mediaChecksums = new JSONObject();
        for (Map.Entry<String, File> entry : mediaFiles.entrySet()) {
            File f = entry.getValue();
            JSONObject meta = new JSONObject();
            meta.put("size", f.length());
            meta.put("sha256", sha256File(f));
            mediaChecksums.put(entry.getKey(), meta);
        }

        JSONObject counts = new JSONObject();
        counts.put("roles", dbDump.optJSONArray("roles") != null ? dbDump.optJSONArray("roles").length() : 0);
        counts.put("sessions", dbDump.optJSONArray("sessions") != null ? dbDump.optJSONArray("sessions").length() : 0);
        counts.put("messages", dbDump.optJSONArray("messages") != null ? dbDump.optJSONArray("messages").length() : 0);
        counts.put("memories", dbDump.optJSONArray("memories") != null ? dbDump.optJSONArray("memories").length() : 0);
        counts.put("mediaFiles", mediaFiles.size());

        JSONObject manifest = new JSONObject();
        manifest.put("app", "app.aura.companion");
        manifest.put("formatVersion", 2);
        manifest.put("appVersion", "1.0.0");
        manifest.put("exportedAt", System.currentTimeMillis());
        manifest.put("excludesSecrets", true);
        manifest.put("counts", counts);
        manifest.put("mediaChecksums", mediaChecksums);

        OutputStream rawOut = context.getContentResolver().openOutputStream(targetUri);
        if (rawOut == null) {
            throw new IllegalStateException("无法写入所选备份文件路径");
        }

        byte[] buf = new byte[16384];
        try (ZipOutputStream zos = new ZipOutputStream(new BufferedOutputStream(rawOut))) {
            // 1. 写入 manifest.json
            zos.putNextEntry(new ZipEntry("manifest.json"));
            zos.write(manifest.toString(2).getBytes(StandardCharsets.UTF_8));
            zos.closeEntry();

            // 2. 写入 database.json
            zos.putNextEntry(new ZipEntry("database.json"));
            zos.write(dbDump.toString().getBytes(StandardCharsets.UTF_8));
            zos.closeEntry();

            // 3. 流式写入原始媒体文件（不转 Base64，零内存峰值）
            for (Map.Entry<String, File> entry : mediaFiles.entrySet()) {
                zos.putNextEntry(new ZipEntry(entry.getKey()));
                try (FileInputStream fis = new FileInputStream(entry.getValue())) {
                    int n;
                    while ((n = fis.read(buf)) > 0) {
                        zos.write(buf, 0, n);
                    }
                }
                zos.closeEntry();
            }
            zos.finish();
        }

        JSONObject ret = new JSONObject();
        ret.put("ok", true);
        ret.put("counts", counts);
        return ret;
    }

    /**
     * 导入第 1 步：仅流式读取归档内的 manifest.json 供用户预览角色数、会话数与媒体数
     */
    public JSONObject inspectBackupArchive(Uri sourceUri) throws Exception {
        InputStream rawIn = context.getContentResolver().openInputStream(sourceUri);
        if (rawIn == null) {
            throw new IllegalStateException("无法读取所选备份文件");
        }
        try (ZipInputStream zis = new ZipInputStream(new BufferedInputStream(rawIn))) {
            ZipEntry entry;
            while ((entry = zis.getNextEntry()) != null) {
                String name = entry.getName();
                if (name.contains("..")) {
                    throw new SecurityException("备份包包含非法路径，已拦截");
                }
                if ("manifest.json".equals(name)) {
                    String jsonStr = readZipEntryString(zis, 2 * 1024 * 1024);
                    JSONObject manifest = new JSONObject(jsonStr);
                    if (!"app.aura.companion".equals(manifest.optString("app"))) {
                        throw new IllegalArgumentException("不是有效的 Aura 备份归档文件");
                    }
                    return manifest;
                }
            }
        }
        throw new IllegalArgumentException("备份文件缺少 manifest.json 清单，文件可能损坏");
    }

    /**
     * 导入第 2 步：成套解压至独立 staging 目录 -> 校验空间、SHA-256 哈希与数据库引用关系 -> 原子切换并保留回退保护
     * 即使在中途断电或被强杀进程，当前正式数据库与 media 目录也毫发无损！
     */
    public synchronized JSONObject restoreBackupArchiveAtomic(Uri sourceUri) throws Exception {
        File filesDir = context.getFilesDir().getCanonicalFile();
        File stagingDir = new File(filesDir, "restore_staging").getCanonicalFile();
        deleteRecursively(stagingDir);
        stagingDir.mkdirs();

        try {
            // 检查可用磁盘空间（至少预留 80MB 安全余量）
            StatFs stat = new StatFs(filesDir.getPath());
            long availBytes = stat.getAvailableBytes();
            if (availBytes < 80L * 1024L * 1024L) {
                throw new IllegalStateException("设备剩余存储空间不足 80MB，已中止恢复以保护现有数据");
            }

            JSONObject manifest = null;
            JSONObject dbDump = null;
            byte[] buf = new byte[16384];

            InputStream rawIn = context.getContentResolver().openInputStream(sourceUri);
            if (rawIn == null) {
                throw new IllegalStateException("无法读取备份归档流");
            }

            try (ZipInputStream zis = new ZipInputStream(new BufferedInputStream(rawIn))) {
                ZipEntry entry;
                while ((entry = zis.getNextEntry()) != null) {
                    String entryName = entry.getName();
                    // 严格防御 Android ZIP Path Traversal 漏洞
                    File destFile = new File(stagingDir, entryName).getCanonicalFile();
                    if (!destFile.getPath().startsWith(stagingDir.getPath() + File.separator)) {
                        throw new SecurityException("检测到非法 ZIP 路径越界: " + entryName);
                    }
                    if (entry.isDirectory()) {
                        destFile.mkdirs();
                        continue;
                    }
                    if ("manifest.json".equals(entryName)) {
                        manifest = new JSONObject(readZipEntryString(zis, 4 * 1024 * 1024));
                    } else if ("database.json".equals(entryName)) {
                        dbDump = new JSONObject(readZipEntryString(zis, 64 * 1024 * 1024));
                    } else if (entryName.startsWith("media/")) {
                        File parent = destFile.getParentFile();
                        if (parent != null && !parent.exists()) parent.mkdirs();
                        try (FileOutputStream fos = new FileOutputStream(destFile)) {
                            int n;
                            while ((n = zis.read(buf)) > 0) {
                                fos.write(buf, 0, n);
                            }
                        }
                    }
                }
            }

            if (manifest == null || dbDump == null) {
                throw new IllegalStateException("备份归档不完整（缺少清单或数据库内容）");
            }

            // 1. 逐一校验解压出的每个媒体文件的大小与 SHA-256 完整性
            JSONObject checksums = manifest.optJSONObject("mediaChecksums");
            if (checksums != null) {
                Iterator<String> keys = checksums.keys();
                while (keys.hasNext()) {
                    String rel = keys.next();
                    JSONObject expected = checksums.getJSONObject(rel);
                    File stagedMedia = new File(stagingDir, rel).getCanonicalFile();
                    if (!stagedMedia.exists()) {
                        throw new IllegalStateException("备份包内媒体文件缺失: " + rel);
                    }
                    if (stagedMedia.length() != expected.getLong("size")) {
                        throw new IllegalStateException("媒体文件字节长度校验失败: " + rel);
                    }
                    String actualHash = sha256File(stagedMedia);
                    if (!actualHash.equalsIgnoreCase(expected.getString("sha256"))) {
                        throw new IllegalStateException("媒体文件哈希损坏: " + rel);
                    }
                }
            }

            // 2. 校验角色引用的媒体文件在 staging 中真实存在
            File stagedMediaDir = new File(stagingDir, "media");
            if (!stagedMediaDir.exists()) stagedMediaDir.mkdirs();

            JSONArray roles = dbDump.optJSONArray("roles");
            if (roles != null) {
                for (int i = 0; i < roles.length(); i++) {
                    JSONObject r = roles.getJSONObject(i);
                    verifyOptionalRelMedia(stagingDir, r.optString("avatarMediaPath", ""));
                    verifyOptionalRelMedia(stagingDir, r.optString("avatarCoverPath", ""));
                }
            }

            // 3. 在 staging 目录构建全新的 SQLite 数据库并验证可读
            File stagedDbFile = new File(stagingDir, AuraDatabase.DB_NAME);
            AuraDatabase.populateStagedDatabase(stagedDbFile, dbDump);

            // 4. 所有校验 100% 通过！开始成套切换（保留 .bak_prev 用于异常瞬间回滚）
            File liveDbFile = context.getDatabasePath(AuraDatabase.DB_NAME);
            File liveDbParent = liveDbFile.getParentFile();
            if (liveDbParent != null && !liveDbParent.exists()) liveDbParent.mkdirs();

            File liveDbWal = new File(liveDbFile.getPath() + "-wal");
            File liveDbShm = new File(liveDbFile.getPath() + "-shm");
            File bakDbFile = new File(liveDbFile.getPath() + ".bak_prev");

            File liveMediaDir = getMediaRoot();
            File bakMediaDir = new File(filesDir, "media_bak_prev");

            deleteRecursively(bakDbFile);
            deleteRecursively(bakMediaDir);

            // 关闭当前在线数据库连接
            AuraDatabase.getInstance(context).close();
            if (liveDbWal.exists()) liveDbWal.delete();
            if (liveDbShm.exists()) liveDbShm.delete();

            boolean dbMovedToBak = !liveDbFile.exists() || liveDbFile.renameTo(bakDbFile);
            boolean mediaMovedToBak = !liveMediaDir.exists() || liveMediaDir.renameTo(bakMediaDir);
            if (!dbMovedToBak || !mediaMovedToBak) {
                if (bakDbFile.exists() && !liveDbFile.exists()) bakDbFile.renameTo(liveDbFile);
                if (bakMediaDir.exists() && !liveMediaDir.exists()) bakMediaDir.renameTo(liveMediaDir);
                AuraDatabase.resetInstanceForRestore(context);
                throw new IllegalStateException("准备数据切换失败，已完整保留原数据");
            }

            try {
                copyFileStream(stagedDbFile, liveDbFile);
                if (!stagedMediaDir.renameTo(liveMediaDir)) {
                    copyDirRecursively(stagedMediaDir, liveMediaDir);
                }
                // 重新打开新版数据库试读验证
                AuraDatabase.resetInstanceForRestore(context);
                AuraDatabase.getInstance(context).listRoles();

                // 新版确认健康打开，清理旧版回退包与暂存区
                deleteRecursively(bakDbFile);
                deleteRecursively(bakMediaDir);
                deleteRecursively(stagingDir);
            } catch (Exception swapErr) {
                // 切换验证异常，立即成套回退旧数据库与旧媒体目录！
                deleteRecursively(liveDbFile);
                deleteRecursively(liveMediaDir);
                if (bakDbFile.exists()) bakDbFile.renameTo(liveDbFile);
                if (bakMediaDir.exists()) bakMediaDir.renameTo(liveMediaDir);
                AuraDatabase.resetInstanceForRestore(context);
                throw new IllegalStateException("切换新数据时发生异常，已安全回滚至恢复前状态: " + swapErr.getMessage());
            }

            JSONObject result = new JSONObject();
            result.put("ok", true);
            result.put("counts", manifest.optJSONObject("counts"));
            return result;
        } catch (Exception e) {
            deleteRecursively(stagingDir);
            throw e;
        }
    }

    private static void verifyOptionalRelMedia(File stagingDir, String relPath) {
        if (relPath == null || !relPath.startsWith("media/")) return;
        File f = new File(stagingDir, relPath);
        if (!f.exists()) {
            throw new IllegalStateException("角色引用的头像文件缺失: " + relPath);
        }
    }

    private static void collectMediaFiles(File current, String relPrefix, Map<String, File> out) {
        if (current == null || !current.exists()) return;
        File[] children = current.listFiles();
        if (children == null) return;
        for (File c : children) {
            String nextRel = relPrefix + "/" + c.getName();
            if (c.isDirectory()) {
                collectMediaFiles(c, nextRel, out);
            } else if (c.isFile()) {
                out.put(nextRel, c);
            }
        }
    }

    private static String sha256File(File f) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] buf = new byte[16384];
        try (FileInputStream fis = new FileInputStream(f)) {
            int n;
            while ((n = fis.read(buf)) > 0) {
                md.update(buf, 0, n);
            }
        }
        byte[] digest = md.digest();
        StringBuilder sb = new StringBuilder(digest.length * 2);
        for (byte b : digest) {
            sb.append(String.format(Locale.US, "%02x", b));
        }
        return sb.toString();
    }

    private static String readZipEntryString(InputStream is, int maxBytes) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int total = 0;
        int n;
        while ((n = is.read(buf)) > 0) {
            total += n;
            if (total > maxBytes) {
                throw new IllegalStateException("归档元数据超出安全大小上限");
            }
            bos.write(buf, 0, n);
        }
        return bos.toString("UTF-8");
    }

    private static byte[] readFileBytes(File f) throws Exception {
        ByteArrayOutputStream bos = new ByteArrayOutputStream((int) f.length());
        byte[] buf = new byte[8192];
        try (FileInputStream fis = new FileInputStream(f)) {
            int n;
            while ((n = fis.read(buf)) > 0) {
                bos.write(buf, 0, n);
            }
        }
        return bos.toByteArray();
    }

    private static void copyFileStream(File src, File dst) throws Exception {
        byte[] buf = new byte[16384];
        try (FileInputStream fis = new FileInputStream(src);
             FileOutputStream fos = new FileOutputStream(dst)) {
            int n;
            while ((n = fis.read(buf)) > 0) {
                fos.write(buf, 0, n);
            }
            fos.flush();
        }
    }

    private static void copyDirRecursively(File srcDir, File dstDir) throws Exception {
        if (!dstDir.exists()) dstDir.mkdirs();
        File[] list = srcDir.listFiles();
        if (list == null) return;
        for (File f : list) {
            File target = new File(dstDir, f.getName());
            if (f.isDirectory()) copyDirRecursively(f, target);
            else copyFileStream(f, target);
        }
    }

    public static void deleteRecursively(File f) {
        if (f == null || !f.exists()) return;
        if (f.isDirectory()) {
            File[] children = f.listFiles();
            if (children != null) {
                for (File c : children) deleteRecursively(c);
            }
        }
        f.delete();
    }

    private static String guessMime(String name, String fallback) {
        String lower = name.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".gif")) return "image/gif";
        if (lower.endsWith(".mp4")) return "video/mp4";
        if (lower.endsWith(".webm")) return "video/webm";
        return fallback != null && !fallback.isEmpty() ? fallback : "image/jpeg";
    }
}
