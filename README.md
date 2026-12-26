# x-unofficial-api

**100% self-contained** unofficial **X (Twitter)** TypeScript SDK dan HTTP REST API server dengan **0 runtime dependencies**. Seluruh kode, parser, katalog GraphQL, penandatanganan `x-client-transaction-id`, dan generator TOTP 2FA ada di dalam repository ini tanpa ketergantungan ke repository GitHub lain maupun layanan pihak ketiga.

---

## Ringkasan & Fitur Utama

- **100% Self-Contained & Zero Runtime Dependencies** — allowlist HTTPS hanya mengarah ke domain resmi X: `x.com`, `api.x.com`, `upload.x.com`, `abs.twimg.com`, `caps.x.com`, dan `jf.x.com`.
- **79 Operasi GraphQL + 51 Feature Flags** (terverifikasi per Desember 2026) tertanam lokal di `src/core/constants.ts`.
- **Self-Sync `queryId` langsung dari bundle X** (`syncEndpoints()`): memindai bundle `x.com` / `abs.twimg.com` (mendukung format legacy `responsive-web` `main.*.js` maupun `x-web` Relay `params:{id:...,name:...}`).
- **Dual `x-client-transaction-id` Signing** (`src/core/transaction.ts`): mendukung frontend baru **`x-web` Vite** (`entry-client-*.js` → `assets/startup-dynamic-*.js` → chunk TID dinamis) maupun legacy **`responsive-web`** (`ondemand.s.<hash>a.js`).
- **Native RFC 6238 TOTP 2FA Generator** (`src/core/totp.ts`): implementasi murni `node:crypto` HMAC-SHA1 + Base32 decoder.
- **Auth & OCF Onboarding Engine** (`client.auth`, `client.onboarding`): login manual (`username` + `password` + opsional `totpSecret` / `emailOrPhone`), pause/resume konfirmasi (`continueLogin`), tracking header `att`, deteksi otomatis CAPTCHA/Arkose (`captcha_required`), impor cookie runtime, ekspor cookie terotasi, dan logout.
- **Manajemen Akun, Profil, Email, Phone, Password, 2FA & Security Lengkap** (`client.account`):
  - Update profil (nama, bio, lokasi, URL, tanggal lahir), avatar, banner (upload/remove).
  - Read/update pengaturan akun (validasi allowlist ketat), ganti username, cek ketersediaan username, verifikasi/ganti password (`/i/api/i/account/change_password.json`), cek kekuatan password, data akun, deactivate.
  - Info email & telepon (termasuk email pending), cek ketersediaan, resend konfirmasi email, start/confirm ganti email, start/confirm ganti nomor telepon, hapus nomor telepon, pengaturan notifikasi email.
  - Pengaturan 2FA, start/confirm enroll TOTP, start unenroll 2FA, hapus metode 2FA, backup code (get/regenerate), temporary password, OAuth apps (list/revoke), revoke semua sesi.
  - Muted & blocked accounts, muted keywords CRUD, incoming follow requests (accept/deny/cancel), soft-remove follower.
- **Hardening Anti-Deteksi & Multi-Account Resilience**:
  - Pool multi-akun round-robin + failover otomatis saat `RATE_LIMITED` (`429`/`88`) untuk **GraphQL maupun REST**.
  - Dynamic cookie jar per akun: otomatis menangkap `Set-Cookie` (`ct0`, `guest_id`, `twid`, `kdt`, `__cf_bm`, `att`) dan merotasi header `x-csrf-token`.
  - Chrome Client Hints (`sec-ch-ua`, `sec-ch-ua-mobile`, `sec-ch-ua-platform`) dan Fetch Metadata (`sec-fetch-site`, `sec-fetch-mode`, `sec-fetch-dest`) yang konsisten dengan `User-Agent`.
  - Antrean request serial per akun, pacing/jitter (`minRequestIntervalMs`, `jitterMs`), dan exponential backoff retry pada error anti-bot `344`.
  - Redaksi otomatis (`[REDACTED]`) untuk cookie, kredensial proxy, password, dan secret TOTP pada pesan error.
  - Pluggable hooks resmi/opsional: `castleTokenProvider` (dengan `X_CASTLE_PUBLIC_KEY` publik), `xpffProvider` (`x-xp-forwarded-for`), `uiMetricsProvider` (`LoginJsInstrumentationSubtask`), dan custom `fetchImpl`.
- **HTTP REST API Server + OpenAPI 3.1**: dijalankan langsung via Bun (dengan fallback Node.js), proteksi `API_KEY` opsional, CORS, envelope JSON seragam, dan spesifikasi lengkap di `GET /openapi.json`.

