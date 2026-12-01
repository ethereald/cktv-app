package com.cktv.android;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.net.URLEncoder;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

final class AdultCatalog {
    static final String PREFIX = "adult:";
    private static final Pattern BLOCKED = Pattern.compile(
            "萝莉|蘿莉|幼女|未成年|小学生|小學生|幼幼|正太|幼童|童颜|童顏|loli",
            Pattern.CASE_INSENSITIVE);
    private static final String[][] SOURCES = {
            {"zy91md", "91麻豆", "https://91md.me/api.php/provide/vod"},
            {"lbzy", "乐播", "https://lbapi9.com/api.php/provide/vod"},
            {"zy155", "155资源", "https://155api.com/api.php/provide/vod"},
            {"aosika", "奥斯卡", "https://aosikazy.com/api.php/provide/vod"},
            {"slzy", "森林资源", "https://slapibf.com/api.php/provide/vod"},
            {"souav", "SouAV", "https://api.souavzy.vip/api.php/provide/vod"},
            {"naixx", "奶香香", "https://naixxzy.com/api.php/provide/vod"},
            {"apilj", "辣椒资源", "https://apilj.com/api.php/provide/vod"},
            {"jkun", "JKUN", "https://jkunzyapi.com/api.php/provide/vod"},
            {"fhapi9", "番号资源", "https://fhapi9.com/api.php/provide/vod"},
            {"danaizi", "大奶子", "https://apidanaizi.com/api.php/provide/vod"},
            {"thzy", "桃花资源", "https://thzy1.me/api.php/provide/vod"},
            {"ckzy", "CK伦理", "https://ckzy.me/api.php/provide/vod"},
            {"shayu", "鲨鱼资源", "https://shayuapi.com/api.php/provide/vod"},
            {"heitao", "黑桃短剧", "https://zy.heitaodj.com/api.php/provide/vod"},
            {"yutu", "玉兔资源", "https://apiyutu.com/api.php/provide/vod"}
    };

    private AdultCatalog() {}

    private static String[] source(String key) throws IOException {
        for (String[] value : SOURCES) if (value[0].equals(key)) return value;
        throw new IOException("Unknown adult catalog source");
    }

    private static String encode(String value) throws Exception {
        return URLEncoder.encode(value == null ? "" : value, "UTF-8");
    }

    private static JSONObject fetch(String[] source, String params) throws Exception {
        JSONObject data = ApiClient.adultProviderJson(source[2] + "?" + params);
        if (data.optJSONArray("list") == null) throw new IOException("Adult provider returned an invalid response");
        return data;
    }

    static JSONObject list(String key, String type, int page, String query) throws Exception {
        String[] source = source(key);
        int current = Math.max(1, page);
        JSONObject data = fetch(source, "ac=videolist&pg=" + current
                + (type == null || type.isEmpty() ? "" : "&t=" + encode(type))
                + (query == null || query.isEmpty() ? "" : "&wd=" + encode(query)));
        JSONArray categories = categories(source);
        Set<String> allowed = categoryIds(categories);
        if (type != null && !type.isEmpty() && !allowed.contains(type)) {
            throw new IOException("Adult catalog category is unavailable");
        }
        JSONArray list = new JSONArray();
        JSONArray values = data.getJSONArray("list");
        for (int i = 0; i < values.length(); i++) {
            JSONObject raw = values.optJSONObject(i);
            if (raw == null || !allowed.contains(raw.optString("type_id"))) continue;
            JSONObject item = item(raw, source);
            if (item != null) list.put(item);
        }
        JSONArray sources = new JSONArray();
        for (String[] entry : SOURCES) {
            sources.put(new JSONObject().put("key", entry[0]).put("name", entry[1]));
        }
        return new JSONObject().put("list", list).put("sources", sources)
                .put("categories", categories).put("page", data.optInt("page", current))
                .put("pagecount", Math.max(1, data.optInt("pagecount", 1)));
    }

