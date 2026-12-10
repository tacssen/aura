package app.aura.companion;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.res.AssetManager;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.AudioTrack;
import android.media.MediaRecorder;
import android.util.Log;

import com.k2fsa.sherpa.onnx.GeneratedAudio;
import com.k2fsa.sherpa.onnx.OfflineTts;
import com.k2fsa.sherpa.onnx.OfflineTtsConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsVitsModelConfig;
import com.k2fsa.sherpa.onnx.OnlineModelConfig;
import com.k2fsa.sherpa.onnx.OnlineRecognizer;
import com.k2fsa.sherpa.onnx.OnlineRecognizerConfig;
import com.k2fsa.sherpa.onnx.OnlineStream;
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

final class AuraOfflineVoice {
    interface SpeechListener {
        void state(String requestId, boolean speaking, double level, String error);
    }

    private static final String TAG = "AuraOfflineVoice";
    private static final int SAMPLE_RATE = 16_000;
    private static final String ASR = "voice/asr/";
    private final AssetManager assets;
    private final SpeechListener listener;
    private final AuraVoicePack voicePack;
    private final ExecutorService recognizerThread = Executors.newSingleThreadExecutor();
    private final ExecutorService speakerThread = Executors.newSingleThreadExecutor();
    private final AtomicInteger playback = new AtomicInteger();
    private final Object trackLock = new Object();
    private volatile Capture capture;
    private volatile AudioTrack currentTrack;
    private String speechRequestId = "";
    private OnlineRecognizer recognizer;
    private OfflineTts synthesizer;

    private static final class Capture {
        final AudioRecord recorder;
        final CompletableFuture<String> result = new CompletableFuture<>();
        volatile boolean stopping;
        volatile boolean cancelled;
        volatile double level;
        volatile boolean endpoint;
        volatile String partial = "";

        Capture(AudioRecord recorder) {
            this.recorder = recorder;
        }

        synchronized void stop(boolean cancel) {
            cancelled |= cancel;
            if (stopping) return;
            stopping = true;
            try {
                recorder.stop();
            } catch (IllegalStateException ignored) {
            }
        }
    }

    AuraOfflineVoice(Context context, AuraVoicePack voicePack, SpeechListener listener) {
        this.voicePack = voicePack;
        this.assets = context.getAssets();
        this.listener = listener;
    }

    private OnlineRecognizer getRecognizer() {
        if (recognizer == null) {
            OnlineTransducerModelConfig transducer = new OnlineTransducerModelConfig();
            transducer.setEncoder(ASR + "encoder.onnx");
            transducer.setDecoder(ASR + "decoder.onnx");
            transducer.setJoiner(ASR + "joiner.onnx");
            OnlineModelConfig model = new OnlineModelConfig();
            model.setTokens(ASR + "tokens.txt");
            model.setNumThreads(2);
            model.setModelType("zipformer");
            model.setTransducer(transducer);
            OnlineRecognizerConfig config = new OnlineRecognizerConfig();
            config.setModelConfig(model);
            recognizer = new OnlineRecognizer(assets, config);
        }
        return recognizer;
    }

    @SuppressLint("MissingPermission")
    synchronized void startRecording() throws Exception {
        if (capture != null) {
            if (!capture.cancelled) throw new IllegalStateException("麦克风正在使用");
            try { capture.result.get(3, TimeUnit.SECONDS); }
            catch (java.util.concurrent.ExecutionException ignored) { }
            capture = null;
        }
        stopSpeaking(true);
        int buffer = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        if (buffer <= 0) throw new IllegalStateException("此设备无法打开麦克风");
        AudioRecord recorder = new AudioRecord(
                MediaRecorder.AudioSource.VOICE_RECOGNITION, SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT, Math.max(buffer, SAMPLE_RATE * 2 * 2));
        try {
            if (recorder.getState() != AudioRecord.STATE_INITIALIZED) throw new IllegalStateException("麦克风未就绪");
            recorder.startRecording();
            if (recorder.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) throw new IllegalStateException("麦克风不可用");
            Capture active = new Capture(recorder);
            capture = active;
            recognizerThread.execute(() -> listen(active));
        } catch (RuntimeException e) {
            recorder.release();
            throw e;
        }
    }

