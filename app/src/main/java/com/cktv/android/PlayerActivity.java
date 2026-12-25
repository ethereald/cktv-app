package com.cktv.android;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.TextView;

import androidx.media3.common.ForwardingPlayer;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.HttpDataSource;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.ui.PlayerView;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

import org.json.JSONArray;
import org.json.JSONObject;

@UnstableApi
public class PlayerActivity extends Activity {
    private static final String TAG = "CKTV-Player";
    private static final long PROGRESS_SAVE_INTERVAL_MS = 5000;
    private static final long SEEK_INCREMENT_MS = 10_000;
    private static final long BUFFER_TIMEOUT_MS = 45000;
    private final ArrayList<String> playbackUrls = new ArrayList<>();
    private final ArrayList<String> sourceLabels = new ArrayList<>();
    private final ArrayList<String> sourceItems = new ArrayList<>();
    private final ArrayList<Integer> fallbackIndexes = new ArrayList<>();
    private final Set<String> attemptedProviders = new HashSet<>();
    private final ArrayList<MediaItem> fallbackCandidates = new ArrayList<>();
    private final Handler progressHandler = new Handler(Looper.getMainLooper());
    private final Handler bufferHandler = new Handler(Looper.getMainLooper());
    private final Runnable progressSaver = new Runnable() {
        @Override public void run() {
            savePlaybackProgress();
            maybePreloadNext();
            if (player != null && player.getPlaybackState() == Player.STATE_READY) {
                progressHandler.postDelayed(this, PROGRESS_SAVE_INTERVAL_MS);
            }
        }
    };
    private ExoPlayer player;
    private PlayerView playerView;
    private TextView errorView;
    private int playbackAttempt;
    private String lastPlaybackFailure = "";
    private String fallbackTitle = "";
    private int fallbackEpisodeIndex;
    private long resumePositionMs;
    private boolean fallbackSearchEnabled;
    private boolean fallbackSearchStarted;
    private static final long PRELOAD_LEAD_MS = 90_000;
    private final ArrayList<MediaItem> episodeSources = new ArrayList<>();
    private ExoPlayer prePlayer;
    private Candidates preCandidates;
    private int preEpisode = -1;
    private int preloadToken;
    private boolean preloadStarted;
    private int episodeCount;
    private boolean switching;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        buildPlayer();
        ArrayList<String> urls = getIntent().getStringArrayListExtra("candidate_urls");
        ArrayList<String> labels = getIntent().getStringArrayListExtra("source_labels");
        ArrayList<String> items = getIntent().getStringArrayListExtra("source_items");
        if (urls != null) playbackUrls.addAll(urls);
        if (labels != null) sourceLabels.addAll(labels);
        if (items != null) sourceItems.addAll(items);
        while (sourceItems.size() < playbackUrls.size()) sourceItems.add("");
        while (fallbackIndexes.size() < playbackUrls.size()) fallbackIndexes.add(-1);
        for (String sourceJson : sourceItems) {
            try {
                if (sourceJson != null && !sourceJson.isEmpty()) {
                    String source = MediaItem.fromJson(new JSONObject(sourceJson)).source;
                    if (!source.isEmpty()) attemptedProviders.add(source);
                }
            } catch (Exception error) {
                Log.w(TAG, "Could not read playback source metadata.", error);
            }
        }
        String url = getIntent().getStringExtra("url");
        if (playbackUrls.isEmpty() && url != null && !url.trim().isEmpty()) {
            playbackUrls.add(url.trim());
            sourceLabels.add("目前片源");
            sourceItems.add("");
            fallbackIndexes.add(-1);
        }
        fallbackTitle = getIntent().getStringExtra("title");
        fallbackEpisodeIndex = getIntent().getIntExtra("episode_index", 0);
        resumePositionMs = getIntent().getLongExtra("resume_position_ms", 0);
        episodeCount = getIntent().getIntExtra("episode_count", 0);
        ArrayList<String> episodeItems = getIntent().getStringArrayListExtra("episode_items");
        if (episodeItems != null) {
            for (String json : episodeItems) {
                try {
                    episodeSources.add(MediaItem.fromJson(new JSONObject(json)));
                } catch (Exception error) {
                    Log.w(TAG, "Could not read episode source data.", error);
                }
            }
        }
        fallbackSearchEnabled = getIntent().getBooleanExtra(
                "search_sources_on_failure", false);
        String title = getIntent().getStringExtra("title");
        String episode = getIntent().getStringExtra("episode");
        if (playbackUrls.isEmpty()) {
            showError("此集沒有可播放的網址。");
            return;
        }
        setTitle((title == null ? "CKTV" : title) + " · " + (episode == null ? "" : episode));
        startPlayback(0);
    }

    private void buildPlayer() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFF000000);
        playerView = new PlayerView(this);
        playerView.setUseController(true);
        playerView.setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING);
        root.addView(playerView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        errorView = new TextView(this);
        errorView.setTextColor(0xFFFFFFFF);
        errorView.setTextSize(18);
        errorView.setPadding(TvUi.dp(this, 32), TvUi.dp(this, 24),
                TvUi.dp(this, 32), TvUi.dp(this, 24));
        errorView.setBackgroundColor(0xCC090D17);
        errorView.setVisibility(View.GONE);
        root.addView(errorView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT,
                android.view.Gravity.CENTER));
        setContentView(root);
    }

    private void startPlayback(int sourceIndex) {
        startPlayback(sourceIndex, null);
    }

    private void startPlayback(int sourceIndex, Huangguo.EpisodeSource resolved) {
        int attempt = ++playbackAttempt;
        bufferHandler.removeCallbacksAndMessages(null);
        String url = normalizeHuangguoUrl(playbackUrls.get(sourceIndex));
        playbackUrls.set(sourceIndex, url);
        if (player != null) {
            player.release();
            player = null;
        }
        if (url.startsWith(Huangguo.EPISODE_PREFIX)) {
            showError("正在載入黃果影片…");
            ApiClient.huangguoEpisode(url, new ApiClient.Callback<Huangguo.EpisodeSource>() {
                @Override public void onSuccess(Huangguo.EpisodeSource direct) {
                    if (attempt != playbackAttempt || isFinishing() || isDestroyed()) return;
                    playbackUrls.set(sourceIndex, direct.url);
                    startPlayback(sourceIndex, direct);
                }

                @Override public void onError(String message) {
                    if (attempt != playbackAttempt || isFinishing() || isDestroyed()) return;
                    Log.w(TAG, "Huangguo episode resolution failed: " + message);
                    handlePlaybackFailure(sourceIndex, "黃果播放失敗：" + message);
                }
            });
            return;
        }
        player = buildExo(resolved);
        beginPlayback(player, attempt, sourceIndex, url, true);
    }

    private ExoPlayer buildExo(Huangguo.EpisodeSource resolved) {
        String siteOrigin = resolved == null ? ApiClient.baseUrl(this) : resolved.origin;
        // Match the cross-origin request headers sent by CK TV's browser HLS player.
        Map<String, String> requestHeaders = new HashMap<>();
        if (!siteOrigin.isEmpty()) {
            requestHeaders.put("Referer", siteOrigin + "/");
            requestHeaders.put("Origin", siteOrigin);
        }
        requestHeaders.put("Accept", "*/*");
        if (resolved != null && !resolved.authKey.isEmpty()
                && !resolved.authValue.isEmpty() && !resolved.app.isEmpty()) {
            requestHeaders.put(resolved.authKey, resolved.authValue);
            requestHeaders.put("x-cdn-app", resolved.app);
        }
        DefaultHttpDataSource.Factory dataSource = new DefaultHttpDataSource.Factory()
                .setUserAgent("Mozilla/5.0 (Linux; Android TV) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36")
                .setConnectTimeoutMs(15000)
                .setReadTimeoutMs(30000)
                .setAllowCrossProtocolRedirects(true)
                .setDefaultRequestProperties(Collections.unmodifiableMap(requestHeaders));
        return new ExoPlayer.Builder(this)
                .setMediaSourceFactory(new DefaultMediaSourceFactory(dataSource))
                .setSeekBackIncrementMs(SEEK_INCREMENT_MS)
                .setSeekForwardIncrementMs(SEEK_INCREMENT_MS)
                .build();
    }

    private static androidx.media3.common.MediaItem mediaFor(String url) {
        androidx.media3.common.MediaItem.Builder media =
                new androidx.media3.common.MediaItem.Builder().setUri(Uri.parse(url.trim()));
        if (url.toLowerCase(Locale.ROOT).contains(".m3u8")) {
            media.setMimeType(MimeTypes.APPLICATION_M3U8);
        }
        return media.build();
    }

    /** Shows {@code exo} and starts it. A pre-buffered player is already prepared (prepare=false). */
    private void beginPlayback(ExoPlayer exo, int attempt, int sourceIndex, String url,
                               boolean prepare) {
        playerView.setPlayer(new EpisodeNavigationPlayer(exo));
        configureTimeBar();
        showControllerOnTimeBar();
        exo.addListener(new Player.Listener() {
            @Override public void onPlayerError(PlaybackException error) {
                if (attempt != playbackAttempt || isFinishing()) return;
                String failure = playbackFailure(error, url);
                Log.e(TAG, failure, error);
                handlePlaybackFailure(sourceIndex, failure);
            }

            @Override public void onPlaybackStateChanged(int playbackState) {
                handlePlaybackState(attempt, sourceIndex, playbackState);
            }
        });
        if (prepare) {
            exo.setMediaItem(mediaFor(url));
            if (resumePositionMs > 0) exo.seekTo(resumePositionMs);
            exo.prepare();
        }
        exo.play();
        if (!prepare) handlePlaybackState(attempt, sourceIndex, exo.getPlaybackState());
    }

    private void handlePlaybackState(int attempt, int sourceIndex, int playbackState) {
        if (attempt != playbackAttempt) return;
        bufferHandler.removeCallbacksAndMessages(null);
        if (playbackState == Player.STATE_BUFFERING) {
            bufferHandler.postDelayed(() -> {
                if (attempt == playbackAttempt && player != null
                        && player.getPlaybackState() == Player.STATE_BUFFERING
                        && player.getPlayWhenReady()) {
                    Log.w(TAG, "Playback buffering timed out.");
                    handlePlaybackFailure(sourceIndex, "播放失敗：連線逾時");
                }
            }, BUFFER_TIMEOUT_MS);
        }
        if (playbackState == Player.STATE_READY) {
            errorView.setVisibility(View.GONE);
            rememberSuccessfulSource(sourceIndex);
            if (resumePositionMs <= 0) {
                LibraryStore.clearPlaybackProgress(
                        PlayerActivity.this, fallbackTitle, fallbackEpisodeIndex);
            }
            progressHandler.removeCallbacks(progressSaver);
            progressHandler.postDelayed(progressSaver, PROGRESS_SAVE_INTERVAL_MS);
        } else if (playbackState == Player.STATE_ENDED) {
            progressHandler.removeCallbacks(progressSaver);
            LibraryStore.clearPlaybackProgress(
                    PlayerActivity.this, fallbackTitle, fallbackEpisodeIndex);
            if (hasNextEpisode()) {
                int target = fallbackEpisodeIndex + 1;
                progressHandler.post(() -> advanceTo(target));
            }
        }
    }

    // ---- Episode switching and next-episode pre-buffering ----

    private static final class Candidates {
        final ArrayList<String> urls = new ArrayList<>();
        final ArrayList<String> labels = new ArrayList<>();
        final ArrayList<String> items = new ArrayList<>();
        String firstOriginal = "";
    }

    private Candidates candidatesFor(int episode) {
        Candidates result = new Candidates();
        if (episodeSources.isEmpty()) return result;
        String titleKey = normalizeTitle(episodeSources.get(0).title);
        for (int i = 0; i < episodeSources.size(); i++) {
            MediaItem source = episodeSources.get(i);
            if (episode < 0 || episode >= source.episodes.size()) continue;
            if (i > 0 && ("huangguo".equals(source.source)
                    || !titleKey.equals(normalizeTitle(source.title)))) {
                continue;
            }
            String url = episodeUrl(source.episodes.get(episode));
            if (url.isEmpty() || result.urls.contains(url)) continue;
            String name = source.sourceName.isEmpty() ? source.source : source.sourceName;
            result.urls.add(url);
            result.labels.add(name == null || name.trim().isEmpty() ? "其他片源" : name.trim());
            result.items.add(source.toJson().toString());
        }
        return result;
    }

    private String episodeLabelFor(int episode) {
        if (episodeSources.isEmpty()) return "";
        MediaItem primary = episodeSources.get(0);
        if (episode < 0 || episode >= primary.episodes.size()) return "";
        String named = primary.episodes.get(episode);
        if (named.contains("$")) return named.split("\\$", 2)[0].trim();
        return primary.episodes.size() == 1 ? "正片"
                : String.format(Locale.ROOT, "第 %02d 集", episode + 1);
    }

    private void maybePreloadNext() {
        if (!hasNextEpisode() || preloadStarted || preEpisode >= 0 || player == null
                || episodeSources.isEmpty()) {
            return;
        }
        long duration = player.getDuration();
        if (duration == androidx.media3.common.C.TIME_UNSET || duration <= 0
                || duration - player.getCurrentPosition() > PRELOAD_LEAD_MS) {
            return;
        }
        int target = fallbackEpisodeIndex + 1;
        Candidates candidates = candidatesFor(target);
        if (candidates.urls.isEmpty()) return;
        preloadStarted = true;
        int token = ++preloadToken;
        String url = candidates.urls.get(0);
        if (url.startsWith(Huangguo.EPISODE_PREFIX)) {
            ApiClient.huangguoEpisode(url, new ApiClient.Callback<Huangguo.EpisodeSource>() {
                @Override public void onSuccess(Huangguo.EpisodeSource direct) {
                    if (token != preloadToken || isFinishing() || isDestroyed()) return;
                    candidates.firstOriginal = url;
                    candidates.urls.set(0, direct.url);
                    startPreload(target, candidates, direct, token);
                }

                @Override public void onError(String message) {
                    Log.w(TAG, "Next-episode pre-resolve failed: " + message);
                }
            });
        } else {
            startPreload(target, candidates, null, token);
        }
    }

    private void startPreload(int target, Candidates candidates,
                              Huangguo.EpisodeSource resolved, int token) {
        ExoPlayer exo = buildExo(resolved);
        exo.addListener(new Player.Listener() {
            @Override public void onPlayerError(PlaybackException error) {
                Log.w(TAG, "Next-episode pre-buffer failed.", error);
                if (token == preloadToken && prePlayer == exo) {
                    prePlayer = null;
                    preEpisode = -1;
                }
                exo.release();
            }
        });
        exo.setMediaItem(mediaFor(candidates.urls.get(0)));
        exo.setPlayWhenReady(false);
        exo.prepare();
        prePlayer = exo;
        preEpisode = target;
        preCandidates = candidates;
    }

    private void releasePreload() {
        preloadToken++;
        preloadStarted = false;
        if (prePlayer != null) prePlayer.release();
        prePlayer = null;
        preEpisode = -1;
        preCandidates = null;
    }

    // Safety net: a pre-buffered player that never draws its first frame (audio and the clock
    // run but the picture stays on the previous episode on some decoders) is rebuilt from scratch.
    private void watchFirstFrame(ExoPlayer exo, int attempt, String originalUrl) {
        final boolean[] rendered = {false};
        exo.addListener(new Player.Listener() {
            @Override public void onRenderedFirstFrame() { rendered[0] = true; }
        });
        progressHandler.postDelayed(() -> {
            if (attempt != playbackAttempt || player != exo || rendered[0] || isFinishing()
                    || exo.getPlaybackState() != Player.STATE_READY
                    || !exo.getCurrentTracks().isTypeSelected(androidx.media3.common.C.TRACK_TYPE_VIDEO)) {
                return;
            }
            Log.w(TAG, "Pre-buffered player drew no frame; restarting episode.");
            resumePositionMs = exo.getCurrentPosition();
            if (originalUrl != null && !originalUrl.isEmpty()) playbackUrls.set(0, originalUrl);
            startPlayback(0);
        }, 4000);
    }

    /** Plays another episode in place, using the pre-buffered player when it is ready. */
    private void advanceTo(int target) {
        if (switching || isFinishing() || isDestroyed()) return;
        if (target < 0 || target >= episodeCount) return;
        boolean adopt = preEpisode == target && prePlayer != null && preCandidates != null;
        Candidates candidates = adopt ? preCandidates : candidatesFor(target);
        if (candidates.urls.isEmpty()) {
            // No source data available here; fall back to the detail screen.
            releasePreload();
            switchEpisode(target);
            return;
        }
        if (!adopt) savePlaybackProgress();
        ExoPlayer adopted = adopt ? prePlayer : null;
        prePlayer = null;
        preEpisode = -1;
        preCandidates = null;
        preloadStarted = false;
        preloadToken++;
        releasePreload();
        progressHandler.removeCallbacks(progressSaver);
        bufferHandler.removeCallbacksAndMessages(null);
        int attempt = ++playbackAttempt;
        playbackUrls.clear();
        sourceLabels.clear();
        sourceItems.clear();
        fallbackIndexes.clear();
        attemptedProviders.clear();
        fallbackCandidates.clear();
        playbackUrls.addAll(candidates.urls);
        sourceLabels.addAll(candidates.labels);
        sourceItems.addAll(candidates.items);
        for (int i = 0; i < playbackUrls.size(); i++) fallbackIndexes.add(-1);
        for (String json : sourceItems) {
            try {
                String source = MediaItem.fromJson(new JSONObject(json)).source;
                if (!source.isEmpty()) attemptedProviders.add(source);
            } catch (Exception error) {
                Log.w(TAG, "Could not read playback source metadata.", error);
            }
        }
        fallbackSearchStarted = false;
        lastPlaybackFailure = "";
        fallbackEpisodeIndex = target;
        resumePositionMs = 0;
        setTitle(fallbackTitle + " · " + episodeLabelFor(target));
        if (!episodeSources.isEmpty()) LibraryStore.addHistory(this, episodeSources.get(0));
        if (adopted != null) {
            if (player != null) player.release();
            player = adopted;
            watchFirstFrame(adopted, attempt, candidates.firstOriginal);
            beginPlayback(adopted, attempt, 0, playbackUrls.get(0), false);
        } else {
            startPlayback(0);
        }
    }

    private boolean hasNextEpisode() {
        return fallbackEpisodeIndex + 1 < episodeCount;
    }

    private boolean hasPreviousEpisode() {
        return fallbackEpisodeIndex > 0 && episodeCount > 1;
    }

    // Hands the requested episode back to the detail screen, which resolves its sources and
    // relaunches this player.
    private void switchEpisode(int target) {
        if (switching || target < 0 || target >= episodeCount) return;
        switching = true;
        savePlaybackProgress();
        Intent result = new Intent().putExtra("switch_episode", target);
        setResult(RESULT_OK, result);
        finish();
    }

    /** Exposes the controller's previous/next buttons as episode navigation. */
    private final class EpisodeNavigationPlayer extends ForwardingPlayer {
        EpisodeNavigationPlayer(Player wrapped) { super(wrapped); }

        @Override public Player.Commands getAvailableCommands() {
            return super.getAvailableCommands().buildUpon()
                    .addIf(Player.COMMAND_SEEK_TO_NEXT, hasNextEpisode())
                    .addIf(Player.COMMAND_SEEK_TO_NEXT_MEDIA_ITEM, hasNextEpisode())
                    .addIf(Player.COMMAND_SEEK_TO_PREVIOUS, hasPreviousEpisode())
                    .addIf(Player.COMMAND_SEEK_TO_PREVIOUS_MEDIA_ITEM, hasPreviousEpisode())
                    .build();
        }

        @Override public boolean isCommandAvailable(int command) {
            return getAvailableCommands().contains(command);
        }

        @Override public boolean hasNextMediaItem() { return hasNextEpisode(); }

        @Override public boolean hasPreviousMediaItem() { return hasPreviousEpisode(); }

        @Override public void seekToNext() { progressHandler.post(() -> advanceTo(fallbackEpisodeIndex + 1)); }

        @Override public void seekToNextMediaItem() { seekToNext(); }

        @Override public void seekToPrevious() {
            if (hasPreviousEpisode()) progressHandler.post(() -> advanceTo(fallbackEpisodeIndex - 1));
            else super.seekToPrevious();
        }

        @Override public void seekToPreviousMediaItem() { seekToPrevious(); }
    }

    private void handlePlaybackFailure(int sourceIndex, String failure) {
        playbackAttempt++;
        bufferHandler.removeCallbacksAndMessages(null);
        lastPlaybackFailure = failure;
        markFailedSource(sourceIndex);
        if (sourceIndex + 1 < playbackUrls.size()) {
            int nextIndex = sourceIndex + 1;
            showError("片源「" + sourceLabel(sourceIndex)
                    + "」連線失敗，正在自動嘗試片源 "
                    + (nextIndex + 1) + "/" + playbackUrls.size()
                    + "：「" + sourceLabel(nextIndex) + "」…");
            startPlayback(nextIndex);
        } else if (sourceIndex < fallbackIndexes.size()
                && fallbackIndexes.get(sourceIndex) >= 0) {
            tryFallbackCandidate(fallbackIndexes.get(sourceIndex) + 1);
        } else if (fallbackSearchEnabled && !fallbackSearchStarted) {
            searchFallbackSources();
        } else {
            showError(lastPlaybackFailure + "\n已自動嘗試 "
                    + playbackUrls.size() + " 個片源，請返回詳情手動選擇其他片源。");
        }
    }

    private void configureTimeBar() {
        View bar = playerView.findViewById(androidx.media3.ui.R.id.exo_progress);
        if (bar instanceof androidx.media3.ui.DefaultTimeBar) {
            ((androidx.media3.ui.DefaultTimeBar) bar).setKeyTimeIncrement(SEEK_INCREMENT_MS);
        }
    }

    private void showControllerOnTimeBar() {
        playerView.showController();
        playerView.post(() -> {
            View bar = playerView.findViewById(androidx.media3.ui.R.id.exo_progress);
            if (bar != null) bar.requestFocus();
        });
    }

    private void seekBy(long deltaMs) {
        if (player == null) return;
        long target = Math.max(0, player.getCurrentPosition() + deltaMs);
        long duration = player.getDuration();
        if (duration != androidx.media3.common.C.TIME_UNSET) target = Math.min(target, duration);
        player.seekTo(target);
    }

    private void rememberSuccessfulSource(int sourceIndex) {
        if (sourceIndex < 0 || sourceIndex >= sourceItems.size()) return;
        String sourceJson = sourceItems.get(sourceIndex);
        if (sourceJson == null || sourceJson.isEmpty()) return;
        try {
            MediaItem item = MediaItem.fromJson(new JSONObject(sourceJson));
            LibraryStore.rememberWorkingSource(this, item);
        } catch (Exception error) {
            Log.w(TAG, "Could not save the source that started playback.", error);
        }
    }

    private void markFailedSource(int sourceIndex) {
        if (sourceIndex < 0 || sourceIndex >= sourceItems.size()) return;
        String sourceJson = sourceItems.get(sourceIndex);
        if (sourceJson == null || sourceJson.isEmpty()) return;
        try {
            MediaItem item = MediaItem.fromJson(new JSONObject(sourceJson));
            LibraryStore.markSourceFailed(this, fallbackTitle, item);
        } catch (Exception error) {
            Log.w(TAG, "Could not record failed playback source.", error);
        }
    }

    private void savePlaybackProgress() {
        if (player == null || player.getPlaybackState() != Player.STATE_READY) return;
        long positionMs = player.getCurrentPosition();
        long durationMs = player.getDuration();
        LibraryStore.savePlaybackProgress(this, fallbackTitle, fallbackEpisodeIndex,
                positionMs, durationMs);
    }

    private void searchFallbackSources() {
        fallbackSearchStarted = true;
        int searchAttempt = playbackAttempt;
        showError("目前片源無法播放，正在搜尋其他片源…");
        ApiClient.search(this, fallbackTitle, new ApiClient.Callback<JSONArray>() {
            @Override public void onSuccess(JSONArray values) {
                if (searchAttempt != playbackAttempt || isFinishing() || isDestroyed()) return;
                String titleKey = normalizeTitle(fallbackTitle);
                for (int i = 0; i < values.length(); i++) {
                    JSONObject value = values.optJSONObject(i);
                    if (value == null) continue;
                    MediaItem candidate = MediaItem.fromJson(value);
                    if (candidate.source.isEmpty() || candidate.id.isEmpty()
                            || !titleKey.equals(normalizeTitle(candidate.title))
                            || !attemptedProviders.add(candidate.source)) {
                        continue;
                    }
                    fallbackCandidates.add(candidate);
                }
                if (fallbackCandidates.isEmpty()) {
                    showError(lastPlaybackFailure
                            + "\n找不到其他可用片源，請返回詳情手動搜尋片源。");
                    return;
                }
                tryFallbackCandidate(0);
            }

            @Override public void onError(String message) {
                if (searchAttempt == playbackAttempt && !isFinishing() && !isDestroyed()) {
                    showError(lastPlaybackFailure + "\n搜尋其他片源失敗：" + message
                            + "\n請返回詳情手動搜尋片源。");
                }
            }
        });
    }

    private void tryFallbackCandidate(int candidateIndex) {
        if (isFinishing()) return;
        if (candidateIndex >= fallbackCandidates.size()) {
            showError(lastPlaybackFailure + "\n已搜尋其他片源，但沒有可播放的劇集。"
                    + "\n請返回詳情手動選擇片源。");
            return;
        }
        MediaItem candidate = fallbackCandidates.get(candidateIndex);
        if (fallbackEpisodeIndex >= 0 && fallbackEpisodeIndex < candidate.episodes.size()) {
            MediaItem resolved = withEpisodeMetadata(candidate, candidateIndex);
            appendAndPlay(resolved, candidateIndex);
            return;
        }
        int detailAttempt = playbackAttempt;
        ApiClient.detail(this, candidate.source, candidate.id,
                new ApiClient.Callback<JSONObject>() {
                    @Override public void onSuccess(JSONObject value) {
                        if (detailAttempt != playbackAttempt || isFinishing() || isDestroyed()) return;
                        MediaItem detail = MediaItem.fromJson(value);
                        MediaItem resolved = withEpisodeMetadata(detail, candidateIndex);
                        if (fallbackEpisodeIndex >= 0
                                && fallbackEpisodeIndex < resolved.episodes.size()) {
                            appendAndPlay(resolved, candidateIndex);
                        } else {
                            tryFallbackCandidate(candidateIndex + 1);
                        }
                    }

                    @Override public void onError(String message) {
                        if (detailAttempt == playbackAttempt && !isFinishing() && !isDestroyed()) {
                            tryFallbackCandidate(candidateIndex + 1);
                        }
                    }
                });
    }

    private MediaItem withEpisodeMetadata(MediaItem item, int candidateIndex) {
        MediaItem candidate = fallbackCandidates.get(candidateIndex);
        if (item.title.isEmpty()) item.title = candidate.title;
        if (item.poster.isEmpty()) item.poster = candidate.poster;
        if (item.description.isEmpty()) item.description = candidate.description;
        if (item.source.isEmpty()) item.source = candidate.source;
        if (item.sourceName.isEmpty()) item.sourceName = candidate.sourceName;
        return item;
    }

    private void appendAndPlay(MediaItem item, int candidateIndex) {
        String url = episodeUrl(item.episodes.get(fallbackEpisodeIndex));
        if (url.isEmpty()) {
            tryFallbackCandidate(candidateIndex + 1);
            return;
        }
        String sourceName = item.sourceName.isEmpty() ? item.source : item.sourceName;
        playbackUrls.add(url);
        sourceLabels.add(sourceName);
        sourceItems.add(item.toJson().toString());
        fallbackIndexes.add(candidateIndex);
        showError("正在嘗試備用片源「" + sourceName + "」…");
        startPlayback(playbackUrls.size() - 1);
    }

    private static String episodeUrl(String episode) {
        if (episode == null) return "";
        String value = episode.trim();
        return normalizeHuangguoUrl(
                value.contains("$") ? value.split("\\$", 2)[1].trim() : value);
    }

    // Gateway-style Huangguo episode paths (from the PWA/gateway) are not valid URLs on their own;
    // map them back to the native hgep: reference that resolves the stream directly.
    private static final java.util.regex.Pattern GATEWAY_HUANGGUO = java.util.regex.Pattern.compile(
            "^(?:https?://[^/]+)?/api/huangguo/media/playlist\\.m3u8\\?id=(\\d+)&ep=(\\d+)");

    static String normalizeHuangguoUrl(String url) {
        if (url == null) return "";
        java.util.regex.Matcher match = GATEWAY_HUANGGUO.matcher(url.trim());
        return match.find() ? Huangguo.EPISODE_PREFIX + match.group(1) + ":" + match.group(2) : url;
    }

    private static String normalizeTitle(String title) {
        return title == null ? "" : title.toLowerCase(Locale.ROOT)
                .replaceAll("[\\s\\p{Punct}，。！？：；、（）【】《》「」『』·…]", "");
    }

    private String sourceLabel(int index) {
        return index >= 0 && index < sourceLabels.size()
                ? sourceLabels.get(index) : "片源 " + (index + 1);
    }

    private String playbackFailure(PlaybackException error, String url) {
        StringBuilder message = new StringBuilder("播放失败：")
                .append(error.getErrorCodeName());
        String host = Uri.parse(url).getHost();
        if (host != null && !host.isEmpty()) message.append("\n服务器：").append(host);
        Throwable cause = error;
        int depth = 0;
        while (cause != null && depth < 4) {
            if (cause instanceof HttpDataSource.InvalidResponseCodeException) {
                HttpDataSource.InvalidResponseCodeException httpError =
                        (HttpDataSource.InvalidResponseCodeException) cause;
                message.append("\nHTTP 状态：").append(httpError.responseCode);
                break;
            }
            if (cause.getCause() == null && cause.getMessage() != null
                    && !cause.getMessage().trim().isEmpty()) {
                message.append("\n网络详情：").append(cause.getMessage());
            }
            cause = cause.getCause();
            depth++;
        }
        message.append("\n請檢查電視盒網路/DNS，或從影片詳情更換片源。");
        return message.toString();
    }

    private void showError(String message) {
        errorView.setText(message);
        errorView.setVisibility(View.VISIBLE);
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        int keyCode = event.getKeyCode();
        if (keyCode == KeyEvent.KEYCODE_BACK || keyCode == KeyEvent.KEYCODE_ESCAPE) {
            if (event.getAction() == KeyEvent.ACTION_DOWN) {
                if (event.getRepeatCount() == 0) {
                    if (playerView != null && playerView.isControllerFullyVisible()) {
                        playerView.hideController();
                    } else {
                        finish();
                    }
                }
                return true;
            }
            if (event.getAction() == KeyEvent.ACTION_UP) return true;
        }
        if (playerView != null && !playerView.isControllerFullyVisible()
                && isControllerWakeKey(keyCode)) {
            if (event.getAction() == KeyEvent.ACTION_DOWN) {
                if (keyCode == KeyEvent.KEYCODE_DPAD_LEFT) seekBy(-SEEK_INCREMENT_MS);
                else if (keyCode == KeyEvent.KEYCODE_DPAD_RIGHT) seekBy(SEEK_INCREMENT_MS);
                if (event.getRepeatCount() == 0) showControllerOnTimeBar();
            }
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    private static boolean isControllerWakeKey(int keyCode) {
        switch (keyCode) {
            case KeyEvent.KEYCODE_DPAD_UP:
            case KeyEvent.KEYCODE_DPAD_DOWN:
            case KeyEvent.KEYCODE_DPAD_LEFT:
            case KeyEvent.KEYCODE_DPAD_RIGHT:
            case KeyEvent.KEYCODE_DPAD_CENTER:
            case KeyEvent.KEYCODE_ENTER:
            case KeyEvent.KEYCODE_NUMPAD_ENTER:
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
            case KeyEvent.KEYCODE_MEDIA_PLAY:
            case KeyEvent.KEYCODE_MEDIA_PAUSE:
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD:
            case KeyEvent.KEYCODE_MEDIA_REWIND:
                return true;
            default:
                return false;
        }
    }

    @Override
    protected void onStop() {
        super.onStop();
        playbackAttempt++;
        bufferHandler.removeCallbacksAndMessages(null);
        progressHandler.removeCallbacks(progressSaver);
        releasePreload();
        if (player != null) {
            savePlaybackProgress();
            player.release();
            player = null;
        }
    }
}
