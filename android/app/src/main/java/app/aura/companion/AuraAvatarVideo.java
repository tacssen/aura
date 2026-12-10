package app.aura.companion;

import android.content.Context;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

final class AuraAvatarVideo {
    private static final String API = "https://dashscope.aliyuncs.com/api/v1";
    private static final int VIDEO_LIMIT = 24 * 1024 * 1024;

    static String submit(String key, String dataUrl, String prompt) throws Exception {
        if (dataUrl.length() > 2_000_000 || !dataUrl.startsWith("data:image/jpeg;base64,")) {
            throw new IllegalArgumentException("请选择可用于生成的照片");
        }
        JSONObject frames = new JSONObject().put("first_frame_url", dataUrl).put("last_frame_url", dataUrl).put("prompt", prompt);
        JSONObject params = new JSONObject().put("resolution", "480P").put("duration", 5)
                .put("prompt_extend", false).put("watermark", true);
        JSONObject request = new JSONObject().put("model", "wan2.2-kf2v-flash").put("input", frames).put("parameters", params);
        String id = json("/services/aigc/image2video/video-synthesis", key, request).getJSONObject("output").getString("task_id");
        if (!id.matches("[A-Za-z0-9_-]{8,90}")) throw new IllegalStateException("未取得生成任务编号");
        return id;
    }

    static JSONObject poll(Context context, String key, String requestId) throws Exception {
        if (!requestId.matches("[A-Za-z0-9_-]{8,90}")) throw new IllegalArgumentException("生成任务编号无效");
        JSONObject result = json("/tasks/" + requestId, key, null).getJSONObject("output");
        String status = result.getString("task_status");
        JSONObject response = new JSONObject().put("status", status);
        if ("SUCCEEDED".equals(status)) {
            response.put("relPath", download(context, requestId, result.getString("video_url")));
        }
        return response;
    }

    private static JSONObject json(String path, String key, JSONObject payload) throws Exception {
        if (key == null || key.trim().isEmpty()) throw new IllegalStateException("请先连接阿里云百炼");
        HttpURLConnection connection = (HttpURLConnection) new URL(API + path).openConnection();
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(12_000);
            connection.setReadTimeout(25_000);
            connection.setRequestProperty("Authorization", "Bearer " + key);
            if (payload != null) {
                connection.setRequestMethod("POST");
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                connection.setRequestProperty("X-DashScope-Async", "enable");
                byte[] data = payload.toString().getBytes(StandardCharsets.UTF_8);
                connection.setFixedLengthStreamingMode(data.length);
                try (OutputStream out = connection.getOutputStream()) { out.write(data); }
            }
            int code = connection.getResponseCode();
            if (code < 200 || code >= 300) {
                if (code == 401 || code == 403) throw new IllegalStateException("百炼连接验证失败");
                throw new IllegalStateException("百炼暂未完成请求（" + code + "）");
            }
            try (InputStream in = connection.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                copy(in, out, 128_000);
                return new JSONObject(new String(out.toByteArray(), StandardCharsets.UTF_8));
            }
        } finally {
            connection.disconnect();
        }
    }

    private static String download(Context context, String taskId, String address) throws Exception {
        File folder = new File(context.getFilesDir(), "media/avatars");
        if (!folder.isDirectory() && !folder.mkdirs()) throw new IllegalStateException("无法保存视频");
        String fileName = "video_" + taskId + ".mp4";
        File target = new File(folder, fileName);
        if (target.isFile() && target.length() > 1024) return "media/avatars/" + fileName;
        File partial = File.createTempFile("avatar_", ".part", folder);
        HttpURLConnection connection = null;
        try {
            URL next = new URL(address);
            for (int i = 0; i < 4; i++) {
                String host = next.getHost().toLowerCase(java.util.Locale.ROOT);
                if (!"https".equals(next.getProtocol()) ||
                        !(host.endsWith(".aliyuncs.com") || host.endsWith(".alicdn.com"))) {
                    throw new IllegalStateException("视频下载地址无效");
                }
                connection = (HttpURLConnection) next.openConnection();
                connection.setInstanceFollowRedirects(false);
                connection.setConnectTimeout(12_000);
                connection.setReadTimeout(30_000);
                int code = connection.getResponseCode();
                if (code == 200) break;
                String targetUrl = connection.getHeaderField("Location");
                connection.disconnect();
                connection = null;
                if (code < 300 || code >= 400 || targetUrl == null) break;
                next = new URL(next, targetUrl);
            }
            if (connection == null) throw new IllegalStateException("视频暂未下载");
            try (InputStream in = connection.getInputStream(); OutputStream out = new FileOutputStream(partial)) {
                copy(in, out, VIDEO_LIMIT);
            }
            if (partial.length() < 1024 || !partial.renameTo(target)) throw new IllegalStateException("视频无法保存");
            return "media/avatars/" + fileName;
        } finally {
            if (connection != null) connection.disconnect();
            partial.delete();
        }
    }

    private static void copy(InputStream in, OutputStream out, int limit) throws Exception {
        byte[] buffer = new byte[16 * 1024];
        int n, total = 0;
        while ((n = in.read(buffer)) != -1) {
            total += n;
            if (total > limit) throw new IllegalStateException("生成内容过大");
            out.write(buffer, 0, n);
        }
    }
}