---

## Struktur Proyek

```text
x-unofficial-api/
├── src/
│   ├── index.ts                # Barrel export utama SDK, core utilities, server & types
│   ├── client.ts               # Facade XClient + factory XClient.fromEnv()
│   ├── types/
│   │   ├── index.ts
│   │   ├── common.ts           # Opsi client, error codes, multi-account, Page<T>, envelopes
│   │   ├── graphql.ts          # Union 79 nama operasi GraphQL & FeatureGroup
│   │   ├── user.ts             # Kontrak XUser
│   │   ├── tweet.ts            # Kontrak XTweet, XMedia, XThread, Search & CreateTweet options
│   │   ├── social.ts           # Kontrak XList, XTrend, XNotification, XCommunity, XAudioSpace, DM, Media
│   │   └── account.ts          # Kontrak Onboarding, Login, Profile, Settings, Email/Phone, 2FA, Polls, dll.
│   ├── core/
│   │   ├── constants.ts        # 79 GraphQL ops, 51 feature flags, fieldToggles, Client Hints, Castle key
│   │   ├── errors.ts           # XApiError, classifyXError, httpStatusForError, redactSecrets
│   │   ├── http.ts             # XHttpEngine (cookie jar, rotasi ct0, pacing, backoff, failover, proxy, SSRF guard)
│   │   ├── parsers.ts          # Parser defensif strict TS (0 `any`) untuk seluruh entity X
│   │   ├── registry.ts         # EndpointRegistry + syncFromX() langsung dari bundle x.com/abs.twimg.com
│   │   ├── totp.ts             # Generator TOTP 2FA RFC 6238 (SHA-1 + Base32)
│   │   └── transaction.ts      # Generator x-client-transaction-id (x-web Vite & legacy ondemand.s)
│   ├── services/
│   │   ├── onboarding.ts       # Engine OCF task.json + begin_verification + tracking header att
│   │   ├── auth.ts             # Login manual, continueLogin stateful, TOTP, import/export cookies, logout
│   │   ├── account.ts          # Profil, avatar/banner, settings, username, password, email/phone, 2FA, moderasi
│   │   ├── search.ts           # SearchTimeline (Top/Latest/People/Photos/Videos + TimeWindow) & typeahead
│   │   ├── users.ts            # Profil, timeline, followers/following, follow/mute/block
│   │   ├── tweets.ts           # CRUD tweet/note, public Guest read, thread, replies, scheduled, hide reply, polls
│   │   ├── timelines.ts        # Home For You/Following, Bookmarks, Bookmark Search, Bookmark Folders CRUD
│   │   ├── lists.ts            # Lists CRUD, slug, owned, memberships, members, subscribers, mute, banner
│   │   ├── discovery.ts        # Explore, Trends, WOEID locations, Geo Places, Notifications, Communities, Spaces
│   │   ├── dm.ts               # Inbox, conversation, send, search, mark read, edit, bulk delete, permissions
│   │   └── media.ts            # Chunked upload INIT -> APPEND -> FINALIZE -> STATUS polling + alt text
│   └── server/
│       ├── index.ts            # Entrypoint server CLI (`bun run serve`)
│       ├── app.ts              # createXApiHandler() & startXApiServer() (Bun + Node.js fallback)
│       └── routes.ts           # Seluruh definisi route REST, validator ketat, & buildOpenApiSpec()
├── test/
│   ├── transaction.test.ts     # Uji ekstraksi x-web/legacy & generator TID
│   ├── parsers.test.ts         # Uji normalisasi seluruh entitas GraphQL & REST
│   ├── client.test.ts          # Uji XHttpEngine, cookie rotation, pacing, failover, sync, media upload
│   ├── auth-account.test.ts    # Uji TOTP RFC 6238, multi-step login, att, castle_token, account, polls
│   └── server.test.ts          # Uji endpoint REST, API key auth, validasi ketat, 429 Retry-After
├── .env.example
├── .gitignore
├── package.json
├── tsconfig.json
└── README.md
```

---

## Persyaratan & Quick Start

- **Bun >= 1.1** (direkomendasikan — proxy `http://`/`https://` & test runner bawaan), atau **Node.js >= 24** untuk import module/fallback server.

```bash
git clone https://github.com/lhuntleyy/x-unofficial-api.git
cd x-unofficial-api

# Install devDependencies (typescript, @types/bun, @types/node)
bun install

# Salin konfigurasi environment
cp .env.example .env

# Jalankan typecheck & seluruh unit/integration test
bun run typecheck
bun test

# Jalankan HTTP REST API server
bun run serve

# Mode development (auto-reload)
bun run dev
```

