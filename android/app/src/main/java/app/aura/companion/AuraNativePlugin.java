package app.aura.companion;

import android.Manifest;
import android.app.Activity;
import android.app.AlarmManager;
import android.app.NotificationManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.provider.AlarmClock;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

@CapacitorPlugin(
        name = "AuraNative",
        permissions = {
                @Permission(
                        alias = "microphone",
                        strings = { Manifest.permission.RECORD_AUDIO }
                ),
                @Permission(alias = "calendarRead", strings = { Manifest.permission.READ_CALENDAR }),
                @Permission(alias = "calendarWrite", strings = { Manifest.permission.WRITE_CALENDAR }),
                @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
        }
)
public class AuraNativePlugin extends Plugin {

    private static class StreamTaskHandle {
        volatile boolean cancelled = false;
        volatile HttpURLConnection connection = null;
        volatile boolean timedOut;
        boolean sentTools;
        volatile long progressAt = android.os.SystemClock.elapsedRealtime();
    }

    private static class ToolCallAcc {
        String id = "";
        String name = "";
        final StringBuilder args = new StringBuilder();
    }

    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final ScheduledExecutorService streamWatchdog = Executors.newSingleThreadScheduledExecutor();
    private final ConcurrentHashMap<String, StreamTaskHandle> activeStreams = new ConcurrentHashMap<>();

    private AuraDatabase db;
    private AuraKeyVault keyVault;
    private AuraMediaAndBackup mediaAndBackup;
    private AuraVoiceHelper voiceHelper;
    private AuraOfflineVoice offlineVoice;
    private AuraVoicePack voicePack;
    private final Object speechLock = new Object();
    private volatile long speechVersion;
    private String speechOwner = "";
    private Uri lastPickedBackupUri;

    @Override
    public void load() {
        db = AuraDatabase.getInstance(getContext());
        keyVault = new AuraKeyVault(getContext());
        mediaAndBackup = new AuraMediaAndBackup(getContext());
        voicePack = new AuraVoicePack(getContext());
        offlineVoice = new AuraOfflineVoice(getContext(), voicePack, this::emitSpeechState);
        voiceHelper = new AuraVoiceHelper(getContext(), (requestId, speaking, error) ->
                emitSpeechState(requestId, speaking, 0, error));
    }

    private void emitSpeechState(String requestId, boolean speaking, double level, String error) {
        JSObject ev = new JSObject().put("requestId", requestId).put("speaking", speaking).put("level", level);
        if (error != null) ev.put("error", error);
        notifyListeners("ttsState", ev);
    }

    private void stopPlaybackLocked() {
        speechVersion++;
        speechOwner = "";
        offlineVoice.stopSpeaking(true);
        voiceHelper.stopAllPlayback();
    }

    @Override
    protected void handleOnPause() {
        if (offlineVoice != null) offlineVoice.cancelRecording();
        super.handleOnPause();
    }

    @PluginMethod
    public void animationPreferences(PluginCall call) {
        float scale = Settings.Global.getFloat(getContext().getContentResolver(), Settings.Global.ANIMATOR_DURATION_SCALE, 1.0f);
        call.resolve(new JSObject().put("reduceMotion", scale == 0.0f));
    }

    @PluginMethod
    public void initApp(PluginCall call) {
        executor.execute(() -> {
            db = AuraDatabase.getInstance(getContext());
            int recovered = db.recoverInterruptedStreams();
            boolean reduceMotion = false;
            try {
                float animScale = Settings.Global.getFloat(
                        getContext().getContentResolver(),
                        Settings.Global.ANIMATOR_DURATION_SCALE,
                        1.0f
                );
                reduceMotion = animScale == 0.0f;
            } catch (Exception ignored) {
            }

            if (getActivity() instanceof MainActivity) {
                ((MainActivity) getActivity()).requestInsetsRefresh();
            }

            JSObject ret = new JSObject();
            ret.put("platform", "android");
            ret.put("recoveredCount", recovered);
            ret.put("reduceMotion", reduceMotion);
            ret.put("fontScale", getContext().getResources().getConfiguration().fontScale);
            ret.put("filesDirPath", getContext().getFilesDir().getAbsolutePath());
            call.resolve(ret);
        });
    }

    // ==================== KV / 设置 / 密钥保险箱 ====================

