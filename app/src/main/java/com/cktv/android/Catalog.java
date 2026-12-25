package com.cktv.android;

import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

final class Catalog {
    private static final String[][] SOURCES = {
            {"bfzy", "暴风资源", "https://bfzyapi.com/api.php/provide/vod"},
            {"hongniu", "红牛资源", "https://www.hongniuzy2.com/api.php/provide/vod"},
            {"ffzy", "非凡资源", "https://cj.ffzyapi.com/api.php/provide/vod"}
    };
    private static final ExecutorService SEARCH = Executors.newFixedThreadPool(SOURCES.length);

    private Catalog() {}

    static boolean hasSource(String key) {
        return source(key) != null;
    }

    static String liveUrl(String id) {
        if (id == null) return null;
        switch (id) {
            case "cgtn": return "https://english-livebkali.cgtn.com/live/encgtn.m3u8";
            case "cgtn-doc": return "https://english-livebkali.cgtn.com/live/doccgtn.m3u8";
            case "cgtn-ar": return "https://arabic-liveali.cgtn.com/hls/LSveq57bErWLinBnxosqjisZ220802LSTefTAS9zc9mpU08y3np9TH220802cd/playlist.m3u8";
            case "cgtn-fr": return "https://francais-liveali.cgtn.com/hls/LSvev95OuFZtKLc6CeKEFYXj220802LSTeV6PO0Ut9r71Uq3k5goCA220802cd/playlist.m3u8";
            case "cgtn-ru": return "https://russian-liveali.cgtn.com/hls/LSvexABhNipibK5KRuUkvHZ7220802LSTeze9o8tdFXMHsb1VosgoT220802cd/playlist.m3u8";
            case "cgtn-es": return "https://espanol-liveali.cgtn.com/hls/LSveOGBaBw41Ea7ukkVAUdKQ220802LSTexu6xAuFH8VZNBLE1ZNEa220802cd/playlist.m3u8";
            default: return null;
        }
    }

    private static String[] source(String key) {
        for (String[] entry : SOURCES) if (entry[0].equals(key)) return entry;
        return null;
    }

    static JSONArray search(String query) throws Exception {
        if (query == null || query.trim().isEmpty()) throw new IOException("Missing search query");
        List<Future<JSONArray>> jobs = new ArrayList<>();
        for (String[] entry : SOURCES) {
            jobs.add(SEARCH.submit(() -> provider(entry, "ac=videolist&wd=" + ApiClient.encode(query.trim()))));
        }
        JSONArray result = new JSONArray();
        int failures = 0;
        for (int i = 0; i < jobs.size(); i++) {
            try {
                JSONArray list = jobs.get(i).get();
                for (int j = 0; j < list.length(); j++) result.put(list.getJSONObject(j));
            } catch (ExecutionException error) {
                failures++;
                Log.w("CKTV", "Search provider failed: " + SOURCES[i][0], error.getCause());
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                throw new IOException("Search interrupted", error);
            }
        }
        if (failures == SOURCES.length) throw new IOException("All search providers are unavailable");
        return result;
    }

    static JSONObject detail(String key, String id) throws Exception {
        String[] entry = source(key);
        if (entry == null || id == null || id.isEmpty()) throw new IOException("Unknown source or missing video ID");
        JSONArray values = provider(entry, "ac=videolist&ids=" + ApiClient.encode(id));
        for (int i = 0; i < values.length(); i++) {
            JSONObject item = values.getJSONObject(i);
            if (id.equals(item.optString("id"))) return item;
        }
        throw new IOException("Video not found at provider");
    }

    private static JSONArray provider(String[] source, String params) throws Exception {
        JSONObject data = ApiClient.directJson(source[2] + "?" + params, "", null);
        JSONArray list = data.optJSONArray("list");
        if (data.optInt("code") != 1 || list == null) throw new IOException("Provider returned an invalid response");
        JSONArray result = new JSONArray();
        for (int i = 0; i < list.length(); i++) {
            JSONObject raw = list.optJSONObject(i);
            if (raw == null || raw.optString("vod_id").isEmpty() || raw.optString("vod_name").isEmpty()) continue;
            String poster = raw.optString("vod_pic").split("#", 2)[0].trim();
            if (poster.startsWith("//")) poster = "https:" + poster;
            result.put(new JSONObject().put("id", raw.optString("vod_id"))
                    .put("title", raw.optString("vod_name")).put("poster", poster)
                    .put("source", source[0]).put("source_name", source[1])
                    .put("year", raw.optString("vod_year")).put("remarks", raw.optString("vod_remarks"))
                    .put("desc", raw.optString("vod_content").replaceAll("<[^>]*>", ""))
                    .put("episodes", ProviderEpisodes.parse(raw.optString("vod_play_url"))));
        }
        return result;
    }

