package app.aura.companion;

import android.content.ContentProviderOperation;
import android.content.ContentProviderResult;
import android.content.ContentResolver;
import android.content.Context;
import android.provider.CalendarContract;
import android.content.ContentUris;
import android.database.Cursor;
import android.net.Uri;
import android.util.Xml;
import org.xmlpull.v1.XmlPullParser;
import java.io.StringReader;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Date;
import java.util.TimeZone;
import java.util.Locale;
import java.util.Properties;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.mail.Address;
import javax.mail.Flags;
import javax.mail.Folder;
import javax.mail.Message;
import javax.mail.Multipart;
import javax.mail.Part;
import javax.mail.PasswordAuthentication;
import javax.mail.Session;
import javax.mail.Store;
import javax.mail.Transport;
import javax.mail.internet.InternetAddress;
import javax.mail.internet.MimeMessage;
import javax.mail.internet.MimeUtility;
import javax.mail.search.FlagTerm;
import javax.mail.search.OrTerm;
import javax.mail.search.SubjectTerm;
import javax.mail.search.FromStringTerm;

/**
 * Aura 原生外部连接与工具引擎：
 * 1. Gmail / QQ / 163 / Outlook 原生 IMAP/SMTP SSL 收发邮件
 * 2. 实时联网搜索与网页正文阅读
 * 3. 安卓系统日历日程创建
 * 4. 通用 MCP (Model Context Protocol) JSON-RPC 2.0 客户端转发
 */
public class AuraToolsHelper {

    public static class MailEndpoints {
        public final String imapHost;
        public final int imapPort;
        public final String smtpHost;
        public final int smtpPort;

        public MailEndpoints(String imapHost, int imapPort, String smtpHost, int smtpPort) {
            this.imapHost = imapHost;
            this.imapPort = imapPort;
            this.smtpHost = smtpHost;
            this.smtpPort = smtpPort;
        }
    }

    public static MailEndpoints resolveMailEndpoints(String email, String customImap, String customSmtp) {
        if (customImap != null && !customImap.trim().isEmpty() && customSmtp != null && !customSmtp.trim().isEmpty()) {
            return new MailEndpoints(customImap.trim(), 993, customSmtp.trim(), 465);
        }
        String lower = email == null ? "" : email.trim().toLowerCase(Locale.ROOT);
        if (lower.endsWith("@qq.com") || lower.endsWith("@foxmail.com")) {
            return new MailEndpoints("imap.qq.com", 993, "smtp.qq.com", 465);
        }
        if (lower.endsWith("@163.com")) {
            return new MailEndpoints("imap.163.com", 993, "smtp.163.com", 465);
        }
        if (lower.endsWith("@126.com")) {
            return new MailEndpoints("imap.126.com", 993, "smtp.126.com", 465);
        }
        if (lower.endsWith("@outlook.com") || lower.endsWith("@hotmail.com") || lower.endsWith("@live.com")) {
            return new MailEndpoints("outlook.office365.com", 993, "smtp.office365.com", 587);
        }
        // 默认 Gmail 官方 SSL 端点
        return new MailEndpoints("imap.gmail.com", 993, "smtp.gmail.com", 465);
    }

    private static Store connectImapStore(String email, String appPassword, MailEndpoints ep) throws Exception {
        Properties props = new Properties();
        props.put("mail.store.protocol", "imaps");
        props.put("mail.imaps.host", ep.imapHost);
        props.put("mail.imaps.port", String.valueOf(ep.imapPort));
        props.put("mail.imaps.ssl.enable", "true");
        props.put("mail.imaps.connectiontimeout", "12000");
        props.put("mail.imaps.timeout", "18000");

        Session session = Session.getInstance(props);
        Store store = session.getStore("imaps");
        String cleanPass = appPassword.replace(" ", "").trim();
        store.connect(ep.imapHost, ep.imapPort, email.trim(), cleanPass);
        return store;
    }

    /**
     * 测试邮箱连接（验证 Gmail 16 位应用专用密码 / 授权码是否有效）
     */
    public static JSONObject testEmailAccount(String email, String appPassword, String customImap, String customSmtp) throws Exception {
        MailEndpoints ep = resolveMailEndpoints(email, customImap, customSmtp);
        Store store = null;
        Folder inbox = null;
        try {
            store = connectImapStore(email, appPassword, ep);
            inbox = store.getFolder("INBOX");
            inbox.open(Folder.READ_ONLY);
            int total = inbox.getMessageCount();
            int unread = inbox.getUnreadMessageCount();

            JSONObject res = new JSONObject();
            res.put("ok", true);
            res.put("imapHost", ep.imapHost);
            res.put("totalCount", total);
            res.put("unreadCount", unread);
            res.put("message", "邮箱连接成功（收件箱共 " + total + " 封，未读 " + unread + " 封）");
            return res;
        } finally {
            if (inbox != null && inbox.isOpen()) try { inbox.close(false); } catch (Exception ignored) {}
            if (store != null) try { store.close(); } catch (Exception ignored) {}
        }
    }

