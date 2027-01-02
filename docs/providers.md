# Connecting providers

Credentials can be configured either in the **Setup UI** (`#setup` →
**Configure**, stored AES-256-GCM encrypted in PostgreSQL) or via environment
variables in `.env`. UI-managed values take precedence. The setup page links
to each developer console and offers one-click callback URI copies.

## YouTube (Data API v3 + Analytics API)

1. Open [Google Cloud Console → Credentials](https://console.cloud.google.com/apis/credentials)
   and enable **YouTube Data API v3** and **YouTube Analytics API**.
2. Create an **OAuth 2.0 Web Application** client and add the callback URI
   displayed in `#setup`:
   `https://<your-host>/api/providers/youtube/connect/callback` (locally:
   `http://localhost:5010/api/providers/youtube/connect/callback`; the legacy
   `/api/youtube/connect/callback` redirect is also supported).
3. Publish the OAuth consent screen (**Google Auth Platform → Audience →
   Publish app**) so its status is **In production**. Google expires refresh
   tokens after 7 days while an app remains in **Testing**.
4. Enter your **Client ID** and **Client Secret** in `#setup` (or
   `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` in `.env`) and click **Connect
   YouTube**. One Google sign-in discovers every channel you own or manage,
   including Brand Accounts.
5. Optional — Shorts comments (`YOUTUBE_API_KEY`): YouTube's
   `commentThreads.list` endpoint rejects read-only `youtube.readonly` OAuth
   tokens. To ingest public Shorts comments without requesting write scopes,
   create an API key restricted to **YouTube Data API v3** and paste it into
   the optional API key field in `#setup` (or `YOUTUBE_API_KEY` in `.env`).
   The key is sent only in the `X-Goog-Api-Key` header, never in URLs or logs.

## TikTok (Login Kit + Display API)

1. Create a Web application in [TikTok for Developers](https://developers.tiktok.com/apps/)
   with **Login Kit** and **Display API** enabled (`user.info.basic`,
   `user.info.stats`, `video.list`).
2. Add your HTTPS callback URI
   (`https://<your-host>/api/providers/tiktok/connect/callback`). TikTok
   requires HTTPS for web redirect URIs.
3. Save your **Client Key** and **Client Secret** in `#setup` (or
   `TIKTOK_CLIENT_KEY` / `TIKTOK_CLIENT_SECRET` / `TIKTOK_REDIRECT_URI` in
   `.env`) and click **Connect TikTok**.

## Instagram Reels (Instagram API with Instagram Login)

1. Convert your Instagram profile to a **Business** or **Creator** account (no
   linked Facebook Page is required on the Instagram Login path).
2. Create a Meta app in [Meta for Developers](https://developers.facebook.com/apps/)
   using **Instagram API with Instagram Login** (`instagram_business_basic`,
   `instagram_business_manage_insights`).
3. Add your callback URI
   (`https://<your-host>/api/providers/instagram/connect/callback`), save your
   **Instagram App ID** and **App Secret** in `#setup` (or
   `INSTAGRAM_CLIENT_ID` / `INSTAGRAM_CLIENT_SECRET` /
   `INSTAGRAM_REDIRECT_URI` in `.env`), and click **Connect Instagram Reels**.

## Local mock mode (development and testing)

To exercise the TikTok or Instagram pipelines locally without developer
accounts, set `TIKTOK_MOCK=true` and/or `INSTAGRAM_MOCK=true` in `.env`. Mock
mode refuses to start over real provider connections and tags every fabricated
row with `mock-` (and `testData: true` in API/MCP output). Remove all mock
rows anytime with:

```bash
docker compose exec -T analytics-db psql -U analytics -d analytics -c \
  "DELETE FROM provider_connections WHERE provider_user_id LIKE 'mock-%';"
```