### Cara Mengambil Cookie `auth_token` & `ct0`
1. Buka `https://x.com` di browser dan login ke akun Anda.
2. Buka **DevTools** (`F12`) → tab **Application** (Chrome/Edge) atau **Storage** (Firefox) → **Cookies** → `https://x.com`.
3. Salin nilai **`auth_token`** dan **`ct0`**, lalu masukkan ke `.env` (`X_AUTH_TOKEN`, `X_CT0`) atau kirim saat runtime lewat `POST /api/auth/cookies`.

---

## Konfigurasi Environment (`.env`)

| Variabel | Default | Keterangan |
| --- | --- | --- |
| `X_AUTH_TOKEN` | — | Cookie `auth_token` heksadesimal untuk mode single-account. |
| `X_CT0` | — | Cookie `ct0` (CSRF token) heksadesimal untuk mode single-account. |
| `X_PROXY` | — | Proxy opsional (`http://user:pass@host:port` atau `https://...`). |
| `X_ACCOUNTS_JSON` | — | Pool multi-account JSON array (menimpa single-account jika diisi): `[{"label":"acc1","authToken":"...","ct0":"...","proxy":"http://user:pass@host:port"}]`. |
| `HOST` | `127.0.0.1` | Host bind untuk HTTP REST server. |
| `PORT` | `3000` | Port HTTP REST server. |
| `API_KEY` | — | Jika diisi, seluruh route `/api/*` wajib header `Authorization: Bearer <API_KEY>` atau `x-api-key: <API_KEY>`. (`/health` dan `/openapi.json` tetap publik.) |
| `CORS_ORIGIN` | `*` | Nilai header `Access-Control-Allow-Origin`. |
| `X_AUTO_SYNC_ENDPOINTS` | `false` | Jika `true`, saat menemui `STALE_QUERY_ID` (HTTP 400/404 GraphQL) client otomatis melakukan self-sync sekali langsung dari bundle `x.com` / `abs.twimg.com` lalu retry. |
| `X_MIN_REQUEST_INTERVAL_MS` | `0` | Jeda minimal (ms) antar request berurutan pada akun yang sama. |
| `X_JITTER_MS` | `0` | Jitter acak tambahan (`0..jitterMs`) di atas `X_MIN_REQUEST_INTERVAL_MS`. |
| `X_RETRY_BASE_DELAY_MS` | `400` | Base delay exponential backoff (ms) sebelum retry error anti-bot `344`. |

### Dukungan Proxy & Pluggable Hooks
- **Di Bun**: proxy `http://` dan `https://` (termasuk autentikasi `user:pass@host:port` / residential proxy) bekerja langsung per akun melalui opsi native `fetch`.
- **Untuk `socks5://` atau Node.js murni**: suntikkan custom `fetchImpl` (misalnya berbasis `undici` `ProxyAgent` / `socks-proxy-agent`) ke `new XClient({ fetchImpl })`.
- **Pluggable hooks** (opsional di `XClientOptions`):
  - `castleTokenProvider: ({ action, publishableKey }) => Promise<string | undefined>` — otomatis ditempelkan sebagai `castle_token` pada `changePassword`, `startChangeEmail`, `startChangePhone`, dan `onboarding.beginVerification`.
  - `xpffProvider: ({ method, path, guestId }) => Promise<string | undefined>` — otomatis mengirim header `x-xp-forwarded-for`.
  - `uiMetricsProvider: (jsInstUrl) => Promise<string | undefined>` — evaluasi `ui_metrics` saat `LoginJsInstrumentationSubtask`.

---

## Panduan Penggunaan TypeScript SDK

### 1. Public Read Tanpa Cookie (Guest GraphQL Langsung ke `api.x.com`)

```ts
import { XClient } from "./src/index.ts";

const guest = new XClient();
const tweet = await guest.tweets.getPublic("20");
console.log(tweet?.author.handle, tweet?.text);
```

### 2. Inisialisasi Authenticated Client, Multi-Account, Pacing & Cookie Rotation

