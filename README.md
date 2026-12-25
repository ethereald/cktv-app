# CKTV Android TV

CKTV Android TV is a native Java video client for Android TV boxes and D-pad
remotes. It presents independent catalogs in Traditional Chinese, searches
configured providers, and plays HLS streams with AndroidX Media3.

## Features

- Catalog sections: 電影、劇集、動漫、綜藝、紀錄片、番組、嗶哩、直播、18+專區、AI黃果
- Category, source, subcategory, and live-channel filters where available
- Optional password/region gate integration for a legacy CK TV service
- Remote-friendly catalog, filtering, paging, episode selection, and TV launcher entry
- Adaptive poster cards and explicit vertical D-pad scrolling/focus
- Poster downloads use bounded background work, size-limited image responses,
  sampled decoding, and a capped bitmap cache to reduce memory pressure on TV boxes
- Favorites and history screens focus the first saved item when opened, including on high-resolution Android TV layouts
- Pressing Back/Return on the home screen displays an exit prompt; pressing it again within 2.5 seconds exits the app
- Search, favorites, playback history, and saved episode/position resume
- Favorites store title metadata independently of provider IDs and stream URLs
- Remembers the last provider that reached Media3 `STATE_READY`; reuses its cached
  episode list first and, outside the 18+ section, searches other matching-title
  providers after playback fails
- Manual provider selection remains available
- Huangguo is scraped directly from the live site (not through CK TV): the current
  site routes are read on demand from the `huangguo1.com` address portal, covers
  are decrypted on-device, a fresh signed HLS URL is resolved per episode through
  the site's playback API when it is not embedded in the page, and
  catalogs default to the site's paginated popularity ranking
- Outside the 18+ section, if stream resolution or playback fails, the player
  searches for exact-title alternatives and tries the corresponding episode
  when available
- Direct poster loading
- Full-screen Media3 playback, HLS detection, request headers, playback diagnostics,
  automatic source failover, and remote-friendly controller behavior
- Optional legacy CK TV base URL and access password for live TV and older sources

The former default CK TV endpoint is no longer used. Settings now leaves the
legacy service address empty; existing custom addresses are retained. Six CGTN
channels use their direct live streams. Other live channels are hidden unless a
legacy address is configured; those channels and saved items from sources
other than the built-in providers still require a
compatible legacy service. Its access password is submitted only to that
service's `/api/gate` endpoint when authentication is required. Sites returning
HTTP 404 for this endpoint are treated as having no access gate.
General recommendations use Douban, Bangumi and Bilibili; searches and details
use the historical bfzy, hongniu and ffzy providers directly. Those providers
receive the requesting device's or PWA gateway's IP address and search terms.
The 18+ section queries historical providers directly rather than using CK TV;
on the PWA, requests are made by its gateway. Search is scoped to the selected
provider, and CK TV alternative-source searches are disabled for these titles.
Providers receive the requesting device's or gateway's IP address and search terms. The
historical underage-label filter is metadata-based and does not verify content.

## Architecture

### Application components

```mermaid
flowchart TD
    Remote[TV remote / D-pad] --> Main[MainActivity]
    Main --> Catalog[Catalog, search, filters]
    Main --> Local[LibraryStore]
    Main --> Detail[DetailActivity]
    Detail --> Api[ApiClient]
    Detail --> Local
    Api --> Metadata[Douban, Bangumi, Bilibili]
    Api --> Providers[General video providers]
    Api --> Adult[18+ providers]
    Api --> Legacy[Optional legacy CK TV: live and older sources]
    Api --> HGS[Huangguo scraper]
    HGS --> Portal[huangguo1.com route portal]
    HGS --> HGSite[Huangguo site routes]
    Detail --> Poster[PosterLoader]
    Poster --> Images[Provider images]
    Poster -->|hgimg: covers| HGS
    Detail --> Player[PlayerActivity]
    Player --> Media3[AndroidX Media3 / ExoPlayer]
    Media3 --> HLS[Provider HLS streams]
    Media3 -->|failure| Failover[Matching-title provider failover]
    Failover --> Api
    Player --> Local
```

### Catalog-to-playback flow

```mermaid
sequenceDiagram
    actor User
    participant Main as MainActivity
    participant API as ApiClient
    participant CK as Metadata and video providers
    participant Detail as DetailActivity
    participant Store as LibraryStore
    participant Player as PlayerActivity / Media3

    User->>Main: Browse, filter, or search catalog
    Main->>API: Request catalog or search results
    API->>CK: HTTPS API request (gate checked)
    CK-->>Main: Titles and metadata
    User->>Main: Open title
    Main->>Detail: Selected title metadata
    Detail->>Store: Look up last successful provider
    alt A previous provider is available
        Detail->>Detail: Render cached episode list immediately
    else No successful provider is known
        Detail->>API: Search title providers
        API->>CK: Search request
        CK-->>Detail: Provider candidates
    end
    User->>Detail: Select or continue episode
    Detail->>Player: Candidate URLs, provider metadata, resume position
    Player->>Player: Prepare HLS and play
    alt Playback becomes ready
        Player->>Store: Save provider and watch progress
    else Playback fails
        Player->>Store: Mark provider failed
        Player->>API: Search matching-title providers
        API->>CK: Search and detail requests
        CK-->>Player: Alternate episode URLs
        Player->>Player: Try each alternate automatically
    end
```

### Huangguo stream flow