    private void listen(Capture active) {
        OnlineStream stream = null;
        String transcription = "";
        Throwable failure = null;
        try {
            OnlineRecognizer engine = getRecognizer();
            stream = engine.createStream("");
            short[] pcm = new short[960];
            StringBuilder prior = new StringBuilder();
            int total = 0;
            while (!active.stopping) {
                int count = active.recorder.read(pcm, 0, pcm.length);
                if (count <= 0) {
                    if (active.stopping) break;
                    throw new IllegalStateException("麦克风录音中断");
                }
                total += count;
                float[] samples = new float[count];
                for (int i = 0; i < count; i++) samples[i] = pcm[i] / 32768f;
                active.level = level(samples, 0, count);
                stream.acceptWaveform(samples, SAMPLE_RATE);
                while (engine.isReady(stream)) engine.decode(stream);
                String current = engine.getResult(stream).getText().trim();
                active.partial = prior.length() == 0 ? current : prior + (current.isEmpty() ? "" : " " + current);
                if (engine.isEndpoint(stream) && !current.isEmpty()) {
                    active.endpoint = true;
                    if (prior.length() > 0) prior.append(' ');
                    prior.append(current);
                    engine.reset(stream);
                } else if (active.level > 0.16 && !current.isEmpty()) {
                    active.endpoint = false;
                }
                if (total >= SAMPLE_RATE * 120) {
                    active.endpoint = true;
                    active.stop(false);
                }
            }
            if (!active.cancelled) {
                stream.acceptWaveform(new float[SAMPLE_RATE / 3], SAMPLE_RATE);
                stream.inputFinished();
                while (engine.isReady(stream)) engine.decode(stream);
                String tail = engine.getResult(stream).getText().trim();
                transcription = (prior + (tail.isEmpty() ? "" : " " + tail)).trim();
            }
        } catch (Exception | LinkageError e) {
            Log.e(TAG, "Offline ASR failed", e);
            failure = e;
        } finally {
            try {
                active.stop(false);
                active.recorder.release();
                if (stream != null) stream.release();
            } finally {
                if (active.cancelled) active.result.complete("");
                else if (failure != null) active.result.completeExceptionally(new IllegalStateException("本机听写暂时不可用", failure));
                else active.result.complete(transcription);
            }
        }
    }

    synchronized void cancelRecording() {
        Capture active = capture;
        if (active != null) active.stop(true);
    }

    String finishRecording() throws Exception {
        Capture active;
        synchronized (this) {
            active = capture;
            if (active == null) return "";
            active.stop(false);
        }
        try {
            return active.result.get(12, TimeUnit.SECONDS);
        } finally {
            synchronized (this) {
                if (capture == active && active.result.isDone()) capture = null;
                else active.stop(true);
            }
        }
    }

    double recordingLevel() { Capture active = capture; return active == null ? 0 : active.level; }
    boolean atEndpoint() { Capture active = capture; return active != null && active.endpoint; }
    String partialText() { Capture active = capture; return active == null ? "" : active.partial; }

    private OfflineTts getSynthesizer() throws Exception {
        if (synthesizer == null) {
            String path = voicePack.folderWithDictionaries().getAbsolutePath() + "/";
            OfflineTtsVitsModelConfig vits = new OfflineTtsVitsModelConfig();
            vits.setModel(path + "model.int8.onnx");
            vits.setLexicon(path + "lexicon.txt");
            vits.setTokens(path + "tokens.txt");
            OfflineTtsModelConfig model = new OfflineTtsModelConfig();
            model.setVits(vits);
            model.setNumThreads(Math.min(4, Math.max(2, Runtime.getRuntime().availableProcessors() / 2)));
            OfflineTtsConfig config = new OfflineTtsConfig();
            config.setModel(model);
            config.setRuleFsts(path + "phone.fst," + path + "date.fst," + path + "number.fst");
            synthesizer = new OfflineTts(null, config);
        }
        return synthesizer;
    }

    synchronized void speak(String requestId, String text) {
        String clean = AuraVoiceHelper.cleanMarkdownForSpeech(text);
        if (clean.isEmpty()) {
            listener.state(requestId, false, 0, null);
            return;
        }
        int ticket = playback.incrementAndGet();
        pauseTrack();
        speechRequestId = requestId;
        speakerThread.execute(() -> render(ticket, requestId, clean));
    }