```ts
import { XClient } from "./src/index.ts";

const client = new XClient({
  accounts: [
    {
      label: "main",
      authToken: process.env.X_AUTH_TOKEN!,
      ct0: process.env.X_CT0!,
      proxy: process.env.X_PROXY,
    },
  ],
  autoSyncEndpoints: true,
  minRequestIntervalMs: 1200,
  jitterMs: 800,
  retryBaseDelayMs: 500,
  // Opsional:
  // castleTokenProvider: async ({ action, publishableKey }) => myProvider(action, publishableKey),
  // xpffProvider: async ({ method, path, guestId }) => myXpff(method, path, guestId),
  // uiMetricsProvider: async (url) => myUiMetrics(url),
});

// Ekspor cookie terbaru setelah rotasi ct0 otomatis
const latestCookies = client.exportCookies("main");
console.log(latestCookies.ct0);
```

### 3. Auth, Login Manual + Konfirmasi Challenge & TOTP

```ts
// Generate kode 2FA RFC 6238 langsung
const otp = client.auth.generateTotp("BASE32SECRET...");

// Login manual (otomatis mengisi username, password, dan TOTP jika tersedia)
const res = await client.auth.login({
  username: "username_anda",
  password: "password_anda",
  totpSecret: "BASE32SECRET...",
  emailOrPhone: "email@domain.com",
  proxy: "http://user:pass@host:port",
  label: "main",
});

if (res.status === "challenge_required") {
  // Lanjutkan sesi jika X meminta kode verifikasi email/SMS/alternate ID
  const next = await client.auth.continueLogin({
    sessionId: res.sessionId,
    input: "123456",
  });
  console.log(next.status);
} else if (res.status === "captcha_required") {
  console.log("Selesaikan CAPTCHA di browser lalu impor cookie:", res.message);
} else {
  console.log("Login sukses:", res.user?.handle, res.registeredLabel);
}

// Import cookie langsung dari sesi browser
client.auth.importCookies({
  label: "browser-1",
  authToken: "...",
  ct0: "...",
  proxy: "http://user:pass@host:port",
});
```

### 4. Search (Pagination, TimeWindow, Streaming & Typeahead)

```ts
// Pencarian dengan rentang waktu (otomatis membungkus OR dalam kurung + filter lokal)
const res = await client.search.search("typescript OR bun", {
  product: "Latest", // "Top" | "Latest" | "Photos" | "Videos"
  count: 20,
  maxPages: 3,
  window: { since: "2026-12-01T00:00:00Z", until: "2026-12-26T00:00:00Z" },
});

// Streaming hasil pencarian besar
for await (const tweet of client.search.iterate("ai agent", { maxItems: 100 })) {
  console.log(tweet.id, tweet.author.handle, tweet.text);
}

// Cari akun & autocomplete
const users = await client.search.searchUsersPage("openai", 20);
const suggestions = await client.search.typeahead("bun");
```

### 5. Users, Tweets, Thread, Scheduled, Polls & Moderation

```ts
const user = await client.users.getByScreenName("jack");
if (user) {
  const timeline = await client.users.getTweetsPage(user.id, 20);
  const followers = await client.users.getFollowersPage(user.id, 20);
  console.log(timeline.items.length, followers.items.length);
}

// Post tweet biasa (otomatis CreateNoteTweet jika > 280 karakter)
const posted = await client.tweets.create({ text: "Halo dari x-unofficial-api!" });

// Reply, quote, like, retweet, bookmark, pin, delete
await client.tweets.reply(posted.id, "Ini balasan");
await client.tweets.quote(posted.id, "Ini quote tweet");
await client.tweets.like(posted.id);
await client.tweets.retweet(posted.id);
await client.tweets.bookmark(posted.id);

// Scheduled tweet
const schedId = await client.tweets.createScheduled({
  text: "Post terjadwal",
  executeAt: new Date(Date.now() + 3600_000).toISOString(),
});

// Buat & vote poll
const poll = await client.tweets.createPoll({
  text: "Favorit runtime JS?",
  choices: ["Bun", "Node.js", "Deno"],
  durationMinutes: 1440,
});
// votePoll mendukung choiceCount 2 | 3 | 4
// await client.tweets.votePoll({ tweetId: poll.id, cardUri: "card://...", choiceIndex: 1, choiceCount: 3 });

// Sembunyikan / tampilkan balasan
await client.tweets.hideReply("123456789");
await client.tweets.unhideReply("123456789");
```

### 6. Media Upload (Chunked + Status Polling + Alt Text)

```ts
const bytes = new Uint8Array(await Bun.file("./video.mp4").arrayBuffer());
const uploaded = await client.media.upload(bytes, {
  mimeType: "video/mp4",
  altText: "Deskripsi aksesibilitas",
});
await client.tweets.create({
  text: "Upload video via chunked API",
  mediaIds: [uploaded.mediaId],
});
```

### 7. Timelines, Bookmark Folders, Lists, Discovery & DM

