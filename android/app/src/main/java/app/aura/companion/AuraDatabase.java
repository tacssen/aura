package app.aura.companion;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * 原生 SQLite 持久化层 (v2)：
 * 1. 无损兼容升级阶段一已有会话、消息与设置
 * 2. 支持多角色完全隔离 (roles)
 * 3. 支持带版本校验、星标/手工防覆盖、时效近况、批次幂等与删源失效的长期记忆 (memories + memory_batches)
 * 4. 支持超长对话分段滑窗增量摘要 (session_summaries)
 * 5. 支持发请求前原子预扣留的每日后台预算账本 (daily_budget_ledger)
 */
public class AuraDatabase extends SQLiteOpenHelper {
    public static final String DB_NAME = "aura_companion.db";
    private static final int DB_VERSION = 2;

    private static AuraDatabase instance;

    public static synchronized AuraDatabase getInstance(Context context) {
        if (instance == null) {
            instance = new AuraDatabase(context.getApplicationContext(), DB_NAME);
        }
        return instance;
    }

    public static synchronized void resetInstanceForRestore(Context context) {
        if (instance != null) {
            try {
                instance.close();
            } catch (Exception ignored) {
            }
            instance = null;
        }
        instance = new AuraDatabase(context.getApplicationContext(), DB_NAME);
    }

    /**
     * 可传入自定义路径（用于备份恢复时在 staging 目录独立构建校验新数据库）
     */
    public AuraDatabase(Context context, String databaseNameOrPath) {
        super(context, databaseNameOrPath, null, DB_VERSION);
    }

    @Override
    public void onConfigure(SQLiteDatabase db) {
        super.onConfigure(db);
        if (!db.isReadOnly()) {
            db.enableWriteAheadLogging();
        }
    }

    @Override
    public void onCreate(SQLiteDatabase db) {
        createCoreV1Tables(db);
        createPhase2Tables(db);
    }