    /**
     * 查询或搜索收件箱邮件列表及正文摘要
     */
    public static JSONArray fetchEmails(
            String email,
            String appPassword,
            String customImap,
            String customSmtp,
            String query,
            boolean unreadOnly,
            int limit
    ) throws Exception {
        MailEndpoints ep = resolveMailEndpoints(email, customImap, customSmtp);
        int safeLimit = Math.max(1, Math.min(limit, 12));
        Store store = null;
        Folder inbox = null;
        try {
            store = connectImapStore(email, appPassword, ep);
            inbox = store.getFolder("INBOX");
            inbox.open(Folder.READ_ONLY);

            Message[] messages;
            if (query != null && !query.trim().isEmpty()) {
                String q = query.trim();
                messages = inbox.search(new OrTerm(new SubjectTerm(q), new FromStringTerm(q)));
            } else if (unreadOnly) {
                messages = inbox.search(new FlagTerm(new Flags(Flags.Flag.SEEN), false));
            } else {
                int total = inbox.getMessageCount();
                if (total == 0) return new JSONArray();
                int start = Math.max(1, total - safeLimit + 1);
                messages = inbox.getMessages(start, total);
            }

            JSONArray arr = new JSONArray();
            int count = 0;
            // 从最新往旧倒序读取
            for (int i = messages.length - 1; i >= 0 && count < safeLimit; i--) {
                Message msg = messages[i];
                JSONObject item = new JSONObject();
                item.put("msgNum", msg.getMessageNumber());
                item.put("subject", decodeHeaderSafe(msg.getSubject()));
                Address[] froms = msg.getFrom();
                item.put("from", froms != null && froms.length > 0 ? decodeHeaderSafe(froms[0].toString()) : "");
                Date sent = msg.getSentDate();
                item.put("date", sent != null ? sent.toString() : "");
                item.put("unread", !msg.isSet(Flags.Flag.SEEN));
                String body = extractPlainTextFromPart(msg);
                if (body.length() > 1600) {
                    body = body.substring(0, 1600) + "…(已截断)";
                }
                item.put("snippet", body);
                arr.put(item);
                count++;
            }
            return arr;
        } finally {
            if (inbox != null && inbox.isOpen()) try { inbox.close(false); } catch (Exception ignored) {}
            if (store != null) try { store.close(); } catch (Exception ignored) {}
        }
    }

    /**
     * 发送邮件（严格仅在用户点击前端「确认发送」按钮后才会触发此原生方法）
     */
    public static void sendEmailConfirmed(
            String fromEmail,
            String appPassword,
            String customImap,
            String customSmtp,
            String toEmail,
            String subject,
            String bodyText
    ) throws Exception {
        MailEndpoints ep = resolveMailEndpoints(fromEmail, customImap, customSmtp);
        final String user = fromEmail.trim();
        final String pass = appPassword.replace(" ", "").trim();

        Properties props = new Properties();
        props.put("mail.smtp.auth", "true");
        props.put("mail.smtp.host", ep.smtpHost);
        props.put("mail.smtp.port", String.valueOf(ep.smtpPort));
        props.put("mail.smtp.connectiontimeout", "12000");
        props.put("mail.smtp.timeout", "18000");
        if (ep.smtpPort == 587) {
            props.put("mail.smtp.starttls.enable", "true");
        } else {
            props.put("mail.smtp.ssl.enable", "true");
        }

        Session session = Session.getInstance(props, new javax.mail.Authenticator() {
            @Override
            protected PasswordAuthentication getPasswordAuthentication() {
                return new PasswordAuthentication(user, pass);
            }
        });

        MimeMessage message = new MimeMessage(session);
        message.setFrom(new InternetAddress(user));
        message.setRecipients(Message.RecipientType.TO, InternetAddress.parse(toEmail.trim()));
        message.setSubject(subject, "UTF-8");
        message.setText(bodyText, "UTF-8");
        message.setSentDate(new Date());

        Transport.send(message);
    }

    private static String decodeHeaderSafe(String raw) {
        if (raw == null) return "";
        try {
            return MimeUtility.decodeText(raw);
        } catch (Exception e) {
            return raw;
        }
    }