```ts
const home = await client.timelines.getHomeLatestPage(20);
const folder = await client.timelines.createBookmarkFolder("Baca Nanti");
if (folder) {
  await client.timelines.addTweetToBookmarkFolder(folder.id, "20");
}

const list = await client.lists.create({ name: "Tech News", isPrivate: false });
const trends = await client.discovery.getTrends();
const notifications = await client.discovery.getNotifications({ tab: "mentions", count: 20 });
const space = await client.discovery.getAudioSpace("1YqJD...");

const inbox = await client.dm.getInbox();
await client.dm.send({ recipientId: "123456", text: "Halo lewat DM!" });
```

### 8. Manajemen Akun, Profil, Email, Phone, Password & 2FA

```ts
// Profil & gambar
await client.account.updateProfile({
  name: "Nama Baru",
  description: "Bio baru",
  location: "Jakarta",
  url: "https://example.com",
});
await client.account.updateAvatar(new Uint8Array(/* bytes */), "image/png");
await client.account.updateBanner(new Uint8Array(/* bytes */), "image/png");

// Pengaturan, username & password
const settings = await client.account.getSettings();
await client.account.updateSettings({ lang: "id", protected: false });
await client.account.changeUsername("handle_baru");
await client.account.changePassword({
  currentPassword: "password_lama",
  newPassword: "password_baru",
  // castleToken: "..." (opsional jika tidak pakai castleTokenProvider)
});

// Ganti email (2 tahap: mulai -> konfirmasi kode)
const emailFlow = await client.account.startChangeEmail({
  password: "password_saat_ini",
  newEmail: "baru@example.com",
});
if (emailFlow.status === "challenge_required") {
  await client.account.confirmChangeEmail({ sessionId: emailFlow.sessionId, code: "123456" });
}

// Ganti nomor telepon (2 tahap: mulai -> konfirmasi SMS/voice)
const phoneFlow = await client.account.startChangePhone({
  password: "password_saat_ini",
  phoneNumber: "+6281234567890",
  countryCode: "ID",
});
if (phoneFlow.status === "challenge_required") {
  await client.account.confirmChangePhone({ sessionId: phoneFlow.sessionId, code: "654321" });
}

// 2FA, backup code, muted keywords & follow requests
const twoFa = await client.account.getTwoFactorSettings();
const backup = await client.account.getBackupCode();
await client.account.addMutedKeyword({ keyword: "spoiler" });
const requests = await client.account.getIncomingFollowRequests();
```

### 9. Self-Sync GraphQL `queryId` Langsung dari X

```ts
const sync = await client.syncEndpoints(true);
console.log(sync); // { updatedOps, updatedFeatures, source: "x_bundle", scannedBundles, syncedAt }
```

---

## Referensi Lengkap HTTP REST API

Seluruh response menggunakan format seragam:
- **Sukses**: `{ "ok": true, "data": ... }`
- **Error**: `{ "ok": false, "error": { "code": "...", "message": "...", "httpStatus"?: 429, "retryAfterMs"?: ..., "fieldErrors"?: { ... } } }`

Spesifikasi OpenAPI 3.1 penuh tersedia di `GET /openapi.json`.

### System
| Method | Path | Deskripsi |
| --- | --- | --- |
| `GET` | `/health` | Status server, jumlah akun aktif, jumlah operasi (publik) |
| `GET` | `/openapi.json` | Dokumen OpenAPI 3.1 (publik) |
| `GET` | `/api/system/rate-limits` | Snapshot header rate limit terakhir |
| `GET` | `/api/system/accounts` | Status runtime pool akun |
| `POST` | `/api/system/sync-endpoints` | Self-sync GraphQL `queryId` dari bundle `x.com` / `abs.twimg.com` |

### Auth & Onboarding
| Method | Path | Deskripsi |
| --- | --- | --- |
| `POST` | `/api/auth/login` | Login manual (`username`, `password`, opsional `totpSecret`, `emailOrPhone`, `proxy`, `label`) |
| `POST` | `/api/auth/login/confirm` | Submit kode konfirmasi / 2FA / alternate ID untuk sesi login yang pause |
| `POST` | `/api/auth/cookies` | Import cookie browser (`authToken`, `ct0`, opsional `proxy`, `label`, `userId`) |
| `GET` | `/api/auth/accounts/:label/cookies` | Ekspor cookie terbaru (termasuk `ct0` hasil rotasi) |
| `DELETE` | `/api/auth/accounts/:label` | Hapus akun dari pool |
| `POST` | `/api/auth/logout` | Logout sesi aktif |
| `POST` | `/api/auth/totp` | Generate kode TOTP 6 digit dari Base32 `secret` |
| `POST` | `/api/onboarding/start` | Mulai flow OCF mentah |
| `POST` | `/api/onboarding/submit` | Submit `subtaskInputs` ke sesi OCF |

