package app.aura.companion;

import android.util.Xml;

import org.json.JSONArray;
import org.json.JSONObject;
import org.xmlpull.v1.XmlPullParser;

import java.io.StringReader;
import java.net.URLEncoder;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

final class AuraNewsSearch {
    private static final String TECH_FEED = "https://www.ithome.com/rss/";
    private static final String GENERAL_FEED = "https://www.chinanews.com.cn/rss/scroll-news.xml";
    private static final Pattern STATIC_ENTRY = Pattern.compile(
            "万年历|老黄历|黄道吉日|公历农历|日历放假安排|(?:放假|节假日)安排(?:表|查询)|百科词条|百度百科|维基百科|\\bWikipedia\\b",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern FILLER = Pattern.compile(
            "(?:给我|帮我|请)?(?:搜索|搜一下|查一下|查询|看一下|看看)|告诉我|今天|今日|当天|现在|实时|最新|近期|最近|发生了什么|有什么|都有哪几条|有哪些|热搜榜?|热榜|头条|新闻|要闻|资讯|报道|热门|热点|[？?。！!]");
    private static final List<String> TECH = Arrays.asList("科技", "数码", "it", "科技数码", "科学技术");
    private static final List<String> GENERAL = Arrays.asList("", "国内", "中国", "时事", "全国", "社会", "发生了什么", "有啥", "什么事");

    static JSONArray search(String query, boolean today) throws Exception {
        String topic = FILLER.matcher(query).replaceAll(" ").trim().replaceAll("\\s+", " ");
        String key = topic.toLowerCase(Locale.ROOT).replace(" ", "");
        boolean broadTech = TECH.contains(key);
        boolean broadGeneral = GENERAL.contains(key);
        Instant now = Instant.now();
        Instant earliest = today
                ? now.atZone(ZoneId.systemDefault()).toLocalDate().atStartOfDay(ZoneId.systemDefault()).toInstant()
                : now.minusSeconds(3 * 24 * 60 * 60);
        String terms = topic.isEmpty() ? "新闻" : topic;
        String google = "https://news.google.com/rss/search?hl=zh-CN&gl=CN&ceid=CN:zh-Hans&q="
                + URLEncoder.encode(terms + (today ? " when:1d" : " when:3d"), "UTF-8");
        List<JSONObject> entries = new ArrayList<>();
        boolean reachable = false;

        if (broadTech || broadGeneral) {
            reachable = collect(broadTech ? TECH_FEED : GENERAL_FEED, broadTech ? "IT之家" : "中国新闻网",
                    earliest, now, "", entries);
            if (entries.size() < 4) {
                reachable |= collect(google, "", earliest, now, "", entries);
            }
        } else {
            reachable = collect(google, "", earliest, now, "", entries);
            if (entries.size() < 4) {
                reachable |= collect(TECH_FEED, "IT之家", earliest, now, topic, entries);
                reachable |= collect(GENERAL_FEED, "中国新闻网", earliest, now, topic, entries);
            }
        }
        if (!reachable) throw new IllegalStateException("暂时连不上新闻源，可以稍后重试");

        entries.sort(Comparator.comparingLong((JSONObject item) -> item.optLong("publishedAt")).reversed());
        JSONArray result = new JSONArray();
        Set<String> links = new HashSet<>();
        Set<String> titles = new HashSet<>();
        for (JSONObject entry : entries) {
            String title = entry.optString("title").replaceAll("\\s*-\\s*[^-]{1,24}$", "").trim();
            if (!links.add(entry.optString("url")) || !titles.add(title)) continue;
            result.put(entry);
            if (result.length() == 8) break;
        }
        return result;
    }

    private static boolean collect(String url, String publisher, Instant earliest, Instant now, String topic,
            List<JSONObject> results) {
        try {
            results.addAll(parseFeed(AuraToolsHelper.httpGetText(url, 4_000), publisher, earliest, now, topic));
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    static List<JSONObject> parseFeed(String xml, String publisher, Instant earliest, Instant now, String topic) throws Exception {
        XmlPullParser parser = Xml.newPullParser();
        if (xml.contains("<!DOCTYPE")) throw new IllegalArgumentException("新闻订阅包含无关文档声明");
        if (parser.getFeature(XmlPullParser.FEATURE_PROCESS_DOCDECL)) {
            parser.setFeature(XmlPullParser.FEATURE_PROCESS_DOCDECL, false);
        }
        parser.setInput(new StringReader(xml));
        List<JSONObject> results = new ArrayList<>();
        JSONObject item = null;
        boolean rss = false;
        int itemDepth = 0;
        int visited = 0;
        for (int event = parser.getEventType(); event != XmlPullParser.END_DOCUMENT && visited < 110; event = parser.next()) {
            String tag = parser.getName();
            if (event == XmlPullParser.START_TAG && parser.getDepth() == 1) {
                rss = "rss".equals(tag);
            }
            if (!rss) continue;
            if (event == XmlPullParser.START_TAG && "item".equals(tag)) {
                item = new JSONObject().put("publisher", publisher);
                itemDepth = parser.getDepth();
            } else if (item != null && event == XmlPullParser.START_TAG && parser.getDepth() == itemDepth + 1) {
                switch (tag) {
                    case "title": item.put("title", clean(parser.nextText(), 300)); break;
                    case "link": item.put("url", parser.nextText().trim()); break;
                    case "source": item.put("publisher", clean(parser.nextText(), 80)); break;
                    case "description": item.put("snippet", clean(parser.nextText(), 320)); break;
                    case "pubDate":
                        Instant time = parseDate(parser.nextText().trim());
                        if (time != null && !time.isBefore(earliest) && !time.isAfter(now)) {
                            item.put("publishedAt", time.toEpochMilli());
                        }
                        break;
                    default: break;
                }
            } else if (item != null && event == XmlPullParser.END_TAG && parser.getDepth() == itemDepth && "item".equals(tag)) {
                String title = item.optString("title");
                String link = item.optString("url");
                boolean related = topic.isEmpty() || (title + " " + item.optString("snippet")).toLowerCase(Locale.ROOT)
                        .contains(topic.toLowerCase(Locale.ROOT));
                if (item.has("publishedAt") && !title.isEmpty() && link.startsWith("https://") &&
                        !STATIC_ENTRY.matcher(title).find() && related) results.add(item);
                item = null;
                visited++;
            }
        }
        if (!rss) throw new IllegalArgumentException("新闻源没有返回订阅内容");
        return results;
    }

    private static String clean(String value, int limit) {
        String text = AuraToolsHelper.stripHtmlToReadableText(value);
        return text.length() <= limit ? text : text.substring(0, limit);
    }

    private static Instant parseDate(String raw) {
        try {
            return ZonedDateTime.parse(raw, DateTimeFormatter.RFC_1123_DATE_TIME).toInstant();
        } catch (DateTimeParseException e) {
            try {
                return Instant.parse(raw);
            } catch (DateTimeParseException ignored) {
                return null;
            }
        }
    }
}