    private static JSONArray categories(String[] source) throws Exception {
        JSONArray rawCategories = fetch(source, "ac=list").optJSONArray("class");
        if (rawCategories == null || rawCategories.length() == 0) {
            throw new IOException("Adult provider returned no categories");
        }
        Set<String> excluded = new HashSet<>();
        for (int i = 0; i < rawCategories.length(); i++) {
            JSONObject category = rawCategories.optJSONObject(i);
            if (category == null || !category.has("type_id") || category.optString("type_name").isEmpty()) {
                throw new IOException("Adult provider returned invalid categories");
            }
            if (blocked(category.optString("type_name"))) excluded.add(category.optString("type_id"));
        }
        int size;
        do {
            size = excluded.size();
            for (int i = 0; i < rawCategories.length(); i++) {
                JSONObject category = rawCategories.getJSONObject(i);
                if (excluded.contains(category.optString("type_pid"))) excluded.add(category.optString("type_id"));
            }
        } while (size != excluded.size());
        JSONArray categories = new JSONArray();
        for (int i = 0; i < rawCategories.length(); i++) {
            JSONObject category = rawCategories.getJSONObject(i);
            if (!excluded.contains(category.optString("type_id"))) categories.put(category);
        }
        return categories;
    }

    private static Set<String> categoryIds(JSONArray categories) throws Exception {
        Set<String> ids = new HashSet<>();
        for (int i = 0; i < categories.length(); i++) ids.add(categories.getJSONObject(i).optString("type_id"));
        return ids;
    }

    static JSONObject detail(String key, String id) throws Exception {
        if (id == null || id.isEmpty()) throw new IOException("Missing adult catalog item ID");
        String[] source = source(key.substring(PREFIX.length()));
        JSONArray list = fetch(source, "ac=videolist&ids=" + encode(id)).getJSONArray("list");
        JSONObject raw = list.optJSONObject(0);
        if (raw == null || !categoryIds(categories(source)).contains(raw.optString("type_id"))) {
            throw new IOException("Adult catalog item is unavailable");
        }
        JSONObject result = item(raw, source);
        if (result == null) throw new IOException("Adult catalog item is unavailable");
        return result;
    }

    private static boolean blocked(String value) {
        return BLOCKED.matcher(value).find();
    }

    private static JSONObject item(JSONObject raw, String[] source) throws Exception {
        if (raw == null || blocked(raw.optString("vod_name") + " "
                + raw.optString("type_name") + " " + raw.optString("vod_class"))) return null;
        String poster = raw.optString("vod_pic").split("#", 2)[0].trim();
        if (poster.startsWith("//")) poster = "https:" + poster;
        return new JSONObject().put("id", raw.optString("vod_id"))
                .put("title", raw.optString("vod_name")).put("poster", poster)
                .put("source", PREFIX + source[0]).put("source_name", source[1])
                .put("year", raw.optString("vod_year")).put("remarks", raw.optString("vod_remarks"))
                .put("desc", raw.optString("vod_content").replaceAll("<[^>]*>", ""))
                .put("episodes", episodes(raw.optString("vod_play_url")));
    }

    private static JSONArray episodes(String raw) {
        List<String> best = new ArrayList<>();
        int bestHls = -1;
        for (String group : raw.split("\\$\\$\\$")) {
            List<String> hls = new ArrayList<>();
            List<String> other = new ArrayList<>();
            for (String episode : group.split("#")) {
                String url = episode.substring(episode.lastIndexOf('$') + 1).trim();
                if (!url.matches("(?i)^https?://.*")) continue;
                if (url.matches("(?i).*\\.m3u8(?:[?#].*)?$")) hls.add(url);
                else other.add(url);
            }
            List<String> chosen = hls.size() > other.size() ? hls : other.isEmpty() ? hls : other;
            int count = chosen == hls ? hls.size() : 0;
            if (count > bestHls || (count == bestHls && chosen.size() > best.size())) {
                best = chosen;
                bestHls = count;
            }
        }
        return new JSONArray(new LinkedHashSet<>(best));
    }
}