### Account, Profile, Email, Phone, Password, 2FA & Security
| Method | Path | Deskripsi |
| --- | --- | --- |
| `POST` | `/api/account/profile` | Update `name`, `bio`/`description`, `location`, `url`, `birthdate` |
| `POST` | `/api/account/profile/avatar` | Upload/update foto profil (multipart atau base64 JSON) |
| `POST` | `/api/account/profile/banner` | Upload/update banner profil (multipart atau base64 JSON) |
| `DELETE` | `/api/account/profile/banner` | Hapus banner profil |
| `GET` | `/api/account/settings` | Ambil pengaturan akun |
| `POST` | `/api/account/settings` | Update pengaturan akun (allowlist & validasi tipe ketat) |
| `POST` | `/api/account/username` | Ganti username (`screen_name`) |
| `GET` | `/api/account/username/check?username=...` | Cek ketersediaan username |
| `POST` | `/api/account/password/verify` | Verifikasi password saat ini |
| `POST` | `/api/account/password/change` | Ganti password (opsional `castleToken`) |
| `POST` | `/api/account/password/strength` | Cek kekuatan password |
| `GET` | `/api/account/email-phone` | Ambil daftar email (termasuk pending) dan nomor telepon |
| `GET` | `/api/account/email/check?email=...` | Cek ketersediaan email |
| `POST` | `/api/account/email/resend` | Kirim ulang email konfirmasi |
| `POST` | `/api/account/email/change` | Mulai ganti/tambah email (opsional `castleToken`) |
| `POST` | `/api/account/email/confirm` | Konfirmasi ganti email dengan kode verifikasi |
| `GET` | `/api/account/phone/check?phone=...&countryCode=...` | Cek ketersediaan nomor telepon |
| `POST` | `/api/account/phone/change` | Mulai ganti/tambah nomor telepon (opsional `castleToken`) |
| `POST` | `/api/account/phone/confirm` | Konfirmasi ganti nomor telepon dengan kode SMS/voice |
| `DELETE` | `/api/account/phone` | Hapus nomor telepon |
| `GET` / `POST` | `/api/account/email-notifications` | Lihat / update pengaturan notifikasi email |
| `GET` | `/api/account/2fa` | Ambil pengaturan 2FA |
| `POST` | `/api/account/2fa/enroll` | Mulai aktivasi TOTP 2FA |
| `POST` | `/api/account/2fa/enroll/confirm` | Konfirmasi aktivasi TOTP 2FA |
| `POST` | `/api/account/2fa/unenroll` | Mulai nonaktifkan metode 2FA |
| `DELETE` | `/api/account/2fa/method` | Hapus metode 2FA berdasarkan `methodId` |
| `GET` / `POST` | `/api/account/2fa/backup-code` | Lihat / regenerate backup code 2FA |
| `POST` | `/api/account/2fa/temp-password` | Generate temporary app password |
| `GET` / `DELETE` | `/api/account/oauth-apps` | Daftar / cabut aplikasi OAuth terhubung |
| `POST` | `/api/account/sessions/revoke` | Cabut semua sesi aktif lain |
| `GET` | `/api/account/data` | Ringkasan data akun |
| `POST` | `/api/account/deactivate` | Nonaktifkan akun (wajib `password`) |
| `GET` | `/api/account/muted` / `/api/account/blocked` | Daftar akun yang di-mute / di-block |
| `GET` / `POST` / `DELETE` | `/api/account/muted-keywords` | List / tambah / hapus kata kunci yang di-mute |
| `POST` | `/api/account/muted-keywords/:id` | Update kata kunci yang di-mute |
| `GET` | `/api/account/follow-requests` | Daftar permintaan follow masuk |
| `POST` | `/api/account/follow-requests/:userId/{accept,deny,cancel}` | Terima / tolak / batalkan follow request |
| `DELETE` | `/api/account/followers/:userId` | Soft-remove follower |