    static JSONObject douban(String kind, String category, String type, int page) throws Exception {
        String url = "https://m.douban.com/rexxar/api/v2/subject/recent_hot/" + kind
                + "?category=" + ApiClient.encode(category) + "&type=" + ApiClient.encode(type)
                + "&start=" + ((page - 1) * 20) + "&limit=20";
        JSONObject data = ApiClient.directJson(url, "https://movie.douban.com/", null);
        JSONArray values = data.optJSONArray("items");
        if (values == null) throw new IOException("Douban returned an invalid catalog");
        JSONArray list = new JSONArray();
        for (int i = 0; i < values.length(); i++) {
            JSONObject item = values.getJSONObject(i);
            JSONObject pic = item.optJSONObject("pic");
            JSONObject rating = item.optJSONObject("rating");
            list.put(new JSONObject().put("id", item.optString("id"))
                    .put("title", item.optString("title"))
                    .put("poster", pic == null ? "" : pic.optString("normal", pic.optString("large")))
                    .put("rate", rating == null ? "" : rating.optString("value")));
        }
        return new JSONObject().put("list", list).put("page", page).put("hasMore", values.length() >= 20);
    }

    static JSONObject catalog(String engine, int page) throws Exception {
        JSONObject data;
        JSONArray values;
        JSONArray list = new JSONArray();
        boolean hasMore;
        if ("bangumi".equals(engine)) {
            JSONObject filter = new JSONObject().put("type", new JSONArray().put(2)).put("nsfw", false);
            String body = new JSONObject().put("keyword", "").put("sort", "heat").put("filter", filter).toString();
            data = ApiClient.directJson("https://api.bgm.tv/v0/search/subjects?limit=20&offset="
                    + ((page - 1) * 20), "", body);
            values = data.optJSONArray("data");
            if (values == null) throw new IOException("Bangumi returned an invalid catalog");
            for (int i = 0; i < values.length(); i++) {
                JSONObject item = values.getJSONObject(i);
                if (item.optBoolean("nsfw", false)) continue;
                JSONObject images = item.optJSONObject("images");
                JSONObject rating = item.optJSONObject("rating");
                list.put(new JSONObject().put("id", item.optString("id"))
                        .put("title", item.optString("name_cn").isEmpty()
                                ? item.optString("name") : item.optString("name_cn"))
                        .put("poster", images == null ? "" : images.optString("large", images.optString("common")))
                        .put("rate", rating == null ? "" : rating.optString("score")));
            }
            hasMore = page * 20 < data.optInt("total", 0);
        } else if ("bilibili".equals(engine)) {
            data = ApiClient.directJson("https://api.bilibili.com/pgc/season/index/result"
                    + "?type=1&season_type=1&pagesize=20&page=" + page, "https://www.bilibili.com/", null);
            JSONObject payload = data.optJSONObject("data");
            values = payload == null ? null : payload.optJSONArray("list");
            if (data.optInt("code", -1) != 0 || values == null) {
                throw new IOException("Bilibili catalog unavailable: " + data.optString("message"));
            }
            for (int i = 0; i < values.length(); i++) {
                JSONObject item = values.getJSONObject(i);
                list.put(new JSONObject().put("id", item.optString("season_id"))
                        .put("title", item.optString("title")).put("poster", item.optString("cover"))
                        .put("rate", item.optString("score")));
            }
            hasMore = payload.optBoolean("has_next", false) || payload.optInt("has_next", 0) != 0;
        } else {
            throw new IOException("Unknown catalog engine");
        }
        return new JSONObject().put("list", list).put("page", page).put("hasMore", hasMore);
    }
}