    private static String extractPlainTextFromPart(Part part) throws Exception {
        if (part.isMimeType("text/plain")) {
            Object c = part.getContent();
            return c == null ? "" : String.valueOf(c).trim();
        }
        if (part.isMimeType("text/html")) {
            Object c = part.getContent();
            return stripHtmlToReadableText(c == null ? "" : String.valueOf(c));
        }
        if (part.isMimeType("multipart/*")) {
            Multipart mp = (Multipart) part.getContent();
            StringBuilder plain = new StringBuilder();
            String htmlFallback = "";
            for (int i = 0; i < mp.getCount(); i++) {
                Part bp = mp.getBodyPart(i);
                if (Part.ATTACHMENT.equalsIgnoreCase(bp.getDisposition())) continue;
                if (bp.isMimeType("text/plain")) {
                    plain.append(extractPlainTextFromPart(bp)).append("\n");
                } else if (bp.isMimeType("text/html") && htmlFallback.isEmpty()) {
                    htmlFallback = extractPlainTextFromPart(bp);
                } else if (bp.isMimeType("multipart/*")) {
                    plain.append(extractPlainTextFromPart(bp));
                }
            }
            return plain.length() > 0 ? plain.toString().trim() : htmlFallback;
        }
        return "";
    }

    // ==================== 联网搜索与网页正文提取 ====================

    public static JSONArray webSearch(String query) throws Exception {
        String encoded = URLEncoder.encode(query.trim(), "UTF-8");
        try {
            JSONArray feed = parseSearchFeed(httpGetText("https://www.bing.com/search?format=rss&q=" + encoded, 10_000));
            if (feed.length() > 0) return feed;
        } catch (Exception ignored) {
            // The existing HTML endpoint also handles regions without RSS.
        }
        return webSearchHtml(query);
    }

    private static JSONArray parseSearchFeed(String document) throws Exception {
        XmlPullParser parser = Xml.newPullParser();
        if (document.contains("<!DOCTYPE")) throw new IllegalArgumentException("网页搜索未返回订阅内容");
        if (parser.getFeature(XmlPullParser.FEATURE_PROCESS_DOCDECL)) {
            parser.setFeature(XmlPullParser.FEATURE_PROCESS_DOCDECL, false);
        }
        parser.setInput(new StringReader(document));
        JSONArray list = new JSONArray();
        JSONObject item = null;
        for (int event = parser.getEventType(); event != XmlPullParser.END_DOCUMENT && list.length() < 8; event = parser.next()) {
            String tag = parser.getName();
            if (event == XmlPullParser.START_TAG && "item".equals(tag)) item = new JSONObject();
            else if (item != null && event == XmlPullParser.START_TAG) {
                if ("title".equals(tag)) item.put("title", stripHtmlToReadableText(parser.nextText()));
                else if ("link".equals(tag)) item.put("url", parser.nextText().trim());
                else if ("description".equals(tag)) item.put("snippet", stripHtmlToReadableText(parser.nextText()));
                else if (tag != null && tag.endsWith("thumbnail")) {
                    String thumbnail = parser.getAttributeValue(null, "url");
                    if (thumbnail != null && thumbnail.startsWith("https://")) item.put("image", thumbnail);
                }
            } else if (item != null && event == XmlPullParser.END_TAG && "item".equals(tag)) {
                if (item.optString("url").startsWith("https://") || item.optString("url").startsWith("http://")) list.put(item);
                item = null;
            }
        }
        return list;
    }

    private static JSONArray webSearchHtml(String query) throws Exception {
        String encoded = URLEncoder.encode(query.trim(), "UTF-8");
        // 使用免 Key 的 Bing 网页搜索结果提取（国内与海外网络均直接可达）
        String urlStr = "https://cn.bing.com/search?q=" + encoded + "&count=6";
        String html = httpGetText(urlStr, 12000);
        JSONArray results = new JSONArray();

        Pattern blockPattern = Pattern.compile(
                "<li class=\"b_algo\"[^>]*>([\\s\\S]*?)</li>",
                Pattern.CASE_INSENSITIVE
        );
        Pattern linkPattern = Pattern.compile(
                "<h2[^>]*>\\s*<a[^>]+href=\"(https?://[^\"]+)\"[^>]*>([\\s\\S]*?)</a>",
                Pattern.CASE_INSENSITIVE
        );
        Pattern snippetPattern = Pattern.compile(
                "<p[^>]*>([\\s\\S]*?)</p>",
                Pattern.CASE_INSENSITIVE
        );

        Matcher bm = blockPattern.matcher(html);
        while (bm.find() && results.length() < 6) {
            String block = bm.group(1);
            if (block == null) continue;
            Matcher lm = linkPattern.matcher(block);
            if (!lm.find()) continue;
            String link = lm.group(1);
            String title = stripHtmlToReadableText(lm.group(2));
            String snippet = "";
            Matcher sm = snippetPattern.matcher(block);
            if (sm.find()) {
                snippet = stripHtmlToReadableText(sm.group(1));
            }
            JSONObject item = new JSONObject();
            item.put("title", title);
            item.put("url", link);
            item.put("snippet", snippet);
            results.put(item);
        }
        return results;
    }