### Search & Users
| Method | Path | Deskripsi |
| --- | --- | --- |
| `GET` | `/api/search?q=...&product=Latest&count=20&maxPages=1&since=...&until=...&cursor=...` | Pencarian tweet |
| `GET` | `/api/search/users?q=...&count=20&cursor=...` | Pencarian akun |
| `GET` | `/api/search/typeahead?q=...` | Autocomplete pencarian |
| `GET` | `/api/me` | Profil akun yang sedang login |
| `GET` | `/api/users/by-username/:username` | Lookup user berdasarkan handle |
| `GET` | `/api/users/batch?ids=1,2,3` | Lookup banyak user sekaligus |
| `GET` | `/api/users/:id` | Lookup user berdasarkan ID numerik |
| `GET` | `/api/users/:id/{tweets,replies,media,likes,highlights,followers,following,verified-followers,followers-you-know}` | Timeline & relasi user |
| `GET` | `/api/users/:id/lists/{owned,memberships}` | Lists yang dimiliki / diikuti user |
| `POST` / `DELETE` | `/api/users/:id/{follow,mute,block}` | Follow/unfollow, mute/unmute, block/unblock |

### Tweets, Scheduled, Polls & Reply Moderation
| Method | Path | Deskripsi |
| --- | --- | --- |
| `GET` | `/api/tweets/:id/public` | Baca tweet publik tanpa cookie (Guest GraphQL `api.x.com`) |
| `GET` | `/api/tweets/batch?ids=1,2,3` | Ambil banyak tweet sekaligus |
| `GET` | `/api/tweets/:id` | Detail tweet |
| `GET` | `/api/tweets/:id/{thread,replies,favoriters,retweeters,hidden-replies}` | Thread, balasan, likers, retweeters, hidden replies |
| `POST` | `/api/tweets` | Buat tweet (teks, note tweet > 280 karakter, atau media-only) |
| `POST` | `/api/tweets/:id/{reply,quote}` | Reply / quote tweet |
| `DELETE` | `/api/tweets/:id` | Hapus tweet |
| `POST` / `DELETE` | `/api/tweets/:id/{like,retweet,bookmark,pin,hide-reply}` | Interaksi & moderasi tweet |
| `GET` / `POST` | `/api/tweets/scheduled` | List / buat tweet terjadwal |
| `POST` / `DELETE` | `/api/tweets/scheduled/:id` | Edit / hapus tweet terjadwal |
| `POST` | `/api/tweets/poll` | Buat tweet polling |
| `POST` | `/api/tweets/:id/poll/vote` | Vote polling (`choiceIndex`, opsional `choiceCount`, `cardName`) |

### Timelines, Bookmark Folders, Lists, Discovery, DM & Media
| Method | Path | Deskripsi |
| --- | --- | --- |
| `GET` | `/api/timelines/home` / `/api/timelines/home/latest` | Timeline Home For You / Following |
| `GET` | `/api/bookmarks` / `/api/bookmarks/search?q=...` | Daftar & pencarian bookmark |
| `GET` / `POST` | `/api/bookmarks/folders` | List / buat folder bookmark |
| `POST` / `DELETE` | `/api/bookmarks/folders/:id` | Edit / hapus folder bookmark |
| `GET` / `POST` | `/api/bookmarks/folders/:id/tweets` | List / tambah tweet ke folder bookmark |
| `DELETE` | `/api/bookmarks/folders/:id/tweets/:tweetId` | Hapus tweet dari folder bookmark |
| `GET` | `/api/lists/mine` / `/api/lists/by-slug/:username/:slug` | List milik sendiri / lookup berdasarkan slug |
| `POST` | `/api/lists` | Buat list baru |
| `GET` / `DELETE` | `/api/lists/:id` | Detail / hapus list |
| `GET` | `/api/lists/:id/{tweets,members,subscribers}` | Tweets, anggota, subscriber list |
| `POST` | `/api/lists/:id/members` / `DELETE /api/lists/:id/members/:userId` | Tambah / hapus anggota list |
| `POST` | `/api/lists/:id/mute` | Mute list |
| `POST` / `DELETE` | `/api/lists/:id/banner` | Set / hapus banner list |
| `GET` | `/api/explore` / `/api/trends` / `/api/trends/locations` | Explore, trending topics, lokasi WOEID |
| `GET` | `/api/geo/places?q=...` | Pencarian lokasi geo X |
| `GET` | `/api/timelines/generic/:timelineId` | Timeline URT generik |
| `GET` | `/api/notifications?tab=all\|mentions\|verified\|graphql` | Notifikasi |
| `GET` | `/api/communities/:id` / `/api/communities/:id/tweets` | Metadata & timeline komunitas |
| `GET` | `/api/spaces/:id` | Detail Audio Space |
| `GET` | `/api/dm/inbox` / `/api/dm/conversations/:id` | Inbox & isi percakapan DM |
| `POST` | `/api/dm/send` / `/api/dm/search` | Kirim & cari DM |
| `POST` | `/api/dm/conversations/:id/read` / `DELETE /api/dm/conversations/:id` | Tandai dibaca / hapus percakapan |
| `POST` | `/api/dm/messages/:id/edit` | Edit pesan DM |
| `GET` | `/api/dm/permissions?recipientIds=1,2` | Cek izin DM |
| `POST` | `/api/media/upload` | Upload gambar/GIF/video (`multipart/form-data` field `file` atau JSON `{ base64, mimeType, category?, altText? }`) |