The Huangguo site changes domains often and CK TV's relay of it broke, so the app
(`Huangguo.java`) and the PWA gateway (`pwa/huangguo.js`) scrape the site directly.
The current routes are read on demand from the address portal
`https://huangguo1.com/`; the last working route is reused (10-minute route cache)
and every other route, then `huangguoai.com`, is tried when it stops answering.
List and search pages are parsed from the HTML cards, detail pages from the embedded
`videoInitialData` JSON. Cover images are served AES-128-CBC encrypted; the key and
IV are read from the site's `crypto-image-protocol.js` and the images are decrypted
locally. Episode entries are `hgep:<id>:<n>` references: at play time the episode
page is fetched again so a fresh signed HLS URL is used, which the player streams
directly from the CDN.

```mermaid
sequenceDiagram
    participant App as Android app / Media3
    participant HG as Huangguo scraper
    participant Portal as huangguo1.com portal
    participant Site as Huangguo site route
    participant CDN as HLS / image CDN
    App->>HG: List, search, or detail request
    HG->>Portal: Read current route cards (cached 10 min)
    Portal-->>HG: Site origins
    HG->>Site: Fetch page (last good route first, then others)
    Site-->>HG: HTML cards / videoInitialData
    HG-->>App: Titles, episodes (hgep:id:n), hgimg: covers
    App->>HG: Load cover (hgimg:url)
    HG->>CDN: Download encrypted image
    HG->>Site: Read AES key and IV from crypto-image-protocol.js
    HG-->>App: Decrypted JPEG
    App->>HG: Play episode hgep:id:n
    HG->>Site: Fetch episode page
    Site-->>HG: Fresh signed m3u8 URL
    HG-->>App: Direct HLS URL
    App->>CDN: Fetch playlist, AES-128 keys, segments
```

The PWA gateway exposes the same logic as `/api/huangguo` (list, search, detail),
`/api/huangguo/image` (decrypted covers) and `/api/huangguo/media/playlist.m3u8`
(fresh playlist with segment and key URIs rewritten through the stream proxy), and
the PWA player automatically advances to the next episode when one ends.

## Project layout

```text
.
├── app/
│   ├── build.gradle
│   └── src/main/
│       ├── AndroidManifest.xml
│       ├── java/com/cktv/android/
│       │   ├── ApiClient.java       # Provider dispatch and optional legacy gate
│       │   ├── Catalog.java         # Independent metadata, search, and detail APIs
│       │   ├── DetailActivity.java  # Title details, provider/episode selection
│       │   ├── Huangguo.java        # AI黃果 scraper: portal routes, parsing, cover decryption
│       │   ├── LibraryStore.java    # Favorites, history, preferred sources, progress
│       │   ├── MainActivity.java    # TV catalog, search, filters, D-pad grid
│       │   ├── MediaItem.java       # Catalog/detail data model
│       │   ├── PlayerActivity.java  # Media3 playback, progress, and failover
│       │   ├── PosterLoader.java    # Image download, validation, and cache
│       │   └── TvUi.java            # Shared TV-friendly UI helpers
│       └── res/                     # App label, icon, banner, and theme
├── build-apk.bat                    # Clean build, lint, and versioned APK output
├── build.gradle                     # Android Gradle plugin declaration
├── gradle/                           # Gradle wrapper
├── gradle.properties
├── settings.gradle
└── README.md
```

## Requirements

- Windows PowerShell or Command Prompt
- JDK 11 or later supported by the configured Android Gradle Plugin
- Android SDK with Android 35 platform and build tools
- Android Gradle Plugin 8.7.3 and Gradle wrapper 8.11.1
- Android TV / Android box with Android 7.0 (API 24) or newer

The build script checks `ANDROID_HOME`, then `ANDROID_SDK_ROOT`, and finally
`C:\xiaoya-android-tools\sdk`.

## Build and validate

From the project directory:

```powershell
.\build-apk.bat
```

The script runs `clean`, `assembleDebug`, and `lintDebug`, then renames the
debug APK using the app version:

```text
app\build\outputs\apk\debug\CKTV-Android-TV-v2.7.0.apk
```

Current app metadata:

- App label: `CKTV Android TV`
- Application ID: `com.cktv.android`
- Version name: `2.7.0`
- Version code: `23`
- Minimum Android API: `24`
- Target / compile SDK: `35`

The generated APK is a debug-signed build for testing and sideloading. A
production release should use a securely managed release signing key rather
than committing signing credentials to the project.

## Playback and history behavior

- Selecting an episode opens the full-screen player.
- HLS URLs are explicitly routed to Media3's HLS implementation. Legacy
  service headers are used only when a legacy address is configured.
- If playback fails, the app tries other matching-title providers when their
  episode list is available. For a previously successful provider, the app
  starts with its cached episodes and only searches when that source fails.
- The details page also retains manual provider selection and an explicit
  action to search for more sources.
- Once Media3 reaches `STATE_READY`, the provider is remembered as successful.
- Playback position is saved periodically and when playback stops. Opening an
  entry from **播放記錄** resumes its last saved episode and position. Completed
  playback clears the saved progress.
- Favorites are title records, not provider records; the remembered working
  source is kept separately.

## Settings and privacy

An optional legacy CK TV base URL and access password can be set in Settings.
The password is sent to that configured service's gate endpoint only when its
gate flow requests authentication. Favorites, history, source
preferences, and playback progress are stored locally with Android
`SharedPreferences`.

## Web / iPhone PWA

The [pwa/](pwa/) folder contains an installable, offline-capable web port with the same catalogs, search (scoped to the current section for 18+專區 and AI黃果), favorites, playback history, resume and source failover. AI黃果 is scraped directly by the gateway (`pwa/huangguo.js`, routes from the huangguo1.com portal) and the player auto-plays the next episode. The player sits in a 16:9 frame with a separate fullscreen button. Run `npm start` in `pwa/` and see [pwa/README.md](pwa/README.md) for iPhone install steps.

## License and upstream

This project was originally built for [CK TV](https://github.com/1837620622/ck_tv).
Consult each provider's terms and applicable laws before using its services.
