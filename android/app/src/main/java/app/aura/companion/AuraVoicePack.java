package app.aura.companion;

import android.content.Context;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.concurrent.atomic.AtomicBoolean;

final class AuraVoicePack {
    private static final long SIZE = 53_517_430L;
    private static final String SHA256 = "f085f5079e05f039b800aeb542f5253c26a303211b0c6465d0d9387977855a63";
    private static final String PATH = "/csukuangfj/vits-melo-tts-zh_en/resolve/main/model.int8.onnx";
    private static final String[] SOURCES = { "https://hf-mirror.com" + PATH, "https://huggingface.co" + PATH };
    private final Context context;
    private final File folder;
    private final File model;
    private final AtomicBoolean downloading = new AtomicBoolean();
    private volatile long received;
    private volatile String status = "missing";

    AuraVoicePack(Context context) {
        this.context = context;
        folder = new File(context.getFilesDir(), "voice/melo-tts-v1");
        model = new File(folder, "model.int8.onnx");
    }

    boolean isReady() { return model.isFile() && model.length() == SIZE; }

    JSONObject info() throws Exception {
        return new JSONObject().put("status", downloading.get() ? "downloading" : isReady() ? "ready" : status)
                .put("progress", downloading.get() ? (double) received / SIZE : isReady() ? 1 : 0)
                .put("sizeBytes", SIZE);
    }

    void download() throws Exception {
        if (isReady() || !downloading.compareAndSet(false, true)) return;
        File part = new File(folder, "download.part");
        try {
            prepareFolder();
            if (part.exists()) part.delete();
            if (folder.getUsableSpace() < SIZE + 8_388_608L) throw new IllegalStateException("手机空间不足");
            for (int i = 0; i < SOURCES.length; i++) {
                received = 0;
                try {
                    fetch(SOURCES[i], part);
                } catch (Exception e) {
                    part.delete();
                    if (i + 1 == SOURCES.length) throw e;
                    continue;
                }
                if (!part.renameTo(model)) throw new IllegalStateException("无法保存中文语音包");
                status = "ready";
                return;
            }
        } catch (Exception e) {
            status = "failed";
            throw e;
        } finally {
            part.delete();
            downloading.set(false);
        }
    }

    void remove() {
        if (downloading.get()) throw new IllegalStateException("请等待下载结束");
        if (model.exists() && !model.delete()) throw new IllegalStateException("无法移除语音包");
        status = "missing";
    }

    File folderWithDictionaries() throws Exception {
        if (!isReady()) throw new IllegalStateException("请先下载中文语音包");
        for (String name : new String[] { "lexicon.txt", "tokens.txt", "phone.fst", "date.fst", "number.fst" }) {
            File file = new File(folder, name);
            if (file.isFile() && file.length() > 0) continue;
            File temp = new File(folder, name + ".tmp");
            try {
                try (InputStream in = context.getAssets().open("voice/tts/" + name);
                     FileOutputStream out = new FileOutputStream(temp)) {
                    byte[] buffer = new byte[16_384];
                    int n;
                    while ((n = in.read(buffer)) != -1) out.write(buffer, 0, n);
                }
                if (!temp.renameTo(file)) throw new IllegalStateException("无法准备中文词典");
            } finally {
                temp.delete();
            }
        }
        return folder;
    }

    private void prepareFolder() {
        if (!folder.isDirectory() && !folder.mkdirs()) throw new IllegalStateException("无法保存中文语音包");
    }

    private void fetch(String address, File dest) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        HttpURLConnection connection = null;
        try {
            URL next = new URL(address);
            for (int i = 0; i < 5; i++) {
                if (!"https".equals(next.getProtocol())) throw new IllegalStateException("语音包下载地址无效");
                connection = (HttpURLConnection) next.openConnection();
                connection.setInstanceFollowRedirects(false);
                connection.setConnectTimeout(15_000);
                connection.setReadTimeout(25_000);
                int code = connection.getResponseCode();
                if (code == 200) break;
                String location = connection.getHeaderField("Location");
                connection.disconnect();
                connection = null;
                if (code < 300 || code >= 400 || location == null) throw new java.io.IOException("下载服务暂不可用");
                next = new URL(next, location);
            }
            if (connection == null) throw new java.io.IOException("下载服务暂不可用");
            long started = android.os.SystemClock.elapsedRealtime();
            try (InputStream in = connection.getInputStream(); FileOutputStream out = new FileOutputStream(dest)) {
                byte[] buffer = new byte[65_536];
                int count;
                while ((count = in.read(buffer)) != -1) {
                    received += count;
                    if (received > SIZE) throw new IllegalStateException("语音包大小不符");
                    if (android.os.SystemClock.elapsedRealtime() - started > 8 * 60_000) throw new java.io.IOException("下载超时");
                    digest.update(buffer, 0, count);
                    out.write(buffer, 0, count);
                }
                out.getFD().sync();
            }
            StringBuilder hash = new StringBuilder();
            for (byte b : digest.digest()) {
                int value = b & 255;
                hash.append(Character.forDigit(value >>> 4, 16)).append(Character.forDigit(value & 15, 16));
            }
            if (received != SIZE || !SHA256.contentEquals(hash)) throw new IllegalStateException("语音包校验失败，请重试");
        } finally {
            if (connection != null) connection.disconnect();
        }
    }
}
