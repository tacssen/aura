package app.aura.companion;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.os.Handler;
import android.os.Looper;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.function.BooleanSupplier;

final class AuraVoiceHelper {
    interface SpeechStateListener {
        void onSpeakingChanged(String requestId, boolean speaking, String error);
    }

    private final Context context;
    private final SpeechStateListener stateListener;
    private TextToSpeech systemTts;
    private volatile boolean ttsInitialized;
    private volatile boolean chineseTtsSupported;
    private volatile String currentUtterance = "";
    private String systemRequestId = "";
    private boolean systemStarted;
    private String cloudRequestId = "";
    private MediaPlayer cloudPlayer;
    private File cloudFile;
    private boolean cloudPending;
    private long playbackVersion;

    AuraVoiceHelper(Context context, SpeechStateListener listener) {
        this.context = context.getApplicationContext();
        this.stateListener = listener;
        try {
            systemTts = new TextToSpeech(this.context, status -> new Handler(Looper.getMainLooper()).post(() -> {
                if (status != TextToSpeech.SUCCESS || systemTts == null) return;
                int language = systemTts.setLanguage(Locale.SIMPLIFIED_CHINESE);
                chineseTtsSupported = language >= TextToSpeech.LANG_AVAILABLE;
                systemTts.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build());
                systemTts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override public void onStart(String utteranceId) { startUtterance(utteranceId); }
                    @Override public void onDone(String utteranceId) { finishUtterance(utteranceId, null); }
                    @Override public void onError(String utteranceId) { finishUtterance(utteranceId, "手机中文声音暂时不可用，可在声音设置下载语音包"); }
                    @Override public void onStop(String utteranceId, boolean interrupted) { finishUtterance(utteranceId, null); }
                });
                ttsInitialized = true;
            }));
        } catch (RuntimeException ignored) {
        }
    }

    JSONObject checkCapabilities() throws Exception {
        return new JSONObject()
                .put("systemTtsReady", ttsInitialized)
                .put("chineseTtsSupported", chineseTtsSupported)
                .put("systemSttAvailable", SpeechRecognizer.isRecognitionAvailable(context));
    }

    private synchronized void startUtterance(String id) {
        if (!currentUtterance.equals(id)) return;
        systemStarted = true;
        stateListener.onSpeakingChanged(systemRequestId, true, null);
    }

    private synchronized void finishUtterance(String id, String error) {
        if (!currentUtterance.equals(id)) return;
        String request = systemRequestId;
        currentUtterance = "";
        systemRequestId = "";
        stateListener.onSpeakingChanged(request, false, error);
    }

    synchronized void stopAllPlayback() { stopPlayback(true); }

    private void stopPlayback(boolean notify) {
        playbackVersion++;
        String previous = !currentUtterance.isEmpty() ? systemRequestId
                : cloudPlayer != null || cloudPending ? cloudRequestId : "";
        currentUtterance = "";
        systemRequestId = "";
        cloudRequestId = "";
        cloudPending = false;
        if (systemTts != null && ttsInitialized) systemTts.stop();
        disposePlayer();
        if (notify && !previous.isEmpty()) stateListener.onSpeakingChanged(previous, false, null);
    }

    private void disposePlayer() {
        MediaPlayer player = cloudPlayer;
        File file = cloudFile;
        cloudPlayer = null;
        cloudFile = null;
        if (player != null) player.release();
        if (file != null) file.delete();
    }

    synchronized boolean speakSystemChinese(String requestId, String rawText) {
        stopPlayback(false);
        if (!ttsInitialized || !chineseTtsSupported) return false;
        String clean = cleanMarkdownForSpeech(rawText);
        if (clean.isEmpty()) {
            stateListener.onSpeakingChanged(requestId, false, null);
            return true;
        }
        String uid = "aura_tts_" + playbackVersion;
        currentUtterance = uid;
        systemRequestId = requestId;
        systemStarted = false;
        int maxLength = TextToSpeech.getMaxSpeechInputLength();
        int code = systemTts.speak(clean.substring(0, Math.min(clean.length(), maxLength)), TextToSpeech.QUEUE_FLUSH, null, uid);
        if (code != TextToSpeech.SUCCESS) {
            currentUtterance = "";
            systemRequestId = "";
        }
        if (code == TextToSpeech.SUCCESS) {
            new Handler(Looper.getMainLooper()).postDelayed(() -> {
                synchronized (this) {
                    if (!uid.equals(currentUtterance) || systemStarted) return;
                    finishUtterance(uid, "手机声音未能开始，可在声音设置下载语音包");
                    systemTts.stop();
                }
            }, 8000);
        }
        return code == TextToSpeech.SUCCESS;
    }

    void speakCloudTts(String requestId, String baseUrl, String apiKey, String model, String voice, String rawText,
            BooleanSupplier wanted) throws Exception {
        String clean = cleanMarkdownForSpeech(rawText);
        if (clean.isEmpty()) {
            stateListener.onSpeakingChanged(requestId, false, null);
            return;
        }
        final long ticket;
        synchronized (this) {
            if (!wanted.getAsBoolean()) return;
            stopPlayback(false);
            ticket = playbackVersion;
            cloudPending = true;
            cloudRequestId = requestId;
        }
        File temp = null;
        MediaPlayer prepared = null;
        boolean owned = false;
        try {
            if (clean.length() > 1800) clean = clean.substring(0, 1800);
            temp = File.createTempFile("aura_tts_", ".mp3", context.getCacheDir());
            downloadSpeech(baseUrl, apiKey, model, voice, clean, temp, wanted);
            synchronized (this) {
                if (ticket != playbackVersion || !wanted.getAsBoolean()) return;
            }
            prepared = new MediaPlayer();
            prepared.setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build());
            prepared.setDataSource(temp.getAbsolutePath());
            prepared.prepare();

            synchronized (this) {
                if (ticket != playbackVersion || !wanted.getAsBoolean()) return;
                prepared.setOnCompletionListener(player -> endCloudVoice(ticket, null));
                prepared.setOnErrorListener((player, what, extra) -> {
                    endCloudVoice(ticket, "云端声音播放失败");
                    return true;
                });
                prepared.start();
                cloudPlayer = prepared;
                cloudFile = temp;
                cloudPending = false;
                owned = true;
                stateListener.onSpeakingChanged(requestId, true, null);
            }
        } finally {
            if (!owned) {
                if (prepared != null) prepared.release();
                if (temp != null) temp.delete();
                synchronized (this) { if (ticket == playbackVersion) cloudPending = false; }
            }
        }
    }

    private synchronized void endCloudVoice(long ticket, String error) {
        if (ticket != playbackVersion) return;
        disposePlayer();
        stateListener.onSpeakingChanged(cloudRequestId, false, error);
        cloudRequestId = "";
    }

    private static void downloadSpeech(String baseUrl, String apiKey, String model, String voice, String text, File output, BooleanSupplier wanted) throws Exception {
        URL url = new URL(baseUrl.replaceAll("/+$", "") + "/audio/speech");
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        try {
            conn.setInstanceFollowRedirects(false);
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(12_000);
            conn.setReadTimeout(25_000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            conn.setRequestProperty("Authorization", "Bearer " + apiKey.trim());
            JSONObject payload = new JSONObject().put("model", model).put("input", text).put("response_format", "mp3");
            if (voice != null && !voice.trim().isEmpty()) payload.put("voice", voice.trim());
            try (OutputStream out = conn.getOutputStream()) {
                out.write(payload.toString().getBytes(StandardCharsets.UTF_8));
            }

            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) throw new IllegalStateException("云端朗读暂不可用");
            try (InputStream in = conn.getInputStream(); OutputStream out = new FileOutputStream(output)) {
                byte[] buffer = new byte[8192];
                int length, total = 0;
                while (wanted.getAsBoolean() && (length = in.read(buffer)) > 0) {
                    total += length;
                    if (total > 15 * 1024 * 1024) throw new IllegalStateException("语音响应过长");
                    out.write(buffer, 0, length);
                }
            }
        } finally {
            conn.disconnect();
        }
    }

    static String cleanMarkdownForSpeech(String markdown) {
        if (markdown == null) return "";
        return markdown
                .replaceAll("```[\\s\\S]*?```", " 代码片段已省略。 ")
                .replaceAll("`([^`]+)`", "$1")
                .replaceAll("!\\[[^\\]]*\\]\\([^)]*\\)", "")
                .replaceAll("\\[([^\\]]+)\\]\\([^)]*\\)", "$1")
                .replaceAll("[#*>_~|]+", " ")
                .replaceAll("\\s+", " ")
                .trim();
    }
}