    public static JSONArray listCalendarEvents(android.content.Context context, long start, long end) throws Exception {
        if (start <= 0 || end <= start || end - start > 32L * 24 * 60 * 60 * 1000) {
            throw new IllegalArgumentException("请选择一个月内的日期范围");
        }
        Uri.Builder uri = CalendarContract.Instances.CONTENT_URI.buildUpon();
        ContentUris.appendId(uri, start);
        ContentUris.appendId(uri, end);
        String[] columns = { "title", "begin", "end", "eventLocation", "allDay" };
        JSONArray results = new JSONArray();
        try (Cursor events = context.getContentResolver().query(uri.build(), columns, "visible=1", null, "begin ASC")) {
            while (events != null && events.moveToNext() && results.length() < 20) {
                results.put(new JSONObject().put("title", events.getString(0))
                        .put("startMs", events.getLong(1)).put("endMs", events.getLong(2))
                        .put("location", events.getString(3)).put("allDay", events.getInt(4) != 0));
            }
        }
        return results;
    }

    public static JSONObject fetchWebPageReadable(String targetUrl) throws Exception {
        String html = httpGetText(targetUrl, 15000);
        String title = "";
        Matcher tm = Pattern.compile("<title[^>]*>([\\s\\S]*?)</title>", Pattern.CASE_INSENSITIVE).matcher(html);
        if (tm.find()) {
            title = stripHtmlToReadableText(tm.group(1));
        }
        String text = stripHtmlToReadableText(html);
        if (text.length() > 9000) {
            text = text.substring(0, 9000) + "\n…(网页正文过长已截断)";
        }
        JSONObject res = new JSONObject();
        res.put("url", targetUrl);
        res.put("title", title);
        res.put("content", text);
        return res;
    }

    static String httpGetText(String urlStr, int timeoutMs) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(true);
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            conn.setRequestProperty(
                    "User-Agent",
                    "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
            );
            conn.setRequestProperty("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8");