### Contoh `curl`

```bash
# Public tweet tanpa cookie
curl http://127.0.0.1:3000/api/tweets/20/public

# Import cookie browser saat runtime
curl -X POST http://127.0.0.1:3000/api/auth/cookies \
  -H "content-type: application/json" \
  -H "x-api-key: $API_KEY" \
  -d '{"label":"main","authToken":"<HEX>","ct0":"<HEX>","proxy":"http://user:pass@host:port"}'

# Search dengan time window
curl -H "x-api-key: $API_KEY" \
  "http://127.0.0.1:3000/api/search?q=openai&product=Latest&count=20&since=2026-12-01T00:00:00Z"

# Posting tweet
curl -X POST http://127.0.0.1:3000/api/tweets \
  -H "content-type: application/json" \
  -H "authorization: Bearer $API_KEY" \
  -d '{"text":"Hello from REST API"}'
```

---

## Taksonomi Error (`XApiErrorCode`)

| Error Code | HTTP Status | Penyebab Umum |
| --- | --- | --- |
| `INVALID_INPUT` | `400` | Validasi parameter/body gagal |
| `AUTH_INVALID` | `401` | Cookie `auth_token`/`ct0` invalid/expired atau `API_KEY` salah |
| `CHALLENGE_REQUIRED` | `403` | Akun dikunci/ditangguhkan X (kode `326` / `64`) |
| `CAPTCHA_REQUIRED` | `403` | X meminta Arkose/CAPTCHA (kode `315` atau subtask CAPTCHA) |
| `FORBIDDEN` | `403` | Akses ditolak, Cloudflare WAF, flow code `366`, atau `castle_token` ditolak (`498`) |
| `NOT_FOUND` | `404` | Entity atau route tidak ditemukan |
| `RATE_LIMITED` | `429` | Rate limit (`429`/`88`) atau anti-bot (`344`) — menyertakan header `Retry-After` |
| `STALE_QUERY_ID` | `502` | `queryId` GraphQL X berubah (jalankan `syncEndpoints()` atau aktifkan `X_AUTO_SYNC_ENDPOINTS=true`) |
| `UPSTREAM_5XX` / `PARSE_ERROR` / `NETWORK_ERROR` / `MEDIA_UPLOAD_FAILED` | `502` | Error upstream X, perubahan struktur respons, jaringan, atau gagal transcoding media |
| `TIMEOUT` | `504` | Melewati `timeoutMs` |

---

## Catatan Keamanan, Anti-Deteksi & Batasan

- **Tidak ada bypass WAF / CAPTCHA / Castle**: project ini **tidak** menyertakan solver CAPTCHA, bypass Cloudflare, maupun generator token Castle palsu. Pada aksi sensitif yang dilindungi (login awal dari raw HTTP, ganti email/telepon, ganti password), X dapat memblokir request non-browser dengan **Cloudflare WAF (403)**, **code `366`**, atau **Castle error `498`**. Untuk penggunaan stabil, login di browser asli lalu impor cookie `auth_token` + `ct0` via `.env` atau `POST /api/auth/cookies` (atau suntikkan provider yang sah lewat hook `castleTokenProvider` / `xpffProvider` / `uiMetricsProvider` / custom `fetchImpl`).
- **TLS Fingerprint**: `fetch` bawaan Bun/Node memiliki fingerprint TLS non-browser; gunakan proxy residential yang bersih dan pacing/jitter (`X_MIN_REQUEST_INTERVAL_MS`, `X_JITTER_MS`) untuk meminimalkan risiko rate-limit atau lock akun.
- **Jangan pernah commit `.env` atau kredensial asli**: `.gitignore` sudah mengecualikan `.env` dan `.env.*` (kecuali `.env.example`).
- **Disclaimer**: Library ini menggunakan endpoint web internal X yang tidak terdokumentasi dan dapat berubah sewaktu-waktu. Gunakan secara bertanggung jawab sesuai risiko dan kebijakan akun masing-masing.