    @Override
    public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
        if (oldVersion < 2) {
            createPhase2Tables(db);
        }
    }

    private void createCoreV1Tables(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE IF NOT EXISTS kv_store (" +
                "k TEXT PRIMARY KEY, " +
                "v TEXT NOT NULL)");

        db.execSQL("CREATE TABLE IF NOT EXISTS sessions (" +
                "id TEXT PRIMARY KEY, " +
                "role_id TEXT NOT NULL, " +
                "title TEXT NOT NULL, " +
                "pinned INTEGER NOT NULL DEFAULT 0, " +
                "created_at INTEGER NOT NULL, " +
                "updated_at INTEGER NOT NULL, " +
                "raw_json TEXT NOT NULL)");

        db.execSQL("CREATE INDEX IF NOT EXISTS idx_sessions_role_updated " +
                "ON sessions(role_id, pinned DESC, updated_at DESC)");

        db.execSQL("CREATE TABLE IF NOT EXISTS messages (" +
                "id TEXT PRIMARY KEY, " +
                "session_id TEXT NOT NULL, " +
                "role TEXT NOT NULL, " +
                "content TEXT NOT NULL, " +
                "reasoning TEXT NOT NULL, " +
                "status TEXT NOT NULL, " +
                "request_id TEXT, " +
                "created_at INTEGER NOT NULL, " +
                "updated_at INTEGER NOT NULL, " +
                "raw_json TEXT NOT NULL)");

        db.execSQL("CREATE INDEX IF NOT EXISTS idx_messages_session_created " +
                "ON messages(session_id, created_at ASC)");
    }

    private void createPhase2Tables(SQLiteDatabase db) {
        // 1. 多角色表
        db.execSQL("CREATE TABLE IF NOT EXISTS roles (" +
                "id TEXT PRIMARY KEY, " +
                "name TEXT NOT NULL, " +
                "sort_order INTEGER NOT NULL DEFAULT 0, " +
                "created_at INTEGER NOT NULL, " +
                "updated_at INTEGER NOT NULL, " +
                "raw_json TEXT NOT NULL)");

        // 2. 长期记忆表（带乐观锁 version、锁保护 user_locked、时效 expires_at 与来源追踪）
        db.execSQL("CREATE TABLE IF NOT EXISTS memories (" +
                "id TEXT PRIMARY KEY, " +
                "role_id TEXT NOT NULL, " +
                "category TEXT NOT NULL, " +
                "subject_key TEXT NOT NULL, " +
                "content TEXT NOT NULL, " +
                "source_quote TEXT NOT NULL, " +
                "source_session_id TEXT, " +
                "source_msg_id TEXT, " +
                "temporal_type TEXT NOT NULL DEFAULT 'permanent', " +
                "expires_at INTEGER NOT NULL DEFAULT 0, " +
                "starred INTEGER NOT NULL DEFAULT 0, " +
                "user_locked INTEGER NOT NULL DEFAULT 0, " +
                "pending_suggestion TEXT, " +
                "version INTEGER NOT NULL DEFAULT 1, " +
                "status TEXT NOT NULL DEFAULT 'active', " +
                "created_at INTEGER NOT NULL, " +
                "updated_at INTEGER NOT NULL, " +
                "raw_json TEXT NOT NULL)");

        db.execSQL("CREATE INDEX IF NOT EXISTS idx_memories_role_status " +
                "ON memories(role_id, status, starred DESC, updated_at DESC)");

        db.execSQL("CREATE INDEX IF NOT EXISTS idx_memories_source_session " +
                "ON memories(source_session_id)");

        // 3. 记忆提炼批次幂等记录表（防止同一批对话重复提炼）
        db.execSQL("CREATE TABLE IF NOT EXISTS memory_batches (" +
                "batch_key TEXT PRIMARY KEY, " +
                "role_id TEXT NOT NULL, " +
                "session_id TEXT NOT NULL, " +
                "up_to_msg_time INTEGER NOT NULL, " +
                "created_at INTEGER NOT NULL)");

        // 4. 分段滑窗历史摘要表（仅压缩刚滑出窗口的原话段，不二次压缩旧摘要）
        db.execSQL("CREATE TABLE IF NOT EXISTS session_summaries (" +
                "id TEXT PRIMARY KEY, " +
                "session_id TEXT NOT NULL, " +
                "start_msg_time INTEGER NOT NULL, " +
                "end_msg_time INTEGER NOT NULL, " +
                "summary_text TEXT NOT NULL, " +
                "status TEXT NOT NULL DEFAULT 'active', " +
                "created_at INTEGER NOT NULL, " +
                "raw_json TEXT NOT NULL)");

        db.execSQL("CREATE INDEX IF NOT EXISTS idx_summaries_session " +
                "ON session_summaries(session_id, status, end_msg_time ASC)");

        // 5. 每日后台调用与 Token 预扣留预算账本
        db.execSQL("CREATE TABLE IF NOT EXISTS daily_budget_ledger (" +
                "task_id TEXT PRIMARY KEY, " +
                "day_key TEXT NOT NULL, " +
                "task_type TEXT NOT NULL, " +
                "role_id TEXT NOT NULL, " +
                "status TEXT NOT NULL, " +
                "reserved_tokens INTEGER NOT NULL, " +
                "actual_tokens INTEGER, " +
                "is_exact INTEGER NOT NULL DEFAULT 0, " +
                "created_at INTEGER NOT NULL)");

        db.execSQL("CREATE INDEX IF NOT EXISTS idx_budget_day " +
                "ON daily_budget_ledger(day_key, status)");
    }

    /**
     * 冷启动自检：将上次强杀进程残留的 streaming 消息安全恢复为 interrupted，
     * 并将后台未决的 reserved 预算转为 timeout_held（防重启无限重试扣费）
     */
    public synchronized int recoverInterruptedStreams() {
        SQLiteDatabase db = getWritableDatabase();
        int count = 0;
        db.beginTransaction();
        try {
            try (Cursor c = db.rawQuery(
                    "SELECT id, content, reasoning, raw_json FROM messages WHERE status = 'streaming'",
                    null)) {
                long now = System.currentTimeMillis();
                while (c.moveToNext()) {
                    String id = c.getString(0);
                    String content = c.getString(1);
                    String reasoning = c.getString(2);
                    String rawJson = c.getString(3);

                    JSONObject obj = new JSONObject(rawJson);
                    obj.put("status", "interrupted");
                    obj.put("content", content);
                    obj.put("reasoning", reasoning);
                    obj.put("errorText", "应用上次退出，已恢复最后保存片段");
                    obj.put("updatedAt", now);
                    syncActiveVariantInJson(obj, content, reasoning, "interrupted", "应用上次退出，已恢复最后保存片段");

                    ContentValues cv = new ContentValues();
                    cv.put("status", "interrupted");
                    cv.put("updated_at", now);
                    cv.put("raw_json", obj.toString());
                    db.update("messages", cv, "id = ?", new String[]{id});
                    count++;
                }
            }

            // 将上次进程被杀时处于 reserved 的后台预算标记为 timeout_held，保留占用额度不释放
            ContentValues bcv = new ContentValues();
            bcv.put("status", "timeout_held");
            db.update("daily_budget_ledger", bcv, "status = 'reserved'", null);

            db.setTransactionSuccessful();
        } catch (Exception ignored) {
        } finally {
            db.endTransaction();
        }
        return count;
    }

    // ==================== KV 配置 ====================

    public String getKv(String key) {
        SQLiteDatabase db = getReadableDatabase();
        try (Cursor c = db.rawQuery("SELECT v FROM kv_store WHERE k = ?", new String[]{key})) {
            if (c.moveToFirst()) {
                return c.getString(0);
            }
        }
        return "";
    }

    public synchronized void putKv(String key, String value) {
        SQLiteDatabase db = getWritableDatabase();
        ContentValues cv = new ContentValues();
        cv.put("k", key);
        cv.put("v", value == null ? "" : value);
        db.insertWithOnConflict("kv_store", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
    }

    // ==================== 角色管理 (Roles) ====================

    public JSONArray listRoles() {
        SQLiteDatabase db = getReadableDatabase();
        JSONArray arr = new JSONArray();
        try (Cursor c = db.rawQuery("SELECT raw_json FROM roles ORDER BY sort_order ASC, created_at ASC", null)) {
            while (c.moveToNext()) {
                try {
                    arr.put(new JSONObject(c.getString(0)));
                } catch (Exception ignored) {
                }
            }
        }
        return arr;
    }

    public synchronized void upsertRoleFromJson(String roleJson) throws Exception {
        JSONObject r = new JSONObject(roleJson);
        SQLiteDatabase db = getWritableDatabase();
        ContentValues cv = new ContentValues();
        cv.put("id", r.getString("id"));
        cv.put("name", r.optString("name", "Aura"));
        cv.put("sort_order", r.optInt("sortOrder", 0));
        cv.put("created_at", r.optLong("createdAt", System.currentTimeMillis()));
        cv.put("updated_at", r.optLong("updatedAt", System.currentTimeMillis()));
        cv.put("raw_json", r.toString());
        db.insertWithOnConflict("roles", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
    }

    public synchronized void deleteRoleCascade(String roleId) {
        if ("role-aura".equals(roleId)) {
            return; // 保护初始主角色不被误删空
        }
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            // 删除该角色下的会话关联消息与摘要
            db.execSQL("DELETE FROM messages WHERE session_id IN (SELECT id FROM sessions WHERE role_id = ?)",
                    new Object[]{roleId});
            db.execSQL("DELETE FROM session_summaries WHERE session_id IN (SELECT id FROM sessions WHERE role_id = ?)",
                    new Object[]{roleId});
            db.delete("sessions", "role_id = ?", new String[]{roleId});
            db.delete("memories", "role_id = ?", new String[]{roleId});
            db.delete("memory_batches", "role_id = ?", new String[]{roleId});
            db.delete("roles", "id = ?", new String[]{roleId});
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    // ==================== 会话与删源级联失效 ====================

    public synchronized void upsertSessionFromJson(String sessionJson) throws Exception {
        JSONObject s = new JSONObject(sessionJson);
        SQLiteDatabase db = getWritableDatabase();
        ContentValues cv = new ContentValues();
        cv.put("id", s.getString("id"));
        cv.put("role_id", s.optString("roleId", "role-aura"));
        cv.put("title", s.optString("title", "新对话"));
        cv.put("pinned", s.optBoolean("pinned", false) ? 1 : 0);
        cv.put("created_at", s.optLong("createdAt", System.currentTimeMillis()));
        cv.put("updated_at", s.optLong("updatedAt", System.currentTimeMillis()));
        cv.put("raw_json", s.toString());
        db.insertWithOnConflict("sessions", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
    }

    public JSONArray listSessions(String roleId, String search) {
        SQLiteDatabase db = getReadableDatabase();
        JSONArray arr = new JSONArray();
        String q = search == null ? "" : search.trim().toLowerCase(Locale.ROOT);

        String sql;
        String[] args;
        if (q.isEmpty()) {
            sql = "SELECT raw_json FROM sessions WHERE role_id = ? ORDER BY pinned DESC, updated_at DESC";
            args = new String[]{roleId};
        } else {
            String like = "%" + q + "%";
            sql = "SELECT DISTINCT s.raw_json, s.pinned, s.updated_at FROM sessions s " +
                    "LEFT JOIN messages m ON m.session_id = s.id " +
                    "WHERE s.role_id = ? AND (LOWER(s.title) LIKE ? OR LOWER(m.content) LIKE ?) " +
                    "ORDER BY s.pinned DESC, s.updated_at DESC";
            args = new String[]{roleId, like, like};
        }

        try (Cursor c = db.rawQuery(sql, args)) {
            while (c.moveToNext()) {
                try {
                    arr.put(new JSONObject(c.getString(0)));
                } catch (Exception ignored) {
                }
            }
        }
        return arr;
    }

    /**
     * 删除会话前预览：统计由该会话自动提取、将被联动停用的活跃记忆条数
     */
    public int countAutoMemoriesBySession(String sessionId) {
        SQLiteDatabase db = getReadableDatabase();
        try (Cursor c = db.rawQuery(
                "SELECT COUNT(*) FROM memories WHERE source_session_id = ? AND status = 'active' AND user_locked = 0",
                new String[]{sessionId})) {
            if (c.moveToFirst()) {
                return c.getInt(0);
            }
        }
        return 0;
    }

    /**
     * 删除会话并同事务失效其自动提取的关联记忆与分段摘要（手工锁定的记忆保留）
     */
    public synchronized int deleteSessionAndInvalidateDerived(String sessionId) {
        SQLiteDatabase db = getWritableDatabase();
        int invalidatedCount = 0;
        db.beginTransaction();
        try {
            long now = System.currentTimeMillis();
            try (Cursor c = db.rawQuery(
                    "SELECT id, raw_json FROM memories WHERE source_session_id = ? AND status = 'active' AND user_locked = 0",
                    new String[]{sessionId})) {
                while (c.moveToNext()) {
                    String memId = c.getString(0);
                    JSONObject obj = new JSONObject(c.getString(1));
                    obj.put("status", "invalidated");
                    obj.put("updatedAt", now);
                    ContentValues cv = new ContentValues();
                    cv.put("status", "invalidated");
                    cv.put("updated_at", now);
                    cv.put("raw_json", obj.toString());
                    db.update("memories", cv, "id = ?", new String[]{memId});
                    invalidatedCount++;
                }
            }

            db.delete("session_summaries", "session_id = ?", new String[]{sessionId});
            db.delete("memory_batches", "session_id = ?", new String[]{sessionId});
            db.delete("messages", "session_id = ?", new String[]{sessionId});
            db.delete("sessions", "id = ?", new String[]{sessionId});
            db.setTransactionSuccessful();
        } catch (Exception ignored) {
        } finally {
            db.endTransaction();
        }
        return invalidatedCount;
    }

    // ==================== 消息与流式定期落盘 ====================

    public synchronized void upsertMessageFromJson(String messageJson) throws Exception {
        JSONObject m = new JSONObject(messageJson);
        upsertMessageObject(getWritableDatabase(), m);
    }

    private void upsertMessageObject(SQLiteDatabase db, JSONObject m) throws Exception {
        ContentValues cv = new ContentValues();
        cv.put("id", m.getString("id"));
        cv.put("session_id", m.getString("sessionId"));
        cv.put("role", m.getString("role"));
        cv.put("content", m.optString("content", ""));
        cv.put("reasoning", m.optString("reasoning", ""));
        cv.put("status", m.optString("status", "done"));
        cv.put("request_id", m.optString("requestId", null));
        cv.put("created_at", m.optLong("createdAt", System.currentTimeMillis()));
        cv.put("updated_at", m.optLong("updatedAt", System.currentTimeMillis()));
        cv.put("raw_json", m.toString());
        db.insertWithOnConflict("messages", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
    }

    public synchronized void beginStreamTransaction(String userMsgJson, JSONObject assistantObj) throws Exception {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            if (userMsgJson != null && !userMsgJson.isEmpty()) {
                upsertMessageObject(db, new JSONObject(userMsgJson));
            }
            upsertMessageObject(db, assistantObj);
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    public synchronized void flushStreamProgress(
            JSONObject baseAssistantObj,
            String requestId,
            String content,
            String reasoning,
            String status,
            String errorText
    ) {
        try {
            long now = System.currentTimeMillis();
            String msgId = baseAssistantObj.getString("id");
            baseAssistantObj.put("content", content);
            baseAssistantObj.put("reasoning", reasoning);
            baseAssistantObj.put("status", status);
            if (errorText != null && !errorText.isEmpty()) {
                baseAssistantObj.put("errorText", errorText);
            } else {
                baseAssistantObj.remove("errorText");
            }
            baseAssistantObj.put("updatedAt", now);
            syncActiveVariantInJson(baseAssistantObj, content, reasoning, status, errorText);

            ContentValues cv = new ContentValues();
            cv.put("content", content);
            cv.put("reasoning", reasoning);
            cv.put("status", status);
            cv.put("updated_at", now);
            cv.put("raw_json", baseAssistantObj.toString());

            SQLiteDatabase db = getWritableDatabase();
            db.update("messages", cv, "id = ? AND request_id = ? AND status = 'streaming'", new String[]{msgId, requestId});
        } catch (Exception ignored) {
        }
    }

    public JSONArray listMessages(String sessionId) {
        SQLiteDatabase db = getReadableDatabase();
        JSONArray arr = new JSONArray();
        try (Cursor c = db.rawQuery(
                "SELECT raw_json FROM messages WHERE session_id = ? ORDER BY created_at ASC",
                new String[]{sessionId})) {
            while (c.moveToNext()) {
                try {
                    arr.put(new JSONObject(c.getString(0)));
                } catch (Exception ignored) {
                }
            }
        }
        return arr;
    }

    // ==================== 长期记忆：提议核对、同事务去重与防覆盖 ====================

    public JSONArray listMemories(String roleId, boolean includeInactive) {
        SQLiteDatabase db = getReadableDatabase();
        JSONArray arr = new JSONArray();
        String sql = includeInactive
                ? "SELECT raw_json FROM memories WHERE role_id = ? ORDER BY starred DESC, updated_at DESC"
                : "SELECT raw_json FROM memories WHERE role_id = ? AND status = 'active' ORDER BY starred DESC, updated_at DESC";
        try (Cursor c = db.rawQuery(sql, new String[]{roleId})) {
            while (c.moveToNext()) {
                try {
                    arr.put(new JSONObject(c.getString(0)));
                } catch (Exception ignored) {
                }
            }
        }
        return arr;
    }

    /**
     * 用户手动创建、编辑、星标切换、采纳/忽略待确认建议、或撤销/删除记忆（自动递增 version 并设 user_locked）
     */
    public synchronized JSONObject saveUserMemory(String memoryJson) throws Exception {
        JSONObject m = new JSONObject(memoryJson);
        SQLiteDatabase db = getWritableDatabase();
        long now = System.currentTimeMillis();

        db.beginTransaction();
        try {
            String id = m.getString("id");
            int nextVersion = 1;
            try (Cursor c = db.rawQuery("SELECT version FROM memories WHERE id = ?", new String[]{id})) {
                if (c.moveToFirst()) {
                    nextVersion = c.getInt(0) + 1;
                }
            }
            m.put("version", nextVersion);
            m.put("updatedAt", now);

            upsertMemoryRow(db, m);
            db.setTransactionSuccessful();
            return m;
        } finally {
            db.endTransaction();
        }
    }

    /**
     * 应用模型提议批次（核心安全阀）：
     * - 在单个 SQLite 事务内校验 batchKey 幂等（同一批跑两遍只留一条）
     * - 校验来源会话仍然存在（防止删会话期间晚到任务写脏数据）
     * - 对 UPDATE 提议校验目标条目属于同一 roleId、status == 'active'（已撤销/删除的绝不复活）
     * - 若目标条目 starred == 1 或 user_locked == 1，严禁直接覆盖，写入 pendingSuggestion 待确认
     * - 校验 expectedVersion 与当前数据库 version 一致，防止后台慢任务盖掉用户刚做的手工编辑
     * - 对 ADD 提议先按同 roleId + 同 subjectKey 检查是否已有活跃条目，避免重复插入同事实
     */
    public synchronized JSONObject applyMemoryProposalsTransaction(
            String batchKey,
            String roleId,
            String sessionId,
            long upToMsgTime,
            JSONArray proposals
    ) throws Exception {
        SQLiteDatabase db = getWritableDatabase();
        JSONArray appliedItems = new JSONArray();
        JSONArray pendingItems = new JSONArray();

        db.beginTransaction();
        try {
            // 1. 幂等检查：该批次已处理过则直接跳过
            if (batchKey != null && !batchKey.isEmpty()) {
                try (Cursor bc = db.rawQuery(
                        "SELECT batch_key FROM memory_batches WHERE batch_key = ?",
                        new String[]{batchKey})) {
                    if (bc.moveToFirst()) {
                        JSONObject dup = new JSONObject();
                        dup.put("skippedDuplicateBatch", true);
                        dup.put("applied", appliedItems);
                        dup.put("pending", pendingItems);
                        db.setTransactionSuccessful();
                        return dup;
                    }
                }
            }

            // 2. 校验来源会话未被删除
            if (sessionId != null && !sessionId.isEmpty()) {
                try (Cursor sc = db.rawQuery("SELECT id FROM sessions WHERE id = ?", new String[]{sessionId})) {
                    if (!sc.moveToFirst()) {
                        JSONObject gone = new JSONObject();
                        gone.put("skippedDeletedSession", true);
                        gone.put("applied", appliedItems);
                        gone.put("pending", pendingItems);
                        db.setTransactionSuccessful();
                        return gone;
                    }
                }
            }

            long now = System.currentTimeMillis();

            for (int i = 0; i < proposals.length(); i++) {
                JSONObject p = proposals.optJSONObject(i);
                if (p == null) continue;

                String action = p.optString("action", "NONE").toUpperCase(Locale.ROOT);
                String targetId = p.optString("targetId", "").trim();
                String category = p.optString("category", "about_me");
                String subjectKey = p.optString("subjectKey", "").trim();
                String content = p.optString("content", "").trim();
                String sourceQuote = p.optString("sourceQuote", "").trim();
                String sourceMsgId = p.optString("sourceMsgId", "");
                String temporalType = p.optString("temporalType", "permanent");
                long expiresAt = p.optLong("expiresAt", 0L);
                int expectedVersion = p.optInt("expectedVersion", -1);

                if (content.isEmpty() || "NONE".equals(action)) {
                    continue;
                }
                if (subjectKey.isEmpty()) {
                    subjectKey = content.substring(0, Math.min(12, content.length()));
                }

                // 若模型提议 ADD，但本地已有同 roleId + 同 subjectKey 的条目，则自动转为对该条目的条件更新校验
                if ("ADD".equals(action) || targetId.isEmpty()) {
                    try (Cursor dupC = db.rawQuery(
                            "SELECT id, status, version FROM memories WHERE role_id = ? AND LOWER(subject_key) = LOWER(?) LIMIT 1",
                            new String[]{roleId, subjectKey})) {
                        if (dupC.moveToFirst()) {
                            String foundStatus = dupC.getString(1);
                            if (!"active".equals(foundStatus)) {
                                // 已被用户撤销或删除过，防复活跳过
                                continue;
                            }
                            targetId = dupC.getString(0);
                            expectedVersion = dupC.getInt(2);
                            action = "UPDATE";
                        }
                    }
                }

                if ("UPDATE".equals(action) && !targetId.isEmpty()) {
                    try (Cursor tc = db.rawQuery(
                            "SELECT role_id, status, starred, user_locked, version, raw_json FROM memories WHERE id = ?",
                            new String[]{targetId})) {
                        if (!tc.moveToFirst()) continue;
                        String dbRole = tc.getString(0);
                        String dbStatus = tc.getString(1);
                        int starred = tc.getInt(2);
                        int locked = tc.getInt(3);
                        int dbVersion = tc.getInt(4);
                        JSONObject existingObj = new JSONObject(tc.getString(5));

                        // 角色不符或已撤销/失效，严禁写回防复活
                        if (!roleId.equals(dbRole) || !"active".equals(dbStatus)) {
                            continue;
                        }
                        // 版本冲突：说明提炼期间用户刚手动修改过，放弃覆盖或放入待确认
                        if (expectedVersion > 0 && dbVersion != expectedVersion) {
                            continue;
                        }
                        // 内容完全一致无需无意义更新
                        if (content.equals(existingObj.optString("content", "").trim())) {
                            continue;
                        }

                        if (starred == 1 || locked == 1) {
                            // 受保护条目：只写待确认建议，绝不直接覆盖正文
                            JSONObject pendingObj = new JSONObject();
                            pendingObj.put("proposedContent", content);
                            pendingObj.put("sourceQuote", sourceQuote);
                            pendingObj.put("sourceSessionId", sessionId);
                            pendingObj.put("proposedAt", now);

                            existingObj.put("pendingSuggestion", pendingObj);
                            existingObj.put("version", dbVersion + 1);
                            existingObj.put("updatedAt", now);
                            upsertMemoryRow(db, existingObj);
                            pendingItems.put(existingObj);
                        } else {
                            // 普通自动条目：安全更新正文与版本号
                            existingObj.put("content", content);
                            existingObj.put("category", category);
                            existingObj.put("subjectKey", subjectKey);
                            existingObj.put("sourceQuote", sourceQuote);
                            existingObj.put("sourceSessionId", sessionId);
                            existingObj.put("sourceMsgId", sourceMsgId);
                            existingObj.put("temporalType", temporalType);
                            existingObj.put("expiresAt", expiresAt);
                            existingObj.put("version", dbVersion + 1);
                            existingObj.put("updatedAt", now);
                            upsertMemoryRow(db, existingObj);
                            appliedItems.put(existingObj);
                        }
                    }
                } else {
                    // 新增全新记忆
                    String newId = p.optString("id", "mem_" + now + "_" + i);
                    JSONObject newMem = new JSONObject();
                    newMem.put("id", newId);
                    newMem.put("roleId", roleId);
                    newMem.put("category", category);
                    newMem.put("subjectKey", subjectKey);
                    newMem.put("content", content);
                    newMem.put("sourceQuote", sourceQuote);
                    newMem.put("sourceSessionId", sessionId);
                    newMem.put("sourceMsgId", sourceMsgId);
                    newMem.put("temporalType", temporalType);
                    newMem.put("expiresAt", expiresAt);
                    newMem.put("starred", false);
                    newMem.put("userLocked", false);
                    newMem.put("version", 1);
                    newMem.put("status", "active");
                    newMem.put("createdAt", now);
                    newMem.put("updatedAt", now);
                    upsertMemoryRow(db, newMem);
                    appliedItems.put(newMem);
                }
            }

            if (batchKey != null && !batchKey.isEmpty()) {
                ContentValues bcv = new ContentValues();
                bcv.put("batch_key", batchKey);
                bcv.put("role_id", roleId);
                bcv.put("session_id", sessionId == null ? "" : sessionId);
                bcv.put("up_to_msg_time", upToMsgTime);
                bcv.put("created_at", now);
                db.insertWithOnConflict("memory_batches", null, bcv, SQLiteDatabase.CONFLICT_REPLACE);
            }

            db.setTransactionSuccessful();
            JSONObject out = new JSONObject();
            out.put("applied", appliedItems);
            out.put("pending", pendingItems);
            return out;
        } finally {
            db.endTransaction();
        }
    }

    public long getLastProcessedMsgTime(String sessionId) {
        SQLiteDatabase db = getReadableDatabase();
        try (Cursor c = db.rawQuery(
                "SELECT MAX(up_to_msg_time) FROM memory_batches WHERE session_id = ?",
                new String[]{sessionId})) {
            if (c.moveToFirst() && !c.isNull(0)) {
                return c.getLong(0);
            }
        }
        return 0L;
    }

    private void upsertMemoryRow(SQLiteDatabase db, JSONObject m) throws Exception {
        ContentValues cv = new ContentValues();
        cv.put("id", m.getString("id"));
        cv.put("role_id", m.getString("roleId"));
        cv.put("category", m.optString("category", "about_me"));
        cv.put("subject_key", m.optString("subjectKey", ""));
        cv.put("content", m.optString("content", ""));
        cv.put("source_quote", m.optString("sourceQuote", ""));
        cv.put("source_session_id", m.optString("sourceSessionId", ""));
        cv.put("source_msg_id", m.optString("sourceMsgId", ""));
        cv.put("temporal_type", m.optString("temporalType", "permanent"));
        cv.put("expires_at", m.optLong("expiresAt", 0L));
        cv.put("starred", m.optBoolean("starred", false) ? 1 : 0);
        cv.put("user_locked", m.optBoolean("userLocked", false) ? 1 : 0);
        JSONObject pending = m.optJSONObject("pendingSuggestion");
        cv.put("pending_suggestion", pending != null ? pending.toString() : null);
        cv.put("version", m.optInt("version", 1));
        cv.put("status", m.optString("status", "active"));
        cv.put("created_at", m.optLong("createdAt", System.currentTimeMillis()));
        cv.put("updated_at", m.optLong("updatedAt", System.currentTimeMillis()));
        cv.put("raw_json", m.toString());
        db.insertWithOnConflict("memories", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
    }

    // ==================== 分段滑窗历史摘要 (Session Summaries) ====================

    public JSONArray listSessionSummaries(String sessionId) {
        SQLiteDatabase db = getReadableDatabase();
        JSONArray arr = new JSONArray();
        try (Cursor c = db.rawQuery(
                "SELECT raw_json FROM session_summaries WHERE session_id = ? AND status = 'active' ORDER BY end_msg_time ASC",
                new String[]{sessionId})) {
            while (c.moveToNext()) {
                try {
                    arr.put(new JSONObject(c.getString(0)));
                } catch (Exception ignored) {
                }
            }
        }
        return arr;
    }

    public synchronized void saveSessionSummary(String summaryJson) throws Exception {
        JSONObject s = new JSONObject(summaryJson);
        String sessionId = s.getString("sessionId");
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            // 确保会话未被删
            try (Cursor sc = db.rawQuery("SELECT id FROM sessions WHERE id = ?", new String[]{sessionId})) {
                if (!sc.moveToFirst()) {
                    db.setTransactionSuccessful();
                    return;
                }
            }
            ContentValues cv = new ContentValues();
            cv.put("id", s.getString("id"));
            cv.put("session_id", sessionId);
            cv.put("start_msg_time", s.getLong("startMsgTime"));
            cv.put("end_msg_time", s.getLong("endMsgTime"));
            cv.put("summary_text", s.getString("summaryText"));
            cv.put("status", s.optString("status", "active"));
            cv.put("created_at", s.optLong("createdAt", System.currentTimeMillis()));
            cv.put("raw_json", s.toString());
            db.insertWithOnConflict("session_summaries", null, cv, SQLiteDatabase.CONFLICT_REPLACE);
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    // ==================== 每日后台调用与 Token 预算原子预扣留 ====================

    public static String todayKey() {
        return new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
    }

    /**
     * 在真正发起后台提炼或摘要网络请求之前，先在同一 SQLite 事务中原子检查并预扣留额度！
     */
    public synchronized JSONObject reserveDailyBudget(
            String taskId,
            String taskType,
            String roleId,
            int reserveTokens,
            int maxDailyCalls,
            int maxDailyTokens
    ) throws Exception {
        SQLiteDatabase db = getWritableDatabase();
        String day = todayKey();
        db.beginTransaction();
        try {
            int usedCalls = 0;
            int usedTokens = 0;
            try (Cursor c = db.rawQuery(
                    "SELECT COUNT(*), COALESCE(SUM(COALESCE(actual_tokens, reserved_tokens)), 0) " +
                            "FROM daily_budget_ledger WHERE day_key = ? AND status != 'released'",
                    new String[]{day})) {
                if (c.moveToFirst()) {
                    usedCalls = c.getInt(0);
                    usedTokens = c.getInt(1);
                }
            }

            JSONObject res = new JSONObject();
            res.put("dayKey", day);
            res.put("usedCallsBefore", usedCalls);
            res.put("usedTokensBefore", usedTokens);

            if (usedCalls + 1 > maxDailyCalls) {
                res.put("allowed", false);
                res.put("reason", "已达今日后台自动任务次数上限 (" + maxDailyCalls + " 次)，今日已自动暂停后台提炼与摘要，正常聊天不受影响。");
                db.setTransactionSuccessful();
                return res;
            }

            if (usedTokens + reserveTokens > maxDailyTokens) {
                res.put("allowed", false);
                res.put("reason", "预计将超出今日后台 Token 预算上限 (" + maxDailyTokens + ")，已自动暂停后台任务。");
                db.setTransactionSuccessful();
                return res;
            }

            ContentValues cv = new ContentValues();
            cv.put("task_id", taskId);
            cv.put("day_key", day);
            cv.put("task_type", taskType);
            cv.put("role_id", roleId);
            cv.put("status", "reserved");
            cv.put("reserved_tokens", reserveTokens);
            cv.put("is_exact", 0);
            cv.put("created_at", System.currentTimeMillis());
            db.insertWithOnConflict("daily_budget_ledger", null, cv, SQLiteDatabase.CONFLICT_REPLACE);

            res.put("allowed", true);
            res.put("usedCallsAfter", usedCalls + 1);
            res.put("usedTokensAfter", usedTokens + reserveTokens);
            db.setTransactionSuccessful();
            return res;
        } finally {
            db.endTransaction();
        }
    }

    public synchronized void finalizeBudgetTask(
            String taskId,
            String finalStatus, // completed | released | timeout_held
            Integer actualTokens,
            boolean isExact
    ) {
        SQLiteDatabase db = getWritableDatabase();
        ContentValues cv = new ContentValues();
        cv.put("status", finalStatus);
        if (actualTokens != null && actualTokens >= 0) {
            cv.put("actual_tokens", actualTokens);
        }
        cv.put("is_exact", isExact ? 1 : 0);
        db.update("daily_budget_ledger", cv, "task_id = ?", new String[]{taskId});
    }

    public JSONObject getTodayBudgetStats() throws Exception {
        SQLiteDatabase db = getReadableDatabase();
        String day = todayKey();
        int calls = 0;
        int tokens = 0;
        int exactCount = 0;
        try (Cursor c = db.rawQuery(
                "SELECT COUNT(*), COALESCE(SUM(COALESCE(actual_tokens, reserved_tokens)), 0), COALESCE(SUM(is_exact), 0) " +
                        "FROM daily_budget_ledger WHERE day_key = ? AND status != 'released'",
                new String[]{day})) {
            if (c.moveToFirst()) {
                calls = c.getInt(0);
                tokens = c.getInt(1);
                exactCount = c.getInt(2);
            }
        }
        JSONObject out = new JSONObject();
        out.put("dayKey", day);
        out.put("usedCalls", calls);
        out.put("usedTokens", tokens);
        out.put("allExact", calls > 0 && exactCount == calls);
        return out;
    }

    // ==================== 全量结构化快照导出与暂存库导入（供 .aura.zip 使用） ====================

    public synchronized JSONObject exportAllTablesToJson() throws Exception {
        SQLiteDatabase db = getReadableDatabase();
        JSONObject dump = new JSONObject();

        JSONObject kvObj = new JSONObject();
        try (Cursor c = db.rawQuery("SELECT k, v FROM kv_store", null)) {
            while (c.moveToNext()) {
                kvObj.put(c.getString(0), c.getString(1));
            }
        }
        dump.put("kv", kvObj);
        dump.put("roles", readRawJsonTable(db, "SELECT raw_json FROM roles ORDER BY sort_order ASC"));
        dump.put("sessions", readRawJsonTable(db, "SELECT raw_json FROM sessions ORDER BY created_at ASC"));
        dump.put("messages", readRawJsonTable(db, "SELECT raw_json FROM messages ORDER BY created_at ASC"));
        dump.put("memories", readRawJsonTable(db, "SELECT raw_json FROM memories ORDER BY created_at ASC"));
        dump.put("summaries", readRawJsonTable(db, "SELECT raw_json FROM session_summaries ORDER BY created_at ASC"));
        return dump;
    }

    public static void populateStagedDatabase(File stagedDbFile, JSONObject dump) throws Exception {
        if (stagedDbFile.exists()) {
            stagedDbFile.delete();
        }
        SQLiteDatabase db = SQLiteDatabase.openOrCreateDatabase(stagedDbFile, null);
        try {
            // 建立完整的 v2 表结构
            db.execSQL("CREATE TABLE kv_store (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
            db.execSQL("CREATE TABLE roles (id TEXT PRIMARY KEY, name TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, raw_json TEXT NOT NULL)");
            db.execSQL("CREATE TABLE sessions (id TEXT PRIMARY KEY, role_id TEXT NOT NULL, title TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, raw_json TEXT NOT NULL)");
            db.execSQL("CREATE INDEX idx_sessions_role_updated ON sessions(role_id, pinned DESC, updated_at DESC)");
            db.execSQL("CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, reasoning TEXT NOT NULL, status TEXT NOT NULL, request_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, raw_json TEXT NOT NULL)");
            db.execSQL("CREATE INDEX idx_messages_session_created ON messages(session_id, created_at ASC)");
            db.execSQL("CREATE TABLE memories (id TEXT PRIMARY KEY, role_id TEXT NOT NULL, category TEXT NOT NULL, subject_key TEXT NOT NULL, content TEXT NOT NULL, source_quote TEXT NOT NULL, source_session_id TEXT, source_msg_id TEXT, temporal_type TEXT NOT NULL DEFAULT 'permanent', expires_at INTEGER NOT NULL DEFAULT 0, starred INTEGER NOT NULL DEFAULT 0, user_locked INTEGER NOT NULL DEFAULT 0, pending_suggestion TEXT, version INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'active', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, raw_json TEXT NOT NULL)");
            db.execSQL("CREATE INDEX idx_memories_role_status ON memories(role_id, status, starred DESC, updated_at DESC)");
            db.execSQL("CREATE INDEX idx_memories_source_session ON memories(source_session_id)");
            db.execSQL("CREATE TABLE memory_batches (batch_key TEXT PRIMARY KEY, role_id TEXT NOT NULL, session_id TEXT NOT NULL, up_to_msg_time INTEGER NOT NULL, created_at INTEGER NOT NULL)");
            db.execSQL("CREATE TABLE session_summaries (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, start_msg_time INTEGER NOT NULL, end_msg_time INTEGER NOT NULL, summary_text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', created_at INTEGER NOT NULL, raw_json TEXT NOT NULL)");
            db.execSQL("CREATE INDEX idx_summaries_session ON session_summaries(session_id, status, end_msg_time ASC)");
            db.execSQL("CREATE TABLE daily_budget_ledger (task_id TEXT PRIMARY KEY, day_key TEXT NOT NULL, task_type TEXT NOT NULL, role_id TEXT NOT NULL, status TEXT NOT NULL, reserved_tokens INTEGER NOT NULL, actual_tokens INTEGER, is_exact INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)");
            db.execSQL("CREATE INDEX idx_budget_day ON daily_budget_ledger(day_key, status)");

            db.beginTransaction();
            try {
                JSONObject kv = dump.optJSONObject("kv");
                if (kv != null) {
                    java.util.Iterator<String> keys = kv.keys();
                    while (keys.hasNext()) {
                        String k = keys.next();
                        ContentValues cv = new ContentValues();
                        cv.put("k", k);
                        cv.put("v", kv.optString(k, ""));
                        db.insert("kv_store", null, cv);
                    }
                }

                JSONArray roles = dump.optJSONArray("roles");
                if (roles != null) {
                    for (int i = 0; i < roles.length(); i++) {
                        JSONObject r = roles.getJSONObject(i);
                        ContentValues cv = new ContentValues();
                        cv.put("id", r.getString("id"));
                        cv.put("name", r.optString("name", "Aura"));
                        cv.put("sort_order", r.optInt("sortOrder", i));
                        cv.put("created_at", r.optLong("createdAt", 0L));
                        cv.put("updated_at", r.optLong("updatedAt", 0L));
                        cv.put("raw_json", r.toString());
                        db.insert("roles", null, cv);
                    }
                }

                JSONArray sessions = dump.optJSONArray("sessions");
                if (sessions != null) {
                    for (int i = 0; i < sessions.length(); i++) {
                        JSONObject s = sessions.getJSONObject(i);
                        ContentValues cv = new ContentValues();
                        cv.put("id", s.getString("id"));
                        cv.put("role_id", s.optString("roleId", "role-aura"));
                        cv.put("title", s.optString("title", "对话"));
                        cv.put("pinned", s.optBoolean("pinned", false) ? 1 : 0);
                        cv.put("created_at", s.optLong("createdAt", 0L));
                        cv.put("updated_at", s.optLong("updatedAt", 0L));
                        cv.put("raw_json", s.toString());
                        db.insert("sessions", null, cv);
                    }
                }

                JSONArray messages = dump.optJSONArray("messages");
                if (messages != null) {
                    for (int i = 0; i < messages.length(); i++) {
                        JSONObject m = messages.getJSONObject(i);
                        String st = m.optString("status", "done");
                        if ("streaming".equals(st)) {
                            st = "interrupted";
                            m.put("status", "interrupted");
                        }
                        ContentValues cv = new ContentValues();
                        cv.put("id", m.getString("id"));
                        cv.put("session_id", m.getString("sessionId"));
                        cv.put("role", m.getString("role"));
                        cv.put("content", m.optString("content", ""));
                        cv.put("reasoning", m.optString("reasoning", ""));
                        cv.put("status", st);
                        cv.put("request_id", m.optString("requestId", null));
                        cv.put("created_at", m.optLong("createdAt", 0L));
                        cv.put("updated_at", m.optLong("updatedAt", 0L));
                        cv.put("raw_json", m.toString());
                        db.insert("messages", null, cv);
                    }
                }

                JSONArray memories = dump.optJSONArray("memories");
                if (memories != null) {
                    for (int i = 0; i < memories.length(); i++) {
                        JSONObject m = memories.getJSONObject(i);
                        ContentValues cv = new ContentValues();
                        cv.put("id", m.getString("id"));
                        cv.put("role_id", m.getString("roleId"));
                        cv.put("category", m.optString("category", "about_me"));
                        cv.put("subject_key", m.optString("subjectKey", ""));
                        cv.put("content", m.optString("content", ""));
                        cv.put("source_quote", m.optString("sourceQuote", ""));
                        cv.put("source_session_id", m.optString("sourceSessionId", ""));
                        cv.put("source_msg_id", m.optString("sourceMsgId", ""));
                        cv.put("temporal_type", m.optString("temporalType", "permanent"));
                        cv.put("expires_at", m.optLong("expiresAt", 0L));
                        cv.put("starred", m.optBoolean("starred", false) ? 1 : 0);
                        cv.put("user_locked", m.optBoolean("userLocked", false) ? 1 : 0);
                        JSONObject pending = m.optJSONObject("pendingSuggestion");
                        cv.put("pending_suggestion", pending != null ? pending.toString() : null);
                        cv.put("version", m.optInt("version", 1));
                        cv.put("status", m.optString("status", "active"));
                        cv.put("created_at", m.optLong("createdAt", 0L));
                        cv.put("updated_at", m.optLong("updatedAt", 0L));
                        cv.put("raw_json", m.toString());
                        db.insert("memories", null, cv);
                    }
                }

                JSONArray summaries = dump.optJSONArray("summaries");
                if (summaries != null) {
                    for (int i = 0; i < summaries.length(); i++) {
                        JSONObject s = summaries.getJSONObject(i);
                        ContentValues cv = new ContentValues();
                        cv.put("id", s.getString("id"));
                        cv.put("session_id", s.getString("sessionId"));
                        cv.put("start_msg_time", s.getLong("startMsgTime"));
                        cv.put("end_msg_time", s.getLong("endMsgTime"));
                        cv.put("summary_text", s.getString("summaryText"));
                        cv.put("status", s.optString("status", "active"));
                        cv.put("created_at", s.optLong("createdAt", 0L));
                        cv.put("raw_json", s.toString());
                        db.insert("session_summaries", null, cv);
                    }
                }

                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }
            db.setVersion(DB_VERSION);
        } finally {
            db.close();
        }
    }

    private static JSONArray readRawJsonTable(SQLiteDatabase db, String sql) {
        JSONArray arr = new JSONArray();
        try (Cursor c = db.rawQuery(sql, null)) {
            while (c.moveToNext()) {
                try {
                    arr.put(new JSONObject(c.getString(0)));
                } catch (Exception ignored) {
                }
            }
        }
        return arr;
    }

    private static void syncActiveVariantInJson(
            JSONObject msgObj,
            String content,
            String reasoning,
            String status,
            String errorText
    ) {
        try {
            JSONArray variants = msgObj.optJSONArray("variants");
            int idx = msgObj.optInt("activeVariantIndex", 0);
            if (variants != null && idx >= 0 && idx < variants.length()) {
                JSONObject v = variants.getJSONObject(idx);
                v.put("content", content);
                v.put("reasoning", reasoning);
                v.put("status", status);
                if (errorText != null && !errorText.isEmpty()) {
                    v.put("errorText", errorText);
                } else {
                    v.remove("errorText");
                }
            }
        } catch (Exception ignored) {
        }
    }
}