            int code = conn.getResponseCode();
            InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            if (is == null) return "";

            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                char[] buf = new char[4096];
                int n;
                while ((n = br.read(buf)) > 0 && sb.length() < 320000) {
                    sb.append(buf, 0, n);
                }
            }
            return sb.toString();
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    public static String stripHtmlToReadableText(String html) {
        if (html == null || html.isEmpty()) return "";
        String s = html
                .replaceAll("(?is)<script[^>]*>.*?</script>", " ")
                .replaceAll("(?is)<style[^>]*>.*?</style>", " ")
                .replaceAll("(?is)<noscript[^>]*>.*?</noscript>", " ")
                .replaceAll("(?i)<br\\s*/?>", "\n")
                .replaceAll("(?i)</(p|div|li|h1|h2|h3|h4|tr)>", "\n")
                .replaceAll("<[^>]+>", " ")
                .replace("&nbsp;", " ")
                .replace("&amp;", "&")
                .replace("&lt;", "<")
                .replace("&gt;", ">")
                .replace("&quot;", "\"")
                .replace("&#39;", "'");
        return s.replaceAll("[ \\t\\x0B\\f\\r]+", " ")
                .replaceAll("\\n\\s*\\n+", "\n\n")
                .trim();
    }

    // ==================== 安卓系统日历日程创建 ====================

    public static Uri insertCalendarEvent(
            Context context, String title, String description, String location, long startMs, long endMs
    ) throws Exception {
        if (startMs <= 0 || endMs <= startMs) throw new IllegalArgumentException("请检查日程的开始和结束时间");
        ContentResolver resolver = context.getContentResolver();
        long calendarId = -1;
        int reminderMethod = CalendarContract.Reminders.METHOD_ALERT;
        String[] columns = { CalendarContract.Calendars._ID, CalendarContract.Calendars.MAX_REMINDERS,
                CalendarContract.Calendars.ALLOWED_REMINDERS };
        String selection = CalendarContract.Calendars.VISIBLE + "=1 AND " +
                CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL + ">=?";
        String order = CalendarContract.Calendars.IS_PRIMARY + " DESC, " +
                CalendarContract.Calendars.CALENDAR_ACCESS_LEVEL + " DESC, " + CalendarContract.Calendars._ID;
        try (Cursor calendars = resolver.query(CalendarContract.Calendars.CONTENT_URI, columns, selection,
                new String[]{ String.valueOf(CalendarContract.Calendars.CAL_ACCESS_CONTRIBUTOR) }, order)) {
            while (calendars != null && calendars.moveToNext()) {
                if (!calendars.isNull(1) && calendars.getInt(1) == 0) continue;
                String methods = calendars.getString(2);
                if (methods != null && !methods.trim().isEmpty()) {
                    String allowed = "," + methods.replace(" ", "") + ",";
                    if (allowed.contains("," + CalendarContract.Reminders.METHOD_ALERT + ",")) {
                        reminderMethod = CalendarContract.Reminders.METHOD_ALERT;
                    } else if (allowed.contains("," + CalendarContract.Reminders.METHOD_DEFAULT + ",")) {
                        reminderMethod = CalendarContract.Reminders.METHOD_DEFAULT;
                    } else {
                        continue;
                    }
                }
                calendarId = calendars.getLong(0);
                break;
            }
        }
        if (calendarId < 0) throw new IllegalStateException("请先在系统日历中启用一个可写且支持提醒的日历");

        // Back-reference the inserted event so the event and reminder are committed together.
        ArrayList<ContentProviderOperation> changes = new ArrayList<>(2);
        changes.add(ContentProviderOperation.newInsert(CalendarContract.Events.CONTENT_URI)
                .withValue(CalendarContract.Events.CALENDAR_ID, calendarId)
                .withValue(CalendarContract.Events.TITLE, title)
                .withValue(CalendarContract.Events.DESCRIPTION, description)
                .withValue(CalendarContract.Events.EVENT_LOCATION, location)
                .withValue(CalendarContract.Events.DTSTART, startMs)
                .withValue(CalendarContract.Events.DTEND, endMs)
                .withValue(CalendarContract.Events.EVENT_TIMEZONE, TimeZone.getDefault().getID())
                .withValue(CalendarContract.Events.HAS_ALARM, 1)
                .build());
        changes.add(ContentProviderOperation.newInsert(CalendarContract.Reminders.CONTENT_URI)
                .withValueBackReference(CalendarContract.Reminders.EVENT_ID, 0)
                .withValue(CalendarContract.Reminders.MINUTES, 10)
                .withValue(CalendarContract.Reminders.METHOD, reminderMethod)
                .build());

        ContentProviderResult[] result = resolver.applyBatch(CalendarContract.AUTHORITY, changes);
        if (result.length != 2 || result[0].uri == null || result[1].uri == null) {
            throw new IllegalStateException("系统日历未确认写入");
        }
        return result[0].uri;
    }

    // ==================== 通用 MCP (Streamable-HTTP JSON-RPC) 转发 ====================

    public static JSONObject callMcpJsonRpc(String serverUrl, String bearerToken, String rpcBodyJson) throws Exception {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(serverUrl.trim());
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(12000);
            conn.setReadTimeout(25000);
            conn.setDoOutput(true);
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            conn.setRequestProperty("Accept", "application/json, text/event-stream");
            if (bearerToken != null && !bearerToken.trim().isEmpty()) {
                String tok = bearerToken.trim();
                conn.setRequestProperty("Authorization", tok.startsWith("Bearer ") ? tok : "Bearer " + tok);
            }

            byte[] bytes = rpcBodyJson.getBytes(StandardCharsets.UTF_8);
            try (OutputStream os = conn.getOutputStream()) {
                os.write(bytes);
            }

            int code = conn.getResponseCode();
            InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            StringBuilder sb = new StringBuilder();
            if (is != null) {
                try (BufferedReader br = new BufferedReader(new InputStreamReader(is, StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = br.readLine()) != null) {
                        // 兼容 Streamable-HTTP 返回 SSE data: {...} 或直接返回 JSON
                        if (line.startsWith("data:")) {
                            String d = line.substring(5).trim();
                            if (!d.isEmpty() && !"[DONE]".equals(d)) {
                                sb.setLength(0);
                                sb.append(d);
                            }
                        } else {
                            sb.append(line).append('\n');
                        }
                    }
                }
            }

            String raw = sb.toString().trim();
            JSONObject res = new JSONObject();
            res.put("statusCode", code);
            res.put("ok", code >= 200 && code < 300);
            res.put("body", raw);
            return res;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }
}
