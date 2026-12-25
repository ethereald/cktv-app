package com.cktv.android;

import org.json.JSONArray;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;

final class ProviderEpisodes {
    private ProviderEpisodes() {}

    static JSONArray parse(String raw) {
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