    @PluginMethod
    public void getKv(PluginCall call) {
        final String key = call.getString("key", "");
        executor.execute(() -> {
            JSObject ret = new JSObject();
            ret.put("value", db.getKv(key));
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void putKv(PluginCall call) {
        final String key = call.getString("key", "");
        final String value = call.getString("value", "");
        executor.execute(() -> {
            db.putKv(key, value);
            call.resolve();
        });
    }

    @PluginMethod
    public void getSettings(PluginCall call) {
        executor.execute(() -> {
            JSObject ret = new JSObject();
            ret.put("settingsJson", db.getKv("settings"));
            ret.put("providersJson", db.getKv("providers"));
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void saveSettings(PluginCall call) {
        final String settingsJson = call.getString("settingsJson", "");
        final String providersJson = call.getString("providersJson", "");
        executor.execute(() -> {
            db.putKv("settings", settingsJson);
            db.putKv("providers", providersJson);
            call.resolve();
        });
    }

    @PluginMethod
    public void saveApiKey(PluginCall call) {
        final String providerId = call.getString("providerId", "default-provider");
        final String apiKey = call.getString("apiKey", "");
        executor.execute(() -> {
            try {
                keyVault.saveKey(providerId, apiKey);
                String trimmed = apiKey == null ? "" : apiKey.trim();
                JSObject ret = new JSObject();
                ret.put("hasKey", !trimmed.isEmpty());
                ret.put("maskedKey", AuraKeyVault.maskKey(trimmed));
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("保存加密密钥失败: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void getApiKeyInfo(PluginCall call) {
        final String providerId = call.getString("providerId", "default-provider");
        executor.execute(() -> {
            String k = keyVault.getKey(providerId);
            JSObject ret = new JSObject();
            ret.put("hasKey", !k.isEmpty());
            ret.put("maskedKey", AuraKeyVault.maskKey(k));
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void deleteApiKey(PluginCall call) {
        final String providerId = call.getString("providerId", "default-provider");
        executor.execute(() -> {
            keyVault.deleteKey(providerId);
            call.resolve();
        });
    }

    // ==================== 角色、会话、消息、记忆与摘要 ====================

    @PluginMethod
    public void listRoles(PluginCall call) {
        executor.execute(() -> {
            JSObject ret = new JSObject();
            ret.put("rolesJson", db.listRoles().toString());
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void upsertRole(PluginCall call) {
        final String roleJson = call.getString("roleJson", "");
        executor.execute(() -> {
            try {
                db.upsertRoleFromJson(roleJson);
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    @PluginMethod
    public void deleteRole(PluginCall call) {
        final String id = call.getString("id", "");
        executor.execute(() -> {
            db.deleteRoleCascade(id);
            call.resolve();
        });
    }

    @PluginMethod
    public void listSessions(PluginCall call) {
        final String roleId = call.getString("roleId", "role-aura");
        final String search = call.getString("search", "");
        executor.execute(() -> {
            JSONArray arr = db.listSessions(roleId, search);
            JSObject ret = new JSObject();
            ret.put("sessionsJson", arr.toString());
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void upsertSession(PluginCall call) {
        final String sessionJson = call.getString("sessionJson", "");
        executor.execute(() -> {
            try {
                db.upsertSessionFromJson(sessionJson);
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    @PluginMethod
    public void countSessionDerivedMemories(PluginCall call) {
        final String id = call.getString("id", "");
        executor.execute(() -> {
            JSObject ret = new JSObject();
            ret.put("count", db.countAutoMemoriesBySession(id));
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void deleteSession(PluginCall call) {
        final String id = call.getString("id", "");
        executor.execute(() -> {
            int invalidated = db.deleteSessionAndInvalidateDerived(id);
            JSObject ret = new JSObject();
            ret.put("invalidatedMemories", invalidated);
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void listMessages(PluginCall call) {
        final String sessionId = call.getString("sessionId", "");
        executor.execute(() -> {
            JSONArray arr = db.listMessages(sessionId);
            JSObject ret = new JSObject();
            ret.put("messagesJson", arr.toString());
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void upsertMessage(PluginCall call) {
        final String messageJson = call.getString("messageJson", "");
        executor.execute(() -> {
            try {
                db.upsertMessageFromJson(messageJson);
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    @PluginMethod
    public void listMemories(PluginCall call) {
        final String roleId = call.getString("roleId", "role-aura");
        final boolean includeInactive = Boolean.TRUE.equals(call.getBoolean("includeInactive", false));
        executor.execute(() -> {
            JSObject ret = new JSObject();
            ret.put("memoriesJson", db.listMemories(roleId, includeInactive).toString());
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void saveUserMemory(PluginCall call) {
        final String memoryJson = call.getString("memoryJson", "");
        executor.execute(() -> {
            try {
                JSONObject saved = db.saveUserMemory(memoryJson);
                JSObject ret = new JSObject();
                ret.put("memoryJson", saved.toString());
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    @PluginMethod
    public void applyMemoryProposals(PluginCall call) {
        final String batchKey = call.getString("batchKey", "");
        final String roleId = call.getString("roleId", "");
        final String sessionId = call.getString("sessionId", "");
        final long upToMsgTime = call.getLong("upToMsgTime", 0L);
        final String proposalsJson = call.getString("proposalsJson", "[]");
        executor.execute(() -> {
            try {
                JSONObject res = db.applyMemoryProposalsTransaction(
                        batchKey,
                        roleId,
                        sessionId,
                        upToMsgTime,
                        new JSONArray(proposalsJson)
                );
                JSObject ret = new JSObject();
                ret.put("resultJson", res.toString());
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    @PluginMethod
    public void getLastProcessedMsgTime(PluginCall call) {
        final String sessionId = call.getString("sessionId", "");
        executor.execute(() -> {
            JSObject ret = new JSObject();
            ret.put("upToMsgTime", db.getLastProcessedMsgTime(sessionId));
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void listSessionSummaries(PluginCall call) {
        final String sessionId = call.getString("sessionId", "");
        executor.execute(() -> {
            JSObject ret = new JSObject();
            ret.put("summariesJson", db.listSessionSummaries(sessionId).toString());
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void saveSessionSummary(PluginCall call) {
        final String summaryJson = call.getString("summaryJson", "");
        executor.execute(() -> {
            try {
                db.saveSessionSummary(summaryJson);
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    @PluginMethod
    public void getBudgetStats(PluginCall call) {
        executor.execute(() -> {
            try {
                JSObject ret = new JSObject();
                ret.put("statsJson", db.getTodayBudgetStats().toString());
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    /**
     * 后台预算制非流式 JSON 完成请求（用于记忆提炼与块式摘要）：
     * 严格在发出网络请求前原子预扣留当日调用次数与 Token 额度！
     */
    @PluginMethod
    public void completeWithBudget(PluginCall call) {
        final String taskId = call.getString("taskId", "bg_" + System.currentTimeMillis());
        final String taskType = call.getString("taskType", "memory");
        final String roleId = call.getString("roleId", "role-aura");
        final int reserveTokens = call.getInt("reserveTokens", 1200);
        final int maxDailyCalls = call.getInt("maxDailyCalls", 25);
        final int maxDailyTokens = call.getInt("maxDailyTokens", 30000);

        final String providerId = call.getString("providerId", "default-provider");
        final String protocol = call.getString("protocol", "openai_compat");
        final String baseUrl = call.getString("baseUrl", "");
        final String modelId = call.getString("modelId", "");
        final String systemPrompt = call.getString("systemPrompt", "");
        final String userPrompt = call.getString("userPrompt", "");

        executor.execute(() -> {
            JSObject ret = new JSObject();
            try {
                JSONObject budgetCheck = db.reserveDailyBudget(
                        taskId, taskType, roleId, reserveTokens, maxDailyCalls, maxDailyTokens
                );
                if (!budgetCheck.optBoolean("allowed", false)) {
                    ret.put("ok", false);
                    ret.put("budgetBlocked", true);
                    ret.put("reason", budgetCheck.optString("reason", "已达今日后台预算上限"));
                    call.resolve(ret);
                    return;
                }
            } catch (Exception e) {
                call.reject(e.getMessage());
                return;
            }

            String key = keyVault.getKey(providerId);
            if (key.isEmpty() || baseUrl == null || baseUrl.isEmpty()) {
                db.finalizeBudgetTask(taskId, "released", 0, false);
                ret.put("ok", false);
                ret.put("reason", "未配置可用的后台模型密钥");
                call.resolve(ret);
                return;
            }

            String endpoint = "anthropic".equals(protocol)
                    ? baseUrl + "/messages"
                    : baseUrl + "/chat/completions";

            boolean networkDispatched = false;
            HttpURLConnection conn = null;
            try {
                URL url = new URL(endpoint);
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(40000);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");

                JSONObject payload = new JSONObject();
                payload.put("model", modelId.trim());
                payload.put("max_tokens", 1024);

                if ("anthropic".equals(protocol)) {
                    conn.setRequestProperty("x-api-key", key);
                    conn.setRequestProperty("anthropic-version", "2023-06-01");
                    if (!systemPrompt.isEmpty()) payload.put("system", systemPrompt);
                    JSONArray msgs = new JSONArray();
                    msgs.put(new JSONObject().put("role", "user").put("content", userPrompt));
                    payload.put("messages", msgs);
                } else {
                    conn.setRequestProperty("Authorization", "Bearer " + key);
                    JSONArray msgs = new JSONArray();
                    if (!systemPrompt.isEmpty()) {
                        msgs.put(new JSONObject().put("role", "system").put("content", systemPrompt));
                    }
                    msgs.put(new JSONObject().put("role", "user").put("content", userPrompt));
                    payload.put("messages", msgs);
                }

                byte[] bodyBytes = payload.toString().getBytes(StandardCharsets.UTF_8);
                networkDispatched = true;
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bodyBytes);
                    os.flush();
                }

                int code = conn.getResponseCode();
                String respStr = readAllStream(code >= 400 ? conn.getErrorStream() : conn.getInputStream());
                if (code < 200 || code >= 300) {
                    db.finalizeBudgetTask(taskId, "released", 0, false);
                    ret.put("ok", false);
                    ret.put("reason", "后台模型请求返回 " + code);
                    call.resolve(ret);
                    return;
                }

                JSONObject respJson = new JSONObject(respStr);
                String textOut = "";
                Integer actualTokens = null;
                boolean isExact = false;

                if ("anthropic".equals(protocol)) {
                    JSONArray contentArr = respJson.optJSONArray("content");
                    if (contentArr != null) {
                        for (int i = 0; i < contentArr.length(); i++) {
                            JSONObject block = contentArr.optJSONObject(i);
                            if (block != null && "text".equals(block.optString("type"))) {
                                textOut += block.optString("text", "");
                            }
                        }
                    }
                    JSONObject usage = respJson.optJSONObject("usage");
                    if (usage != null && usage.has("input_tokens")) {
                        actualTokens = usage.optInt("input_tokens", 0) + usage.optInt("output_tokens", 0);
                        isExact = true;
                    }
                } else {
                    JSONArray choices = respJson.optJSONArray("choices");
                    if (choices != null && choices.length() > 0) {
                        JSONObject msg = choices.getJSONObject(0).optJSONObject("message");
                        if (msg != null) textOut = msg.optString("content", "");
                    }
                    JSONObject usage = respJson.optJSONObject("usage");
                    if (usage != null && usage.has("total_tokens")) {
                        actualTokens = usage.optInt("total_tokens", reserveTokens);
                        isExact = true;
                    }
                }

                db.finalizeBudgetTask(taskId, "completed", actualTokens, isExact);
                ret.put("ok", true);
                ret.put("text", textOut);
                ret.put("actualTokens", actualTokens != null ? actualTokens : reserveTokens);
                ret.put("isExact", isExact);
                call.resolve(ret);
            } catch (SocketTimeoutException te) {
                // 超时结果不明：保留已预占额度 timeout_held，防止重启后无限重发扣费
                db.finalizeBudgetTask(taskId, "timeout_held", null, false);
                ret.put("ok", false);
                ret.put("reason", "后台任务网络超时，已保留本次预留预算防重复计费");
                call.resolve(ret);
            } catch (Exception e) {
                db.finalizeBudgetTask(taskId, networkDispatched ? "timeout_held" : "released", null, false);
                ret.put("ok", false);
                ret.put("reason", e.getMessage());
                call.resolve(ret);
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    // ==================== 私有媒体存储与 .aura.zip 备份恢复 ====================

    @PluginMethod
    public void saveMedia(PluginCall call) {
        final String subDir = call.getString("subDir", "misc");
        final String fileName = call.getString("fileName", "file_" + System.currentTimeMillis());
        final String base64Data = call.getString("base64Data", "");
        executor.execute(() -> {
            try {
                JSONObject res = mediaAndBackup.saveMediaBase64(subDir, fileName, base64Data);
                JSObject ret = new JSObject();
                ret.put("relPath", res.getString("relPath"));
                ret.put("absPath", res.getString("absPath"));
                ret.put("sizeBytes", res.getLong("sizeBytes"));
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("保存媒体文件失败: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void submitAvatar(PluginCall call) {
        executor.execute(() -> {
            try {
                String key = keyVault.getKey(call.getString("providerId", "video-bailian"));
                String id = AuraAvatarVideo.submit(key, call.getString("image", ""), call.getString("prompt", ""));
                call.resolve(new JSObject().put("requestId", id));
            } catch (Exception e) {
                call.reject(e instanceof IllegalStateException || e instanceof IllegalArgumentException ? e.getMessage() : "暂未提交成功，请稍后检查百炼任务");
            }
        });
    }

    @PluginMethod
    public void pollAvatar(PluginCall call) {
        executor.execute(() -> {
            try {
                String key = keyVault.getKey(call.getString("providerId", "video-bailian"));
                JSONObject result = AuraAvatarVideo.poll(getContext(), key, call.getString("requestId", ""));
                JSObject out = new JSObject().put("status", result.getString("status"));
                if (result.has("relPath")) out.put("relPath", result.getString("relPath"));
                call.resolve(out);
            } catch (Exception e) {
                call.reject(e instanceof IllegalStateException || e instanceof IllegalArgumentException ? e.getMessage() : "暂未取到生成结果");
            }
        });
    }

    @PluginMethod
    public void exportAgentFile(PluginCall call) {
        String relPath = call.getString("relPath", "");
        if (!relPath.startsWith("media/exports/")) {
            call.reject("无法找到文件");
            return;
        }
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(call.getString("mime", "text/plain"));
        intent.putExtra(Intent.EXTRA_TITLE, call.getString("fileName", "Aura.txt"));
        startActivityForResult(call, intent, "onExportAgentFile");
    }

    @ActivityCallback
    private void onExportAgentFile(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null ||
                result.getData().getData() == null) {
            call.resolve(new JSObject().put("cancelled", true));
            return;
        }
        Uri uri = result.getData().getData();
        executor.execute(() -> {
            try {
                File source = mediaAndBackup.resolveMediaRelPath(call.getString("relPath", ""));
                try (InputStream in = new FileInputStream(source);
                     OutputStream out = getContext().getContentResolver().openOutputStream(uri)) {
                    if (out == null) throw new IllegalStateException();
                    byte[] buffer = new byte[8192];
                    int read;
                    while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
                }
                call.resolve(new JSObject().put("ok", true));
            } catch (Exception e) {
                call.reject("文件未能保存");
            }
        });
    }

    @PluginMethod
    public void exportBackupZip(PluginCall call) {
        String suggestedName = "Aura-Backup-" + AuraDatabase.todayKey() + ".aura.zip";
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/zip");
        intent.putExtra(Intent.EXTRA_TITLE, suggestedName);
        startActivityForResult(call, intent, "onExportBackupResult");
    }

    @ActivityCallback
    private void onExportBackupResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            JSObject ret = new JSObject();
            ret.put("cancelled", true);
            call.resolve(ret);
            return;
        }
        final Uri targetUri = result.getData().getData();
        executor.execute(() -> {
            try {
                JSONObject out = mediaAndBackup.exportBackupArchive(targetUri, db);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("countsJson", out.optJSONObject("counts") != null ? out.optJSONObject("counts").toString() : "{}");
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("导出备份失败: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void pickAndInspectBackupZip(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        startActivityForResult(call, intent, "onPickBackupResult");
    }

    @ActivityCallback
    private void onPickBackupResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            JSObject ret = new JSObject();
            ret.put("cancelled", true);
            call.resolve(ret);
            return;
        }
        final Uri sourceUri = result.getData().getData();
        lastPickedBackupUri = sourceUri;
        executor.execute(() -> {
            try {
                JSONObject manifest = mediaAndBackup.inspectBackupArchive(sourceUri);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("manifestJson", manifest.toString());
                call.resolve(ret);
            } catch (Exception e) {
                lastPickedBackupUri = null;
                call.reject("校验备份文件失败: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void confirmRestoreBackupZip(PluginCall call) {
        final Uri uri = lastPickedBackupUri;
        if (uri == null) {
            call.reject("请先选择备份归档文件");
            return;
        }
        executor.execute(() -> {
            try {
                JSONObject res = mediaAndBackup.restoreBackupArchiveAtomic(uri);
                db = AuraDatabase.getInstance(getContext());
                lastPickedBackupUri = null;
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("countsJson", res.optJSONObject("counts") != null ? res.optJSONObject("counts").toString() : "{}");
                call.resolve(ret);
            } catch (Exception e) {
                db = AuraDatabase.getInstance(getContext());
                call.reject(e.getMessage());
            }
        });
    }

    // ==================== 邮箱 (Gmail / IMAP / SMTP)、联网、日历、MCP 工具 ====================

    @PluginMethod
    public void saveEmailConfig(PluginCall call) {
        final String email = call.getString("email", "").trim();
        final String appPassword = call.getString("appPassword", "").trim();
        final String customImap = call.getString("customImap", "").trim();
        final String customSmtp = call.getString("customSmtp", "").trim();
        executor.execute(() -> {
            try {
                JSONObject meta = new JSONObject();
                meta.put("email", email);
                meta.put("customImap", customImap);
                meta.put("customSmtp", customSmtp);
                db.putKv("email_account_meta", meta.toString());
                if (!appPassword.isEmpty()) {
                    keyVault.saveKey("connector_email_pwd", appPassword);
                }
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("hasPassword", !keyVault.getKey("connector_email_pwd").isEmpty());
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("保存邮箱配置失败: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void getEmailConfig(PluginCall call) {
        executor.execute(() -> {
            String metaStr = db.getKv("email_account_meta");
            String pwd = keyVault.getKey("connector_email_pwd");
            JSObject ret = new JSObject();
            ret.put("metaJson", metaStr);
            ret.put("hasPassword", !pwd.isEmpty());
            ret.put("maskedPassword", AuraKeyVault.maskKey(pwd));
            call.resolve(ret);
        });
    }

    @PluginMethod
    public void testEmailConnection(PluginCall call) {
        final String email = call.getString("email", "").trim();
        final String tempPass = call.getString("appPassword", "").trim();
        final String customImap = call.getString("customImap", "").trim();
        final String customSmtp = call.getString("customSmtp", "").trim();
        executor.execute(() -> {
            String pass = !tempPass.isEmpty() ? tempPass : keyVault.getKey("connector_email_pwd");
            if (email.isEmpty() || pass.isEmpty()) {
                call.reject("请填写邮箱地址与 16 位应用专用密码 / 授权码");
                return;
            }
            try {
                JSONObject res = AuraToolsHelper.testEmailAccount(email, pass, customImap, customSmtp);
                JSObject ret = new JSObject();
                ret.put("ok", true);
                ret.put("message", res.optString("message"));
                ret.put("unreadCount", res.optInt("unreadCount", 0));
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("邮箱连接失败：" + e.getMessage() + "（若使用 Gmail，请确认已开启两步验证并填入 16 位应用专用密码，且当前网络可连接 imap.gmail.com）");
            }
        });
    }

    @PluginMethod
    public void toolFetchEmails(PluginCall call) {
        final String query = call.getString("query", "");
        final boolean unreadOnly = Boolean.TRUE.equals(call.getBoolean("unreadOnly", false));
        final int limit = call.getInt("limit", 5);
        executor.execute(() -> {
            try {
                JSONObject meta = new JSONObject(db.getKv("email_account_meta").isEmpty() ? "{}" : db.getKv("email_account_meta"));
                String email = meta.optString("email", "");
                String pass = keyVault.getKey("connector_email_pwd");
                if (email.isEmpty() || pass.isEmpty()) {
                    call.reject("尚未在「技能与连接」中绑定邮箱账号与应用专用密码");
                    return;
                }
                JSONArray list = AuraToolsHelper.fetchEmails(
                        email, pass, meta.optString("customImap"), meta.optString("customSmtp"),
                        query, unreadOnly, limit
                );
                JSObject ret = new JSObject();
                ret.put("emailsJson", list.toString());
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("读取邮件失败: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void confirmSendEmail(PluginCall call) {
        final String to = call.getString("to", "").trim();
        final String subject = call.getString("subject", "").trim();
        final String body = call.getString("body", "");
        executor.execute(() -> {
            try {
                JSONObject meta = new JSONObject(db.getKv("email_account_meta").isEmpty() ? "{}" : db.getKv("email_account_meta"));
                String email = meta.optString("email", "");
                String pass = keyVault.getKey("connector_email_pwd");
                if (email.isEmpty() || pass.isEmpty()) {
                    call.reject("尚未配置发件邮箱账号");
                    return;
                }
                AuraToolsHelper.sendEmailConfirmed(
                        email, pass, meta.optString("customImap"), meta.optString("customSmtp"),
                        to, subject, body
                );
                JSObject ret = new JSObject();
                ret.put("ok", true);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("发送邮件失败: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void toolWebSearch(PluginCall call) {
        final String query = call.getString("query", "").trim();
        final String mode = call.getString("mode", "web");
        if (query.isEmpty() || query.length() > 300) {
            call.reject("请提供搜索内容");
            return;
        }
        executor.execute(() -> {
            try {
                JSONArray arr = "today".equals(mode) || "news".equals(mode)
                        ? AuraNewsSearch.search(query, "today".equals(mode)) : AuraToolsHelper.webSearch(query);
                JSObject ret = new JSObject();
                ret.put("resultsJson", arr.toString());
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("联网搜索失败: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void toolFetchWebPage(PluginCall call) {
        final String url = call.getString("url", "");
        executor.execute(() -> {
            try {
                JSONObject page = AuraToolsHelper.fetchWebPageReadable(url);
                JSObject ret = new JSObject();
                ret.put("pageJson", page.toString());
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("网页读取失败: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void checkCalendarAccess(PluginCall call) {
        call.resolve(new JSObject().put("granted", getPermissionState("calendarRead") == PermissionState.GRANTED));
    }

    private boolean canWriteCalendar() {
        return getPermissionState("calendarRead") == PermissionState.GRANTED
                && getPermissionState("calendarWrite") == PermissionState.GRANTED;
    }

    private String permissionLabel(String alias) {
        PermissionState state = getPermissionState(alias);
        if (state == PermissionState.GRANTED) return "granted";
        return state == PermissionState.DENIED ? "settings" : "prompt";
    }

    private String calendarPermissionLabel() {
        if (canWriteCalendar()) return "granted";
        return "settings".equals(permissionLabel("calendarRead")) || "settings".equals(permissionLabel("calendarWrite"))
                ? "settings" : "prompt";
    }

    private String clockPackage() {
        ResolveInfo clock = getContext().getPackageManager().resolveActivity(
                new Intent(AlarmClock.ACTION_SET_ALARM), PackageManager.MATCH_DEFAULT_ONLY);
        return clock == null || clock.activityInfo == null ? null : clock.activityInfo.packageName;
    }

    @PluginMethod
    public void systemPermissions(PluginCall call) {
        boolean notificationsEnabled = getContext().getSystemService(NotificationManager.class).areNotificationsEnabled();
        String notificationState = notificationsEnabled ? "granted"
                : Build.VERSION.SDK_INT < 33 || getPermissionState("notifications") == PermissionState.GRANTED
                        ? "settings" : permissionLabel("notifications");
        call.resolve(new JSObject().put("microphone", permissionLabel("microphone")).put("calendar", calendarPermissionLabel())
                .put("notifications", notificationState).put("clock", clockPackage() == null ? "unavailable" : "managed"));
    }

    @PluginMethod
    public void requestSystemAccess(PluginCall call) {
        switch (call.getString("permission", "")) {
            case "microphone":
                if ("settings".equals(permissionLabel("microphone"))) openAppPermissionSettings(call, null);
                else if (getPermissionState("microphone") == PermissionState.GRANTED) systemPermissions(call);
                else requestPermissionForAlias("microphone", call, "onSystemPermission");
                break;
            case "calendar":
                if (canWriteCalendar()) systemPermissions(call);
                else if ("settings".equals(calendarPermissionLabel())) openAppPermissionSettings(call, null);
                else requestPermissionForAliases(new String[]{ "calendarRead", "calendarWrite" }, call, "onSystemPermission");
                break;
            case "notifications":
                if (Build.VERSION.SDK_INT >= 33 && "prompt".equals(permissionLabel("notifications"))) {
                    requestPermissionForAlias("notifications", call, "onSystemPermission");
                } else {
                    openAppPermissionSettings(call, new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                            .putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName()));
                }
                break;
            case "clock":
                String clock = clockPackage();
                if (clock == null) call.reject("手机未提供系统时钟入口");
                else openAppPermissionSettings(call, new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.parse("package:" + clock)));
                break;
            default:
                call.reject("此权限不可用");
        }
    }

    private void openAppPermissionSettings(PluginCall call, Intent target) {
        Intent intent = target == null ? new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:" + getContext().getPackageName())) : target;
        getActivity().runOnUiThread(() -> {
            try {
                getActivity().startActivity(intent);
                systemPermissions(call);
            } catch (RuntimeException e) {
                call.reject("无法打开系统设置");
            }
        });
    }

    @PermissionCallback
    private void onSystemPermission(PluginCall call) {
        systemPermissions(call);
    }

    @PluginMethod
    public void listCalendar(PluginCall call) {
        if (getPermissionState("calendarRead") != PermissionState.GRANTED) {
            call.reject("请在设置的「日程与闹钟」中允许读取日历");
            return;
        }
        final long start = call.getLong("startMs", 0L);
        final long end = call.getLong("endMs", 0L);
        executor.execute(() -> {
            try {
                JSONArray events = AuraToolsHelper.listCalendarEvents(getContext(), start, end);
                call.resolve(new JSObject().put("eventsJson", events.toString()));
            } catch (Exception e) {
                call.reject("暂时无法查看日程");
            }
        });
    }

    @PluginMethod
    public void setAlarm(PluginCall call) {
        int hour = call.getInt("hour", -1);
        int minute = call.getInt("minute", -1);
        boolean showUi = Boolean.TRUE.equals(call.getBoolean("showUi", false));
        if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
            call.reject("闹钟时间无效");
            return;
        }
        getActivity().runOnUiThread(() -> {
            Intent launch = new Intent(AlarmClock.ACTION_SET_ALARM)
                    .putExtra(AlarmClock.EXTRA_HOUR, hour)
                    .putExtra(AlarmClock.EXTRA_MINUTES, minute)
                    .putExtra(AlarmClock.EXTRA_MESSAGE, call.getString("title", "提醒"))
                    .putExtra(AlarmClock.EXTRA_SKIP_UI, !showUi);
            try {
                AlarmManager alarms = getContext().getSystemService(AlarmManager.class);
                AlarmManager.AlarmClockInfo prior = alarms.getNextAlarmClock();
                String clock = clockPackage();
                getActivity().startActivity(launch);
                if (showUi) {
                    call.resolve(new JSObject().put("state", "opened"));
                } else {
                    new Handler(Looper.getMainLooper()).postDelayed(() -> {
                        AlarmManager.AlarmClockInfo next = alarms.getNextAlarmClock();
                        boolean changed = next != null && (prior == null ||
                                next.getTriggerTime() != prior.getTriggerTime() ||
                                !Objects.equals(next.getShowIntent(), prior.getShowIntent()));
                        boolean confirmed = changed && matchesClockTime(next, clock, hour, minute);
                        call.resolve(new JSObject().put("state", confirmed ? "confirmed" : "requested"));
                    }, 750);
                }
            } catch (RuntimeException silentFailure) {
                if (!showUi) {
                    try {
                        getActivity().startActivity(launch.putExtra(AlarmClock.EXTRA_SKIP_UI, false));
                        call.resolve(new JSObject().put("state", "opened"));
                        return;
                    } catch (RuntimeException ignored) {
                        // Some devices do not expose the alarm intent.
                    }
                }
                call.reject("系统时钟暂时无法接收闹钟请求");
            }
        });
    }

    private static boolean matchesClockTime(AlarmManager.AlarmClockInfo alarm, String clock, int hour, int minute) {
        if (clock == null || alarm.getShowIntent() == null ||
                !clock.equals(alarm.getShowIntent().getCreatorPackage())) return false;
        ZonedDateTime trigger = Instant.ofEpochMilli(alarm.getTriggerTime()).atZone(ZoneId.systemDefault());
        return trigger.getHour() == hour && trigger.getMinute() == minute;
    }

    @PluginMethod
    public void createCalendarEvent(PluginCall call) {
        if (canWriteCalendar()) writeCalendarEvent(call);
        else if ("settings".equals(calendarPermissionLabel())) {
            call.reject("请在「设置 → 日程与闹钟」中允许日历读写");
        } else {
            requestPermissionForAliases(new String[]{ "calendarRead", "calendarWrite" }, call, "onCalendarWritePermission");
        }
    }

    @PermissionCallback
    private void onCalendarWritePermission(PluginCall call) {
        if (canWriteCalendar()) writeCalendarEvent(call);
        else call.reject("日历权限未开启，日程尚未写入");
    }

    private void writeCalendarEvent(PluginCall call) {
        final String title = call.getString("title", "日程提醒");
        final String description = call.getString("description", "");
        final String location = call.getString("location", "");
        final long startMs = call.getLong("startMs", 0L);
        final long endMs = call.getLong("endMs", 0L);
        executor.execute(() -> {
            try {
                Uri event = AuraToolsHelper.insertCalendarEvent(getContext(), title, description, location, startMs, endMs);
                call.resolve(new JSObject().put("eventUri", event.toString()));
            } catch (IllegalArgumentException | IllegalStateException e) {
                call.reject(e.getMessage());
            } catch (SecurityException e) {
                call.reject("请允许 Aura 读写系统日历");
            } catch (Exception e) {
                call.reject("系统日历暂时无法保存日程");
            }
        });
    }

    @PluginMethod
    public void callMcpServer(PluginCall call) {
        final String serverId = call.getString("serverId", "");
        final String serverUrl = call.getString("serverUrl", "");
        final String tempToken = call.getString("tempToken", "");
        final String rpcBodyJson = call.getString("rpcBodyJson", "{}");
        executor.execute(() -> {
            try {
                String tok = (tempToken != null && !tempToken.trim().isEmpty())
                        ? tempToken.trim()
                        : keyVault.getKey("mcp_" + serverId);
                JSONObject res = AuraToolsHelper.callMcpJsonRpc(serverUrl, tok, rpcBodyJson);
                JSObject ret = new JSObject();
                ret.put("ok", res.getBoolean("ok"));
                ret.put("statusCode", res.getInt("statusCode"));
                ret.put("body", res.getString("body"));
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("MCP 服务调用失败: " + e.getMessage());
            }
        });
    }

    // ==================== 中文语音听写与朗读 ====================

    @PluginMethod
    public void checkVoiceCapabilities(PluginCall call) {
        executor.execute(() -> {
            try {
                JSONObject cap = voiceHelper.checkCapabilities();
                JSObject ret = new JSObject();
                ret.put("systemTtsReady", cap.getBoolean("systemTtsReady"));
                ret.put("chineseTtsSupported", cap.getBoolean("chineseTtsSupported"));
                ret.put("systemSttAvailable", cap.getBoolean("systemSttAvailable"));
                ret.put("micGranted", getPermissionState("microphone") == PermissionState.GRANTED);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject(e.getMessage());
            }
        });
    }

    @PluginMethod
    public void startVoiceRecording(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "onMicPermissionResult");
            return;
        }
        doStartRecording(call);
    }

    @PermissionCallback
    private void onMicPermissionResult(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            doStartRecording(call);
        } else {
            call.reject("未授予麦克风权限，无法进行语音听写。请在系统设置中允许录音权限。");
        }
    }

    private void doStartRecording(PluginCall call) {
        executor.execute(() -> {
            try {
                synchronized (speechLock) { stopPlaybackLocked(); }
                offlineVoice.startRecording();
                call.resolve(new JSObject().put("started", true));
            } catch (Exception e) {
                call.reject("启动麦克风失败: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void pollRecordingLevel(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("level", offlineVoice.recordingLevel());
        ret.put("partial", offlineVoice.partialText());
        ret.put("endpoint", offlineVoice.atEndpoint());
        call.resolve(ret);
    }

    @PluginMethod
    public void cancelVoiceRecording(PluginCall call) {
        executor.execute(() -> {
            offlineVoice.cancelRecording();
            call.resolve();
        });
    }

    @PluginMethod
    public void finishAndTranscribeRecording(PluginCall call) {
        executor.execute(() -> {
            try {
                call.resolve(new JSObject().put("text", offlineVoice.finishRecording()));
            } catch (Exception e) {
                call.reject("本机听写暂时不可用，请重试");
            }
        });
    }

    @PluginMethod
    public void speakText(PluginCall call) {
        final String requestId = call.getString("requestId", "");
        final String text = call.getString("text", "");
        final String mode = call.getString("mode", "offline");
        final long ticket;
        synchronized (speechLock) {
            stopPlaybackLocked();
            speechOwner = requestId;
            ticket = speechVersion;
        }
        executor.execute(() -> {
            try {
                if ("cloud".equals(mode)) {
                    String key = keyVault.getKey(call.getString("providerId", ""));
                    String url = call.getString("baseUrl", "");
                    if (key.isEmpty() || url.isEmpty()) throw new IllegalStateException("尚未配置云端朗读");
                    voiceHelper.speakCloudTts(requestId, url, key, call.getString("model", "FunAudioLLM/CosyVoice2-0.5B"),
                            call.getString("voice", "FunAudioLLM/CosyVoice2-0.5B:anna"), text, () -> ticket == speechVersion);
                } else {
                    synchronized (speechLock) {
                        if (ticket != speechVersion) { call.resolve(new JSObject().put("ok", false)); return; }
                        if ("offline".equals(mode) && voicePack.isReady()) {
                            offlineVoice.speak(requestId, text);
                        } else if (!voiceHelper.speakSystemChinese(requestId, text)) {
                            call.reject("请下载中文语音包后朗读", "VOICE_PACK_REQUIRED");
                            return;
                        }
                    }
                }
                call.resolve(new JSObject().put("ok", ticket == speechVersion));
            } catch (Exception e) {
                if (ticket == speechVersion) call.reject("暂时无法朗读");
                else call.resolve(new JSObject().put("ok", false));
            }
        });
    }

    @PluginMethod
    public void voicePackStatus(PluginCall call) {
        try {
            JSONObject info = voicePack.info();
            call.resolve(new JSObject().put("status", info.getString("status"))
                    .put("progress", info.getDouble("progress")).put("sizeBytes", info.getLong("sizeBytes")));
        } catch (Exception e) {
            call.reject("语音包暂不可用");
        }
    }

    @PluginMethod
    public void downloadVoicePack(PluginCall call) {
        executor.execute(() -> {
            try {
                voicePack.download();
                call.resolve();
            } catch (Exception e) {
                call.reject(e instanceof IllegalStateException ? e.getMessage() : "语音包下载中断，可以重试");
            }
        });
    }

    @PluginMethod
    public void removeVoicePack(PluginCall call) {
        executor.execute(() -> {
            try {
                offlineVoice.removeVoicePack();
                call.resolve();
            } catch (Exception e) {
                call.reject("无法移除语音包");
            }
        });
    }

    @PluginMethod
    public void stopSpeaking(PluginCall call) {
        String owner = call.getString("requestId", "");
        synchronized (speechLock) {
            if (owner.isEmpty() || owner.equals(speechOwner)) stopPlaybackLocked();
        }
        call.resolve();
    }

    // ==================== 模型探测与多模态/工具流式聊天引擎 ====================

    @PluginMethod
    public void fetchModels(PluginCall call) {
        final String providerId = call.getString("providerId", "default-provider");
        final String protocol = call.getString("protocol", "openai_compat");
        final String baseUrl = call.getString("baseUrl", "");
        final String tempKey = call.getString("tempApiKey", "");

        executor.execute(() -> {
            String key = (tempKey != null && !tempKey.trim().isEmpty())
                    ? tempKey.trim()
                    : keyVault.getKey(providerId);
            JSObject ret = new JSObject();
            if (baseUrl == null || baseUrl.isEmpty() || key.isEmpty()) {
                ret.put("ok", false);
                ret.put("statusCode", 0);
                ret.put("models", new JSArray());
                ret.put("errorMessage", "请先填写服务地址与 API Key");
                call.resolve(ret);
                return;
            }

            HttpURLConnection conn = null;
            try {
                URL url = new URL(baseUrl + "/models");
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("GET");
                conn.setConnectTimeout(12000);
                conn.setReadTimeout(15000);
                if ("anthropic".equals(protocol)) {
                    conn.setRequestProperty("x-api-key", key);
                    conn.setRequestProperty("anthropic-version", "2023-06-01");
                } else {
                    conn.setRequestProperty("Authorization", "Bearer " + key);
                }

                int code = conn.getResponseCode();
                String body = readAllStream(code >= 400 ? conn.getErrorStream() : conn.getInputStream());
                if (code < 200 || code >= 300) {
                    ret.put("ok", false);
                    ret.put("statusCode", code);
                    ret.put("models", new JSArray());
                    ret.put("errorMessage", "该渠道模型列表接口返回 " + code + "，请直接手动输入模型 ID");
                    call.resolve(ret);
                    return;
                }

                JSONObject json = new JSONObject(body);
                JSONArray dataArr = json.optJSONArray("data");
                JSArray models = new JSArray();
                if (dataArr != null) {
                    for (int i = 0; i < dataArr.length(); i++) {
                        JSONObject item = dataArr.optJSONObject(i);
                        if (item != null && item.has("id")) {
                            models.put(item.getString("id"));
                        }
                    }
                }
                ret.put("ok", true);
                ret.put("statusCode", code);
                ret.put("models", models);
                call.resolve(ret);
            } catch (Exception e) {
                ret.put("ok", false);
                ret.put("statusCode", 0);
                ret.put("models", new JSArray());
                ret.put("errorMessage", "拉取模型列表失败，请直接手动输入模型 ID");
                call.resolve(ret);
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    @PluginMethod
    public void testConnection(PluginCall call) {
        final String providerId = call.getString("providerId", "default-provider");
        final String protocol = call.getString("protocol", "openai_compat");
        final String baseUrl = call.getString("baseUrl", "");
        final String modelId = call.getString("modelId", "");
        final String tempKey = call.getString("tempApiKey", "");

        executor.execute(() -> {
            String key = (tempKey != null && !tempKey.trim().isEmpty())
                    ? tempKey.trim()
                    : keyVault.getKey(providerId);
            String endpoint = "anthropic".equals(protocol)
                    ? baseUrl + "/messages"
                    : baseUrl + "/chat/completions";

            long start = System.currentTimeMillis();
            HttpURLConnection conn = null;
            JSObject ret = new JSObject();
            try {
                URL url = new URL(endpoint);
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(25000);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");

                JSONObject payload = new JSONObject();
                payload.put("model", modelId.trim());
                payload.put("max_tokens", 12);
                JSONArray msgs = new JSONArray();
                payload.put("messages", msgs.put(new JSONObject().put("role", "user").put("content", "Reply OK")));

                if ("anthropic".equals(protocol)) {
                    conn.setRequestProperty("x-api-key", key);
                    conn.setRequestProperty("anthropic-version", "2023-06-01");
                } else {
                    conn.setRequestProperty("Authorization", "Bearer " + key);
                }

                byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bytes);
                }

                int code = conn.getResponseCode();
                long latency = System.currentTimeMillis() - start;
                String raw = readAllStream(code >= 400 ? conn.getErrorStream() : conn.getInputStream());

                if (code >= 200 && code < 300) {
                    ret.put("reachable", true);
                    ret.put("textTestOk", true);
                    ret.put("latencyMs", latency);
                    ret.put("statusCode", code);
                    ret.put("humanMessage", "服务连通且文字对话测试通过 (" + latency + " ms)");
                    ret.put("nextStepHint", "配置已验证可用，直接点击下方保存即可使用。");
                    ret.put("diagnosticText", "protocol=" + protocol + " | endpoint=" + endpoint + " | status=" + code + " | latency=" + latency + "ms | result=OK");
                } else {
                    String[] advice = translateHttpError(code, raw);
                    String safeBody = redactKey(raw, key);
                    if (safeBody.length() > 180) safeBody = safeBody.substring(0, 180);
                    ret.put("reachable", true);
                    ret.put("textTestOk", false);
                    ret.put("latencyMs", latency);
                    ret.put("statusCode", code);
                    ret.put("humanMessage", advice[0]);
                    ret.put("nextStepHint", advice[1]);
                    ret.put("diagnosticText", "protocol=" + protocol + " | endpoint=" + endpoint + " | status=" + code + " | latency=" + latency + "ms | detail=" + safeBody);
                }
                call.resolve(ret);
            } catch (Exception e) {
                long latency = System.currentTimeMillis() - start;
                String msg = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
                String[] advice = translateHttpError(0, msg);
                ret.put("reachable", false);
                ret.put("textTestOk", false);
                ret.put("latencyMs", latency);
                ret.put("statusCode", 0);
                ret.put("humanMessage", advice[0]);
                ret.put("nextStepHint", advice[1]);
                ret.put("diagnosticText", "protocol=" + protocol + " | endpoint=" + endpoint + " | status=0 | latency=" + latency + "ms | error=" + redactKey(msg, key));
                call.resolve(ret);
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    /**
     * 支持多模态图片读取 + 原生 Function Calling / Tool Use 解析的可取消流式请求
     */
    @PluginMethod
    public void startChatStream(PluginCall call) {
        final String requestId = call.getString("requestId", "");
        final String sessionId = call.getString("sessionId", "");
        final String assistantMsgJson = call.getString("assistantMsgJson", "");
        final String userMsgJson = call.getString("userMsgJson", null);
        final String providerId = call.getString("providerId", "default-provider");
        final String protocol = call.getString("protocol", "openai_compat");
        final String baseUrl = call.getString("baseUrl", "");
        final String modelId = call.getString("modelId", "");
        final String apiMessagesJson = call.getString("apiMessagesJson", "[]");
        final String toolsJson = call.getString("toolsJson", "[]");
        final String systemPrompt = call.getString("systemPrompt", "");
        final Double temperature = call.getDouble("temperature", null);
        final boolean skipInitialDbInsert = Boolean.TRUE.equals(call.getBoolean("skipInitialDbInsert", false));

        final StreamTaskHandle handle = new StreamTaskHandle();
        activeStreams.put(requestId, handle);

        executor.execute(() -> {
            JSONObject assistantObj;
            String assistantMsgId = "";
            try {
                assistantObj = new JSONObject(assistantMsgJson);
                assistantMsgId = assistantObj.getString("id");
                if (!skipInitialDbInsert) {
                    db.beginStreamTransaction(userMsgJson, assistantObj);
                }
            } catch (Exception e) {
                activeStreams.remove(requestId, handle);
                call.reject("初始化对话存储失败: " + e.getMessage());
                return;
            }

            call.resolve(new JSObject().put("started", true));

            String key = keyVault.getKey(providerId);
            String endpoint = "anthropic".equals(protocol)
                    ? baseUrl + "/messages"
                    : baseUrl + "/chat/completions";

            String initialPrefixContent = assistantObj.optString("content", "");
            String initialPrefixReasoning = assistantObj.optString("reasoning", "");

            StringBuilder accRawContent = new StringBuilder(initialPrefixContent);
            StringBuilder accRawReasoning = new StringBuilder(initialPrefixReasoning);
            Map<Integer, ToolCallAcc> toolAccMap = new HashMap<>();
            int claudeCurrentBlockIdx = -1;

            long lastEmitAt = 0L;
            long lastDbFlushAt = System.currentTimeMillis();

            long startedAt = android.os.SystemClock.elapsedRealtime();
            ScheduledFuture<?> deadline = streamWatchdog.scheduleAtFixedRate(() -> {
                long now = android.os.SystemClock.elapsedRealtime();
                if (!handle.timedOut && !handle.cancelled &&
                        (now - handle.progressAt >= 25_000 || now - startedAt >= 180_000)) {
                    handle.timedOut = true;
                    HttpURLConnection active = handle.connection;
                    if (active != null) executor.execute(active::disconnect);
                }
            }, 1, 1, TimeUnit.SECONDS);
            HttpURLConnection conn = null;
            try {
                URL url = new URL(endpoint);
                conn = (HttpURLConnection) url.openConnection();
                handle.connection = conn;

                if (handle.cancelled) throw new IllegalStateException("已停止");

                conn.setRequestMethod("POST");
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(25000);
                conn.setDoOutput(true);
                conn.setUseCaches(false);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                conn.setRequestProperty("Accept", "text/event-stream");
                conn.setRequestProperty("Cache-Control", "no-cache");

                JSONArray rawApiMsgs = new JSONArray(apiMessagesJson);
                JSONArray toolsArr = new JSONArray(toolsJson);
                JSONObject payload = buildProtocolPayload(protocol, modelId, systemPrompt, rawApiMsgs, toolsArr, temperature);
                handle.sentTools = payload.has("tools");

                if ("anthropic".equals(protocol)) {
                    conn.setRequestProperty("x-api-key", key);
                    conn.setRequestProperty("anthropic-version", "2023-06-01");
                } else {
                    conn.setRequestProperty("Authorization", "Bearer " + key);
                }

                byte[] bodyBytes = payload.toString().getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(bodyBytes);
                    os.flush();
                }

                int statusCode = conn.getResponseCode();
                if (statusCode < 200 || statusCode >= 300) {
                    String errBody = readAllStream(conn.getErrorStream());
                    String[] advice = translateHttpError(statusCode, errBody);
                    String fullErr = advice[0];
                    boolean rejectedTools = handle.sentTools && indicatesUnsupportedTools(errBody);
                    db.flushStreamProgress(assistantObj, requestId, accRawContent.toString(), accRawReasoning.toString(), "error", fullErr);
                    emitChunk(requestId, sessionId, assistantMsgId, accRawContent.toString(), accRawReasoning.toString(), true, "error", fullErr, null, rejectedTools);
                    return;
                }

                try (BufferedReader reader = new BufferedReader(
                        new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8), 1024)) {
                    String line;
                    if (String.valueOf(conn.getContentType()).contains("application/json")) {
                        String response = readJsonResponse(reader);
                        JSONObject obj = new JSONObject(response);
                        if (!obj.isNull("error")) throw new IllegalStateException("模型返回错误");
                        if ("anthropic".equals(protocol)) {
                            JSONArray blocks = obj.optJSONArray("content");
                            if (blocks != null) for (int i = 0; i < blocks.length(); i++) {
                                JSONObject block = blocks.getJSONObject(i);
                                switch (block.optString("type")) {
                                    case "text": accRawContent.append(block.optString("text", "")); break;
                                    case "thinking": accRawReasoning.append(block.optString("thinking", "")); break;
                                    case "tool_use":
                                        ToolCallAcc tool = new ToolCallAcc();
                                        tool.id = block.optString("id");
                                        tool.name = block.optString("name");
                                        tool.args.append(block.optString("input", "{}"));
                                        toolAccMap.put(i, tool);
                                        break;
                                }
                            }
                        } else {
                            JSONArray choices = obj.optJSONArray("choices");
                            JSONObject first = choices == null ? null : choices.optJSONObject(0);
                            JSONObject message = first == null ? null : first.optJSONObject("message");
                            if (message != null) {
                                if (!message.isNull("content")) accRawContent.append(message.optString("content", ""));
                                JSONArray calls = message.optJSONArray("tool_calls");
                                if (calls != null) for (int i = 0; i < calls.length(); i++) {
                                    JSONObject item = calls.getJSONObject(i);
                                    JSONObject function = item.getJSONObject("function");
                                    ToolCallAcc tool = new ToolCallAcc();
                                    tool.id = item.optString("id");
                                    tool.name = function.optString("name");
                                    tool.args.append(function.optString("arguments", "{}"));
                                    toolAccMap.put(i, tool);
                                }
                            }
                        }
                    }
                    while (!handle.cancelled && !handle.timedOut && (line = reader.readLine()) != null) {
                        String trimmed = line.trim();
                        if (!trimmed.startsWith("data:")) continue;
                        String data = trimmed.substring(5).trim();
                        if ("[DONE]".equals(data)) break;
                        if (data.isEmpty()) continue;
                        int previousSize = accRawContent.length() + accRawReasoning.length();
                        int previousTools = toolAccMap.size();
                        boolean toolProgress = false;

                        JSONObject chunkJson = new JSONObject(data);
                        if (chunkJson.has("error") && !chunkJson.isNull("error")) {
                            Object errNode = chunkJson.get("error");
                            String errMsg = (errNode instanceof JSONObject)
                                    ? ((JSONObject) errNode).optString("message", errNode.toString())
                                    : String.valueOf(errNode);
                            throw new RuntimeException(errMsg);
                        }

                        if ("anthropic".equals(protocol)) {
                            String evType = chunkJson.optString("type", "");
                            if ("message_stop".equals(evType)) break;
                            if ("content_block_start".equals(evType)) {
                                claudeCurrentBlockIdx = chunkJson.optInt("index", claudeCurrentBlockIdx + 1);
                                JSONObject cb = chunkJson.optJSONObject("content_block");
                                if (cb != null && "tool_use".equals(cb.optString("type"))) {
                                    ToolCallAcc tc = new ToolCallAcc();
                                    tc.id = cb.optString("id", "call_" + claudeCurrentBlockIdx);
                                    tc.name = cb.optString("name", "");
                                    toolAccMap.put(claudeCurrentBlockIdx, tc);
                                }
                            } else if ("content_block_delta".equals(evType)) {
                                int bIdx = chunkJson.optInt("index", claudeCurrentBlockIdx);
                                JSONObject delta = chunkJson.optJSONObject("delta");
                                if (delta != null) {
                                    String dType = delta.optString("type", "");
                                    if ("thinking_delta".equals(dType)) {
                                        accRawReasoning.append(delta.optString("thinking", ""));
                                    } else if ("text_delta".equals(dType)) {
                                        accRawContent.append(delta.optString("text", ""));
                                    } else if ("input_json_delta".equals(dType)) {
                                        ToolCallAcc tc = toolAccMap.get(bIdx);
                                        if (tc != null) {
                                            String argsPart = delta.optString("partial_json", "");
                                            tc.args.append(argsPart);
                                            toolProgress = !argsPart.isEmpty();
                                        }
                                    }
                                }
                            }
                        } else {
                            JSONArray choices = chunkJson.optJSONArray("choices");
                            if (choices != null && choices.length() > 0) {
                                JSONObject c0 = choices.optJSONObject(0);
                                JSONObject delta = c0 == null ? null : c0.optJSONObject("delta");
                                if (delta != null) {
                                    if (delta.has("reasoning_content") && !delta.isNull("reasoning_content")) {
                                        accRawReasoning.append(delta.optString("reasoning_content", ""));
                                    } else if (delta.has("reasoning") && !delta.isNull("reasoning")) {
                                        accRawReasoning.append(delta.optString("reasoning", ""));
                                    }
                                    if (delta.has("content") && !delta.isNull("content")) {
                                        accRawContent.append(delta.optString("content", ""));
                                    }
                                    JSONArray tcs = delta.optJSONArray("tool_calls");
                                    if (tcs != null) {
                                        toolProgress = tcs.length() > 0;
                                        for (int i = 0; i < tcs.length(); i++) {
                                            JSONObject t = tcs.optJSONObject(i);
                                            if (t == null) continue;
                                            int idx = t.optInt("index", i);
                                            ToolCallAcc acc = toolAccMap.get(idx);
                                            if (acc == null) {
                                                acc = new ToolCallAcc();
                                                toolAccMap.put(idx, acc);
                                            }
                                            if (!t.optString("id", "").isEmpty()) {
                                                acc.id = t.optString("id");
                                            }
                                            JSONObject fn = t.optJSONObject("function");
                                            if (fn != null) {
                                                if (!fn.optString("name", "").isEmpty()) {
                                                    acc.name += fn.optString("name");
                                                }
                                                if (fn.has("arguments") && !fn.isNull("arguments")) {
                                                    acc.args.append(fn.optString("arguments", ""));
                                                }
                                            }
                                        }
                                    }
                                }
                                String finishReason = c0 == null || c0.isNull("finish_reason")
                                        ? "" : c0.optString("finish_reason").trim();
                                if (("stop".equals(finishReason) || "length".equals(finishReason) ||
                                        "tool_calls".equals(finishReason) || "content_filter".equals(finishReason) ||
                                        "function_call".equals(finishReason)) &&
                                        (accRawContent.length() > 0 || !toolAccMap.isEmpty())) break;
                            }
                        }

                        if (accRawContent.length() + accRawReasoning.length() > previousSize ||
                                toolAccMap.size() > previousTools || toolProgress) {
                            handle.progressAt = android.os.SystemClock.elapsedRealtime();
                        }
                        long now = System.currentTimeMillis();
                        if (now - lastEmitAt >= 40L) {
                            lastEmitAt = now;
                            String[] split = splitInlineThink(accRawContent.toString(), accRawReasoning.toString());
                            emitChunk(requestId, sessionId, assistantMsgId, split[0], split[1], false, "streaming", null, null);
                        }
                        if (now - lastDbFlushAt >= 600L) {
                            lastDbFlushAt = now;
                            String[] split = splitInlineThink(accRawContent.toString(), accRawReasoning.toString());
                            db.flushStreamProgress(assistantObj, requestId, split[0], split[1], "streaming", null);
                        }
                    }
                }

                if (handle.timedOut) throw new SocketTimeoutException();
                String[] finalSplit = splitInlineThink(accRawContent.toString(), accRawReasoning.toString());
                if (!handle.cancelled && finalSplit[0].trim().isEmpty() && toolAccMap.isEmpty()) {
                    throw new IllegalStateException("模型没有返回回复");
                }
                if (handle.cancelled) {
                    db.flushStreamProgress(assistantObj, requestId, finalSplit[0], finalSplit[1], "interrupted", "已手动停止");
                    emitChunk(requestId, sessionId, assistantMsgId, finalSplit[0], finalSplit[1], true, "interrupted", "已手动停止", null);
                } else if (!toolAccMap.isEmpty()) {
                    JSONArray toolCallsOut = new JSONArray();
                    for (ToolCallAcc tc : toolAccMap.values()) {
                        if (tc.name.isEmpty()) continue;
                        JSONObject item = new JSONObject();
                        item.put("id", tc.id.isEmpty() ? "call_" + System.currentTimeMillis() : tc.id);
                        item.put("name", tc.name);
                        item.put("arguments", tc.args.length() == 0 ? "{}" : tc.args.toString());
                        toolCallsOut.put(item);
                    }
                    // 有待执行工具时保持 streaming 或待续写状态交给前端 Agent 循环
                    db.flushStreamProgress(assistantObj, requestId, finalSplit[0], finalSplit[1], "streaming", null);
                    emitChunk(requestId, sessionId, assistantMsgId, finalSplit[0], finalSplit[1], true, "streaming", null, toolCallsOut.toString());
                } else {
                    db.flushStreamProgress(assistantObj, requestId, finalSplit[0], finalSplit[1], "done", null);
                    emitChunk(requestId, sessionId, assistantMsgId, finalSplit[0], finalSplit[1], true, "done", null, null);
                }
            } catch (Exception e) {
                String[] split = splitInlineThink(accRawContent.toString(), accRawReasoning.toString());
                if (handle.cancelled) {
                    db.flushStreamProgress(assistantObj, requestId, split[0], split[1], "interrupted", "已手动停止");
                    emitChunk(requestId, sessionId, assistantMsgId, split[0], split[1], true, "interrupted", "已手动停止", null);
                } else {
                    boolean hasPartial = !split[0].isEmpty() || !split[1].isEmpty();
                    String nextStatus = hasPartial ? "interrupted" : "error";
                    String rawMsg = e.getMessage() == null ? "网络连接中断" : redactKey(e.getMessage(), key);
                    String friendly = handle.timedOut || e instanceof SocketTimeoutException
                            ? "等待回复超时，请重试"
                            : hasPartial ? "回复中断，请重试" : rawMsg;
                    db.flushStreamProgress(assistantObj, requestId, split[0], split[1], nextStatus, friendly);
                    emitChunk(requestId, sessionId, assistantMsgId, split[0], split[1], true, nextStatus, friendly, null,
                            handle.sentTools && !hasPartial && indicatesUnsupportedTools(rawMsg));
                }
            } finally {
                deadline.cancel(false);
                activeStreams.remove(requestId, handle);
                if (conn != null) {
                    try { conn.disconnect(); } catch (Exception ignored) {}
                }
            }
        });
    }

    /**
     * 按 OpenAI 兼容或 Anthropic Claude 协议组装多模态（含私有目录图片转 Base64）与工具调用请求体
     */
    private JSONObject buildProtocolPayload(
            String protocol,
            String modelId,
            String systemPrompt,
            JSONArray rawApiMsgs,
            JSONArray toolsArr,
            Double temperature
    ) throws Exception {
        JSONObject payload = new JSONObject();
        for (int i = 0; i < rawApiMsgs.length(); i++) {
            JSONArray images = rawApiMsgs.getJSONObject(i).optJSONArray("imageRelPaths");
            if (images != null && images.length() > 0) {
                toolsArr = new JSONArray();
                break;
            }
        }
        payload.put("model", modelId.trim());
        payload.put("stream", true);
        if (temperature != null) {
            payload.put("temperature", temperature);
        }

        if ("anthropic".equals(protocol)) {
            payload.put("max_tokens", 4096);
            if (systemPrompt != null && !systemPrompt.trim().isEmpty()) {
                payload.put("system", systemPrompt.trim());
            }
            if (toolsArr != null && toolsArr.length() > 0) {
                JSONArray claudeTools = new JSONArray();
                for (int i = 0; i < toolsArr.length(); i++) {
                    JSONObject t = toolsArr.getJSONObject(i);
                    JSONObject fn = t.optJSONObject("function");
                    if (fn != null) {
                        JSONObject ct = new JSONObject();
                        ct.put("name", fn.getString("name"));
                        ct.put("description", fn.optString("description", ""));
                        ct.put("input_schema", fn.optJSONObject("parameters") != null ? fn.optJSONObject("parameters") : new JSONObject().put("type", "object"));
                        claudeTools.put(ct);
                    }
                }
                if (claudeTools.length() > 0) payload.put("tools", claudeTools);
            }

            JSONArray outMsgs = new JSONArray();
            for (int i = 0; i < rawApiMsgs.length(); i++) {
                JSONObject m = rawApiMsgs.getJSONObject(i);
                String role = m.getString("role");
                if ("tool".equals(role)) {
                    JSONArray blocks = new JSONArray();
                    while (true) {
                        blocks.put(new JSONObject()
                                .put("type", "tool_result")
                                .put("tool_use_id", m.optString("tool_call_id", ""))
                                .put("content", m.optString("content", "")));
                        if (i + 1 >= rawApiMsgs.length() || !"tool".equals(rawApiMsgs.getJSONObject(i + 1).optString("role"))) break;
                        m = rawApiMsgs.getJSONObject(++i);
                    }
                    outMsgs.put(new JSONObject().put("role", "user").put("content", blocks));
                    continue;
                }
                if ("assistant".equals(role) && m.optJSONArray("tool_calls") != null) {
                    JSONArray blocks = new JSONArray();
                    if (!m.optString("content", "").isEmpty()) {
                        blocks.put(new JSONObject().put("type", "text").put("text", m.optString("content")));
                    }
                    JSONArray tcs = m.getJSONArray("tool_calls");
                    for (int k = 0; k < tcs.length(); k++) {
                        JSONObject tc = tcs.getJSONObject(k);
                        JSONObject fn = tc.getJSONObject("function");
                        JSONObject inputObj;
                        try {
                            inputObj = new JSONObject(fn.optString("arguments", "{}"));
                        } catch (Exception ex) {
                            inputObj = new JSONObject();
                        }
                        blocks.put(new JSONObject()
                                .put("type", "tool_use")
                                .put("id", tc.getString("id"))
                                .put("name", fn.getString("name"))
                                .put("input", inputObj));
                    }
                    outMsgs.put(new JSONObject().put("role", "assistant").put("content", blocks));
                    continue;
                }

                JSONArray imgPaths = m.optJSONArray("imageRelPaths");
                if (imgPaths != null && imgPaths.length() > 0) {
                    JSONArray blocks = new JSONArray();
                    for (int k = 0; k < imgPaths.length(); k++) {
                        String dataUrl = resolveImageDataUrl(imgPaths.getString(k));
                        if (dataUrl.contains(";base64,")) {
                            String[] parts = dataUrl.split(";base64,", 2);
                            String mediaType = parts[0].replace("data:", "");
                            blocks.put(new JSONObject()
                                    .put("type", "image")
                                    .put("source", new JSONObject()
                                            .put("type", "base64")
                                            .put("media_type", mediaType)
                                            .put("data", parts[1])));
                        }
                    }
                    blocks.put(new JSONObject().put("type", "text").put("text", m.optString("content", "请查看图片")));
                    outMsgs.put(new JSONObject().put("role", role).put("content", blocks));
                } else {
                    outMsgs.put(new JSONObject().put("role", role).put("content", m.optString("content", "")));
                }
            }
            payload.put("messages", outMsgs);
        } else {
            if (toolsArr != null && toolsArr.length() > 0) {
                payload.put("tools", toolsArr);
            }
            JSONArray outMsgs = new JSONArray();
            if (systemPrompt != null && !systemPrompt.trim().isEmpty()) {
                outMsgs.put(new JSONObject().put("role", "system").put("content", systemPrompt.trim()));
            }
            for (int i = 0; i < rawApiMsgs.length(); i++) {
                JSONObject m = rawApiMsgs.getJSONObject(i);
                String role = m.getString("role");
                if ("tool".equals(role)) {
                    outMsgs.put(new JSONObject()
                            .put("role", "tool")
                            .put("tool_call_id", m.optString("tool_call_id", ""))
                            .put("content", m.optString("content", "")));
                    continue;
                }
                if ("assistant".equals(role) && m.optJSONArray("tool_calls") != null) {
                    JSONObject am = new JSONObject();
                    am.put("role", "assistant");
                    am.put("content", m.optString("content", ""));
                    am.put("tool_calls", m.getJSONArray("tool_calls"));
                    outMsgs.put(am);
                    continue;
                }

                JSONArray imgPaths = m.optJSONArray("imageRelPaths");
                if (imgPaths != null && imgPaths.length() > 0) {
                    JSONArray parts = new JSONArray();
                    parts.put(new JSONObject().put("type", "text").put("text", m.optString("content", "请查看图片")));
                    for (int k = 0; k < imgPaths.length(); k++) {
                        String dataUrl = resolveImageDataUrl(imgPaths.getString(k));
                        if (!dataUrl.isEmpty()) {
                            parts.put(new JSONObject()
                                    .put("type", "image_url")
                                    .put("image_url", new JSONObject().put("url", dataUrl)));
                        }
                    }
                    outMsgs.put(new JSONObject().put("role", role).put("content", parts));
                } else {
                    outMsgs.put(new JSONObject().put("role", role).put("content", m.optString("content", "")));
                }
            }
            payload.put("messages", outMsgs);
        }
        return payload;
    }

    private static String readJsonResponse(BufferedReader reader) throws Exception {
        StringBuilder body = new StringBuilder();
        char[] block = new char[4096];
        int count;
        while ((count = reader.read(block)) != -1) {
            if (body.length() + count > 2_000_000) throw new IllegalStateException("回复内容过大");
            body.append(block, 0, count);
        }
        return body.toString();
    }

    private String resolveImageDataUrl(String pathOrDataUrl) {
        if (pathOrDataUrl == null || pathOrDataUrl.isEmpty()) return "";
        if (pathOrDataUrl.startsWith("data:")) return pathOrDataUrl;
        return mediaAndBackup.readMediaAsDataUrl(pathOrDataUrl, "image/jpeg");
    }

    @PluginMethod
    public void stopChatStream(PluginCall call) {
        final String requestId = call.getString("requestId", "");
        StreamTaskHandle handle = activeStreams.remove(requestId);
        if (handle != null) {
            handle.cancelled = true;
            executor.execute(() -> {
                HttpURLConnection c = handle.connection;
                if (c != null) {
                    try { c.disconnect(); } catch (Exception ignored) {}
                }
            });
        }
        call.resolve();
    }

    public void notifyWindowInsets(int topDp, int bottomDp, int imeDp) {
        JSObject data = new JSObject();
        data.put("top", topDp);
        data.put("bottom", bottomDp);
        data.put("ime", imeDp);
        notifyListeners("windowInsets", data, true);
    }

    private static boolean indicatesUnsupportedTools(String message) {
        String m = message.toLowerCase(Locale.ROOT);
        return (m.contains("tool") || m.contains("function call")) &&
                (m.contains("unsupported") || m.contains("not support") || m.contains("not allowed") || m.contains("不支持"));
    }

    private void emitChunk(String requestId, String sessionId, String assistantMsgId, String content, String reasoning,
                           boolean done, String status, String errorText, String toolCallsJson) {
        emitChunk(requestId, sessionId, assistantMsgId, content, reasoning, done, status, errorText, toolCallsJson, false);
    }

    private void emitChunk(
            String requestId,
            String sessionId,
            String assistantMsgId,
            String content,
            String reasoning,
            boolean done,
            String status,
            String errorText,
            String toolCallsJson,
            boolean rejectedTools
    ) {
        JSObject ev = new JSObject();
        ev.put("requestId", requestId);
        ev.put("sessionId", sessionId);
        ev.put("assistantMsgId", assistantMsgId);
        ev.put("content", content);
        ev.put("reasoning", reasoning);
        ev.put("done", done);
        ev.put("status", status);
        if (errorText != null) ev.put("errorText", errorText);
        if (toolCallsJson != null) ev.put("toolCallsJson", toolCallsJson);
        if (rejectedTools) ev.put("toolProtocolRejected", true);
        notifyListeners("streamChunk", ev);
    }

    private static String readAllStream(InputStream is) {
        if (is == null) return "";
        StringBuilder sb = new StringBuilder();
        try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
            String line;
            while ((line = br.readLine()) != null) sb.append(line).append('\n');
        } catch (Exception ignored) {}
        return sb.toString().trim();
    }

    private static String redactKey(String input, String key) {
        if (input == null) return "";
        if (key == null || key.isEmpty()) return input;
        return input.replace(key, "[REDACTED]");
    }

    private static String[] splitInlineThink(String rawContent, String rawReasoning) {
        if (rawReasoning != null && !rawReasoning.trim().isEmpty()) {
            return new String[]{rawContent, rawReasoning};
        }
        if (rawContent == null || !rawContent.startsWith("<think>")) {
            return new String[]{rawContent == null ? "" : rawContent, ""};
        }
        int closeIdx = rawContent.indexOf("</think>");
        if (closeIdx == -1) {
            return new String[]{"", rawContent.substring(7).replaceFirst("^\\s+", "")};
        }
        String r = rawContent.substring(7, closeIdx).trim();
        String c = rawContent.substring(closeIdx + 8).replaceFirst("^\\s+", "");
        return new String[]{c, r};
    }

    private static String[] translateHttpError(int code, String rawError) {
        String lower = rawError == null ? "" : rawError.toLowerCase(Locale.ROOT);
        if (code == 401 || lower.contains("invalid_api_key") || lower.contains("unauthorized")) {
            return new String[]{"API 密钥失效或填写有误 (401)", "请核对粘贴的 Key 是否完整无空格，或到服务商后台更换新密钥。"};
        }
        if (code == 402 || lower.contains("insufficient") || lower.contains("quota") || lower.contains("balance")) {
            return new String[]{"服务商账户余额或额度不足", "请前往该渠道后台检查剩余额度或充值。"};
        }
        if (code == 403) {
            return new String[]{"服务拒绝访问或地区/权限受限 (403)", "请确认密钥拥有该模型权限，或检查当前网络是否在支持地区。"};
        }
        if (code == 404 || lower.contains("model_not_found") || lower.contains("does not exist")) {
            return new String[]{"服务地址或模型名称不存在 (404)", "请检查服务地址格式及模型 ID 拼写是否正确。"};
        }
        if (code == 429) {
            return new String[]{"请求触发频率限制 (429)", "请稍候十几秒再试，或检查该渠道的速率限制。"};
        }
        if (code >= 500) {
            return new String[]{"上游模型服务端异常 (" + code + ")", "渠道服务器暂时繁忙，请稍后重试。"};
        }
        if (code == 0) {
            return new String[]{"无法连接到服务地址", "请检查设备网络连接、域名拼写，或目标服务是否需要特定网络环境。"};
        }
        return new String[]{"请求未通过 (状态码 " + code + ")", "可复制下方脱敏诊断信息排查，或核对协议类型是否匹配。"};
    }
}