    private void render(int ticket, String requestId, String text) {
        if (ticket != playback.get()) return;
        AudioTrack track = null;
        String error = null;
        try {
            OfflineTts engine = getSynthesizer();
            int rate = engine.sampleRate();
            if (ticket != playback.get()) return;
            // Let Android choose a frame-aligned buffer for the current audio route.
            track = new AudioTrack.Builder()
                    .setAudioAttributes(new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
                    .setAudioFormat(new AudioFormat.Builder().setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                            .setEncoding(AudioFormat.ENCODING_PCM_16BIT).build())
                    .setTransferMode(AudioTrack.MODE_STREAM)
                    .build();
            int bufferFrames = track.getBufferSizeInFrames();
            int defaultFrame = Math.max(256, rate / 20);
            int frame = bufferFrames > 0 ? Math.max(256, Math.min(defaultFrame, bufferFrames / 2)) : defaultFrame;
            short[] pcm = new short[frame];
            long written = 0;
            synchronized (trackLock) {
                if (ticket != playback.get()) return;
                currentTrack = track;
            }
            for (String phrase : phrases(text)) {
                if (ticket != playback.get()) break;
                GeneratedAudio audio = engine.generate(phrase, 0, 1.05f);
                if (ticket != playback.get()) break;
                float[] samples = audio == null ? null : audio.getSamples();
                if (samples == null || samples.length == 0) continue;
                synchronized (trackLock) {
                    if (ticket != playback.get()) break;
                    if (track.getPlayState() != AudioTrack.PLAYSTATE_PLAYING) track.play();
                }
                for (int start = 0; start < samples.length && ticket == playback.get(); start += frame) {
                    int size = Math.min(frame, samples.length - start);
                    for (int i = 0; i < size; i++) {
                        pcm[i] = (short) Math.round(Math.max(-1f, Math.min(1f, samples[start + i])) * 32767);
                    }
                    if (ticket != playback.get()) break;
                    int n = track.write(pcm, 0, size, AudioTrack.WRITE_BLOCKING);
                    if (n < 0) {
                        if (ticket != playback.get()) break;
                        throw new IllegalStateException("音频输出失败: " + n);
                    }
                    written += n;
                    if (n < size) break;
                    if (ticket == playback.get()) listener.state(requestId, true, level(samples, start, n), null);
                }
            }
            if (written > 0 && ticket == playback.get()) {
                long drainMs = Math.max(900L, (bufferFrames > 0 ? bufferFrames * 1000L / Math.max(1, rate) : 0L) + 500L);
                long endBy = android.os.SystemClock.elapsedRealtime() + drainMs;
                while (ticket == playback.get() && Integer.toUnsignedLong(track.getPlaybackHeadPosition()) < written &&
                        android.os.SystemClock.elapsedRealtime() < endBy) Thread.sleep(20);
            }
        } catch (Exception | LinkageError e) {
            Log.e(TAG, "Offline TTS failed", e);
            error = "本机朗读暂时不可用";
        } finally {
            synchronized (trackLock) {
                if (currentTrack == track) currentTrack = null;
                if (track != null) track.release();
            }
            synchronized (this) {
                if (ticket == playback.get()) {
                    speechRequestId = "";
                    listener.state(requestId, false, 0, error);
                }
            }
        }
    }

    private static List<String> phrases(String text) {
        List<String> result = new ArrayList<>();
        StringBuilder current = new StringBuilder();
        for (String rawSentence : text.split("(?<=[。！？；.!?;])")) {
            String sentence = rawSentence.trim();
            if (sentence.isEmpty()) continue;
            if (current.length() > 0 && (current.length() >= 8 || current.length() + sentence.length() > 48)) {
                result.add(current.toString());
                current.setLength(0);
            }
            if (sentence.length() <= 48) {
                current.append(sentence);
                if (current.length() >= 8) {
                    result.add(current.toString());
                    current.setLength(0);
                }
                continue;
            }
            for (String rawClause : sentence.split("(?<=[，、,:：])")) {
                String clause = rawClause.trim();
                if (clause.isEmpty()) continue;
                if (current.length() > 0 && current.length() + clause.length() > 48) {
                    result.add(current.toString());
                    current.setLength(0);
                }
                int start = 0;
                while (clause.length() - start > 56) {
                    if (current.length() > 0) {
                        result.add(current.toString());
                        current.setLength(0);
                    }
                    int end = start + 56;
                    if (Character.isHighSurrogate(clause.charAt(end - 1))) end--;
                    result.add(clause.substring(start, end));
                    start = end;
                }
                current.append(clause.substring(start));
            }
            if (current.length() >= 8) {
                result.add(current.toString());
                current.setLength(0);
            }
        }
        if (current.length() > 0) result.add(current.toString());
        return result;
    }

    void removeVoicePack() throws Exception {
        stopSpeaking(true);
        CompletableFuture<Void> removal = new CompletableFuture<>();
        speakerThread.execute(() -> {
            try {
                if (synthesizer != null) {
                    synthesizer.release();
                    synthesizer = null;
                }
                voicePack.remove();
                removal.complete(null);
            } catch (Exception | LinkageError e) {
                removal.completeExceptionally(e);
            }
        });
        removal.get(20, TimeUnit.SECONDS);
    }

    synchronized void stopSpeaking(boolean notify) {
        playback.incrementAndGet();
        pauseTrack();
        if (notify && !speechRequestId.isEmpty()) listener.state(speechRequestId, false, 0, null);
        speechRequestId = "";
    }

    private void pauseTrack() {
        synchronized (trackLock) {
            AudioTrack track = currentTrack;
            if (track != null) {
                try {
                    track.pause();
                    track.flush();
                } catch (IllegalStateException ignored) {
                }
            }
        }
    }

    private static double level(float[] data, int start, int size) {
        if (size <= 0) return 0;
        double energy = 0;
        for (int i = start; i < start + size; i++) energy += data[i] * data[i];
        return Math.min(1, Math.sqrt(energy / size) * 4);
    }
}
