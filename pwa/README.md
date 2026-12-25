# CKTV PWA (iPhone / web)

Offline-capable port of the Android TV app: same catalogs, filters, search, favorites, playback
history, saved resume position, last-working-source memory and automatic source failover.
Library data is stored on the device (localStorage); the app shell works offline and live
data comes from independent providers through the gateway.

## Run

From the repo root (Windows PowerShell):

```
.\pwa-service.ps1 start     # also: stop | restart | status
```

Or manually:

```
cd pwa
npm run cert     # once; self-signed HTTPS cert for localhost + LAN IPs (needs openssl, e.g. Git for Windows)
npm start        # http://localhost:8080 and https://<LAN-IP>:8443
```

No dependencies are needed (Node 20+). `npm run icons` regenerates the PWA icons.

## Install on iPhone (iOS only enables offline service workers over trusted HTTPS)

1. On the iPhone (same Wi-Fi) open `http://<LAN-IP>:8080/cktv-local.crt` in Safari and allow the profile download.
2. Settings > General > VPN & Device Management > install the "CKTV Local" profile.
3. Settings > General > About > Certificate Trust Settings > enable full trust for "CKTV Local".
4. Open `https://<LAN-IP>:8443/` in Safari, then Share > Add to Home Screen.

If the LAN IP changes, run `npm run cert` again and reinstall the profile.

## Notes

- The gateway obtains general catalogs from Douban, Bangumi and Bilibili, and
  searches the bfzy, hongniu and ffzy providers directly. Six CGTN channels have
  direct streams; other live channels are hidden unless a legacy address is
  configured in Settings. Those channels and saved items from historical sources
  require a compatible CK TV service. It proxies HLS streams with the
  Referer/Origin headers the Android app sends, and fetches posters directly (some providers use
  self-signed IP hosts). Private/LAN targets are blocked.
- Settings > Export/Import moves favorites and history between devices.
- Search is scoped to the current section in 18+專區 and AI黃果; other sections search all sources.
- The gateway queries its historical provider list directly for
  18+ browsing, category filters, search (within the selected source), and details. Providers receive the
  gateway's IP address and search terms. The historical underage-label filter is metadata-based, not verification.
- AI黃果 is scraped by the gateway itself ([huangguo.js](huangguo.js)), not through CK TV. Current site routes are read on demand from the address portal (`https://huangguo1.com/`, override with `HUANGGUO_PORTAL`), the last working route is reused, and the portal is re-read when every route fails. Catalogs use the site's paginated popularity ranking. Android scrapes the site directly as well.
- Outside the 18+ section, playback failure searches the general providers for matching titles.
- After updating the gateway, restart the PWA service so it loads the new playback code.
- Android/TV-only parts (D-pad focus, exit prompt, live-platform external intents) are replaced by touch and the browser/PWA back gesture.

## Running without localhost

After the first visit the app shell is cached and opens with no server running (cached catalog data and viewed posters also work offline). Live browsing needs a gateway for cross-origin requests: run `server.js` on an always-on host and enter its URL under Settings > 閘道位址. The server sends CORS headers so the installed PWA can use it from any origin.

### Free always-on gateway (no PC needed): Cloudflare Worker

1. `cd worker; npx wrangler login; npx wrangler deploy` (free account) - prints `https://cktv-gateway.<you>.workers.dev`
2. Open the app on the iPhone > Settings > ???? > paste that URL > ??.

Note: Settings are stored per install, so set the gateway again after adding the app to the Home Screen. The iPhone must load the app once over HTTPS (or the localhost server) while online so it can cache itself.

### Auto-deploy on every push

`.github/workflows/deploy-cloudflare.yml` runs `wrangler deploy` on pushes to `main` that change the PWA assets, worker or provider modules. The Worker also serves the PWA itself (`[assets]` in `wrangler.toml`), so the Worker URL is both the app and the gateway - open it in Safari, Add to Home Screen, and leave the gateway field empty.

One-time setup in GitHub > repo Settings > Secrets and variables > Actions:
- `CLOUDFLARE_API_TOKEN`: Cloudflare dashboard > My Profile > API Tokens > Create Token > template *Edit Cloudflare Workers*.
- `CLOUDFLARE_ACCOUNT_ID`: shown on the Workers & Pages overview page.
