# Band Bulletin

A member profile board for a university band club. Each member lists the instruments they play, with a skill level from 1 to 5, and two lists of artists: the ones they want to play and the ones they would also be happy to play. Anyone with the URL can browse and search the board without signing in. Only members signed in with a `keio.jp` Google account can edit, and each member can edit only their own profile.

The app runs entirely on Google Apps Script and Google Sheets, so hosting costs nothing. "Band Bulletin" is an internal name only: the app's screens never show it, and the browser tab reads 部員一覧.

## Status

- Live: deployment version 21 (2026-12-18). Phases 0–4 are done: sign-in, profile storage, the profile editor, the board, listing resets, and the change log.
- Next: Phase 5, testing with members and the release.

## Architecture

```
Browser (page served by HtmlService)
 ├─ google.script.run ────────────────▶ Apps Script web app (runs as the club account)
 │                                        ├─ Sheets API ─────▶ Profiles / Settings / Blacklist (board read)
 │                                        ├─ SpreadsheetApp ─▶ Profiles / Settings / Blacklist / Log
 │                                        ├─ CacheService ───▶ login state, sessions, rate-limit counters
 │                                        └─ UrlFetchApp ────▶ Google token endpoint
 └─ top-level navigation ─▶ Google sign-in ─(code, state)─▶ /exec (doGet)
```

This is a standalone Apps Script project; it is not bound to the Spreadsheet, which it opens by ID. The UI is a single page, and searching, filtering and sorting run in the browser.

### Stack

| Layer | Technology |
|---|---|
| Runtime | Google Apps Script, V8 runtime |
| Web app | `HtmlService`; runs as the deploying (club) account; access `ANYONE_ANONYMOUS` |
| Client–server calls | `google.script.run` with six `api_*` functions |
| UI | Plain JavaScript; Material Web 2.5.0 components bundled by esbuild into `src/MaterialWeb.html`; Roboto and Material Symbols from Google Fonts |
| Sign-in | Google OpenID Connect, authorization code flow with PKCE, completed on the server |
| Sessions | Random 64-hex-character tokens stored in `CacheService` for 2 hours; the page keeps its token in `sessionStorage` |
| Database | One private Google Spreadsheet. The board reads its three sheets with one Sheets API call (advanced service, v4) and falls back to `SpreadsheetApp`; everything else uses `SpreadsheetApp` |
| Tooling | clasp 3.3.0; Node.js 20 or later for tests (`node:test`, no dependencies) |

## Repository layout

```
src/                    Apps Script sources (clasp rootDir)
  appsscript.json       Manifest: time zone, OAuth scopes, web app settings, the Sheets advanced service
  Main.js               doGet: renders the page (with the board embedded) and validates the OAuth callback parameters
  Auth.js               Sign-in, ID token claim checks, sessions
  Profile.js            The member's own profile: read, validate, save
  Board.js              Public board: listing rules and the allowlist of public fields
  Reset.js              Annual and extra resets (the listing start)
  Settings.js           Settings sheet: defaults and parsing
  Blacklist.js          Blacklist sheet: hide members by address
  Log.js                Log sheet: one row for each save that changes something
  Store.js              Sheet I/O: columns by header name, strings written as text, the one-call Sheets API read
  Config.js             Limits, constants, Script Properties access
  Util.js               Response envelope, script lock, rate limits, encoding helpers
  Index.html            The single-page UI
  MaterialWeb.html      Generated Material Web bundle; do not edit
tools/                  Builds MaterialWeb.html (not deployed)
test/                   Node tests against a mock of the Apps Script services
docs/
  admin.md              Operations guide for administrators (Japanese)
  setup.md              First-time setup (Japanese)
  decisions.md          Architecture decision records ADR-001 to ADR-012 (Japanese)
  phase0-checklist.md   Phase 0 sign-in experiments (Japanese)
THREAT-MODEL.md         Threat model used by the security audits
```

## Server API

These are the only functions the page can call (ADR-003). Every other function name ends in `_`, which keeps it out of reach of `google.script.run`. `PUBLIC_FUNCTIONS` in `test/web.test.js` pins this list, so adding or removing one fails the tests.

| Function | Auth | Purpose |
|---|---|---|
| `doGet(e)` | none | Returns the page. On a plain visit, embeds the board (the same data as `api_getBoard`) so the page needs no second round trip; it leaves the board out when the read fails or when the listing start must be written, and the page then calls `api_getBoard` (ADR-013). On the OAuth redirect, passes the shape-checked `code`, `state` and `error` to the page. Never writes data and never exchanges the code. |
| `api_getBoard()` | none | Listed profiles (public fields only), skill-level labels, main instruments |
| `api_beginLogin()` | none | Creates the state, nonce, PKCE verifier and browser binding value; returns the Google authorization URL |
| `api_completeLogin(code, state, binding)` | none | Consumes the state, exchanges the code, checks the ID token, issues a session |
| `api_logout(token)` | none | Deletes the session |
| `api_getMyProfile(token)` | session | Own profile, artist suggestions taken from other listed members, current listing start |
| `api_saveMyProfile(token, input, expectedRevision, listingStart)` | session | Validates and saves the caller's own profile |

Each `api_*` function returns `{ ok: true, data }` or `{ ok: false, error: { code, message, detail } }`. `message` is Japanese text for the user. The codes are:

`BAD_REQUEST`, `VALIDATION`, `UNAUTHENTICATED`, `STATE_INVALID`, `TOKEN_EXCHANGE_FAILED`, `TOKEN_INVALID`, `ACCOUNT_REJECTED`, `CONFLICT`, `RESET`, `BUSY`, `RATE_LIMIT`, `CONFIG`, `INTERNAL`.

An unexpected exception is written to the execution log and returned as `INTERNAL`, with no details.

## Authentication

1. `api_beginLogin` stores the nonce, the PKCE verifier and a SHA-256 hash of the binding value in `CacheService`, keyed by the state, for 10 minutes. It returns an authorization URL with `scope=openid email`, `prompt=select_account` and `code_challenge_method=S256`. The URL also carries `hd`, which only filters Google's account chooser. The page stores the binding value in `sessionStorage`, and the user follows a `target="_top"` link to Google.
2. Google redirects to `WEBAPP_URL?code=…&state=…`. `doGet` checks the shape of the parameters and passes them to the page.
3. The page calls `api_completeLogin`.
   - The server deletes the state only when the binding hash matches. This makes the state single-use, and the deletion runs under the script lock.
   - It exchanges the code at the token endpoint, sending the client secret and the PKCE verifier.
   - It checks the ID token claims: `iss`, `aud` (single audience), `azp`, `exp` and `iat` (60 s clock skew), `nonce`, `sub`, `email_verified`, and `hd` against `ALLOWED_DOMAINS`.
4. The session holds `sub`, `email` and `hd` in `CacheService` for 2 hours. If its domain is removed from `ALLOWED_DOMAINS`, the session stops working before it expires.

The ID token's signature is not verified. The token comes directly from Google's token endpoint over TLS, in a request authenticated with the client secret (OpenID Connect Core 1.0 §3.1.3.7, item 6). Do not use this check for a token received any other way. ADR-001 gives the rationale and the alternatives that were rejected.

Functions that need a session get the user only from `requireSessionUser_(token)`. No ID or address sent by the client decides whose row is read or written.

## Data model

The app creates any missing sheet on the first save. It finds columns by header name, so administrators may reorder columns or add their own. Every string is written with a leading `'`, so Sheets never reads a value as a formula, number or date (ADR-005).

### `Profiles`: one row per member

| Column | Stored as | Public | Notes |
|---|---|---|---|
| `UserId` | string | no | Google `sub`; the row key |
| `Email` | string | no | Address at the last save |
| `Nickname` | string | yes | 1–20 characters |
| `EnrollmentYear` | number or empty | yes | From 2000 to next year |
| `Instruments` | JSON `[{ "name", "level" }]` | yes | Up to 10; level 1–5; names up to 20 characters |
| `WantedArtists` | JSON `string[]` | yes | Up to 30 names, each up to 50 characters |
| `AcceptableArtists` | JSON `string[]` | yes | Same as above |
| `Published` | boolean | no | The member's own switch |
| `CreatedAt`, `UpdatedAt` | ISO 8601 string in JST | no | |
| `ConfirmedAt` | ISO 8601 string in JST | date only | Time of the last save with `Published` on; used for resets and board order |
| `Revision` | integer | no | Optimistic concurrency; a new row starts at its creation time in ms |
| `HiddenByAdmin` | boolean | no | Set only by administrators |

A profile is listed when it is published, has a nickname, is not hidden (`HiddenByAdmin` or `Blacklist`), and was confirmed at or after the listing start. If two rows have the same `UserId`, only the first counts. The board is sorted by `ConfirmedAt`, newest first. `api_getBoard` builds each entry from an explicit allowlist (`publicProfileView_`).

### `Settings`: rows of `項目`, `値`, `説明`

| Key | Default | Meaning |
|---|---|---|
| `年次リセット` | `有効` | `無効` turns off the annual reset |
| `年次リセット日` | `04-01` | Month and day of the annual reset, at 00:00 JST |
| `追加リセット日時` | empty | An extra reset, as `YYYY-MM-DD HH:MM` in JST; repeat the key for more |
| `掲載開始日時` | empty | Written by the app: the latest reset that has taken effect |
| `Lv.1` to `Lv.5` | labels | Skill-level descriptions shown in the UI |

The app adds default rows only for missing keys and never overwrites a value an administrator set.

### `Blacklist`: rows of `メールアドレス`, `メモ`

A profile whose `Email` appears here is never listed, whatever its own flags say. Matching uses NFKC, lowercase, and trimmed whitespace (ADR-009).

### `Log`: rows of `日時`, `メールアドレス`, `ニックネーム`, `操作`, `内容`

The app adds one row for each save that changes something. The `操作` column is one of `登録`, `編集`, `公開`, `非公開` or `再掲載`, and `内容` holds a compact diff. The app never reads this sheet. If the row cannot be written, the save still succeeds and the error goes to the execution log (ADR-012).

## Listing resets

The app uses no time-based triggers. Every read computes the listing start as the latest of these:

- the stored `掲載開始日時`, unless it is in the future;
- the most recent annual reset date, counting only years from `ANNUAL_RESET_FIRST_YEAR_` (2028) on;
- every extra reset whose time has passed.

Profiles confirmed before the listing start drop off the board; their data is kept. When the computed value is later than the stored one, the app writes it back. A read only tries briefly for the lock to do this; a save does it inside its own lock. Once written, later edits to the reset settings cannot bring old profiles back.

A member whose profile has dropped off sees a notice in the editor and can re-list it by saving with `Published` on. A published save whose `listingStart` differs from the current value returns `RESET`, so a page opened before a reset cannot re-list the profile without showing that notice first. See ADR-011.

## Integrity and limits

- **Lock**: saves and state consumption run under the script lock (`LockService`, `tryLock` for 10 s), and fail with `BUSY` if they cannot get it. A save flushes its writes before it releases the lock.
- **Optimistic concurrency**: a save sends the `Revision` it loaded and fails with `CONFLICT` if the row has changed since.
- **Last check before writing**: just before writing, the save re-reads the headers and the row's `UserId`, and fails with `BUSY` if either has moved. A very short race remains and is accepted (ADR-005).
- **Ambiguous sheets fail closed**: a duplicated header, or a missing required header (such as `UserId` or `Email`) on a sheet with data, causes a `CONFIG` error instead of possibly returning private values.
- **Input**: the server validates every field. Text is normalized to NFC and runs of whitespace are collapsed. Control characters and bidirectional formatting characters are rejected. Lengths count code points. Duplicates are compared after NFKC and lowercasing.
- **Rate limits** (fixed 10-minute windows in `CacheService`): 20 saves per user; 300 sign-in starts and 60 code exchanges across the whole script.
- **Board read**: one `Sheets.Spreadsheets.Values.batchGet` call for `Profiles`, `Settings` and `Blacklist` (`UNFORMATTED_VALUE`, with dates as their displayed strings), shaped like the `SpreadsheetApp` read. The Sheets API allows 60 read requests per minute per user, and every call counts against the club account. When the call fails (over the quota, a missing sheet, a service error), the board is read with `SpreadsheetApp` instead, which is slower but gives the same result (ADR-013).

## Configuration

Script Properties (Apps Script editor → Project Settings):

| Property | Required | Description |
|---|---|---|
| `OAUTH_CLIENT_ID` | yes | OAuth client of the type "Web application" |
| `OAUTH_CLIENT_SECRET` | yes | Its secret. Stored only here: never in the code, the repository or the Spreadsheet |
| `WEBAPP_URL` | yes | The canonical `/exec` URL; must exactly match the registered redirect URI |
| `SPREADSHEET_ID` | yes | The database Spreadsheet |
| `ALLOWED_DOMAINS` | no | Comma-separated `hd` values; default `keio.jp` |

If a required property is missing, the API returns `CONFIG` and the execution log names the missing property, never its value. Limits and other constants, including `ANNUAL_RESET_FIRST_YEAR_`, are in `src/Config.js`.

## Development

```sh
npm test                          # all tests; no npm install needed
npm install                       # dev dependencies, only for the bundle below
npm run build:material            # tools/material-web.entry.js -> src/MaterialWeb.html
node test/preview.js <out.html>   # UI preview with a fake server; open it via a local HTTP server
```

- `test/gas-harness.js` loads the files in `src/` with mocks of `SpreadsheetApp`, `CacheService`, `LockService`, `PropertiesService`, `UrlFetchApp`, `HtmlService` and `Utilities`. The tests do not replace checking on the real deployment.
- `test/client.test.js` extracts the `<script id="bb-core">` block from `Index.html` and checks that the browser applies the same limits, forbidden characters and comparison keys as the server.
- The preview starts on the board. Choose the editor scenario with the URL hash: `#new`, `#existing`, `#conflict`, `#expired`, `#hidden`, `#loggedout`, `#empty`, `#reset`, `#stale`. The header of `test/preview.js` describes each one.
- Rebuild `MaterialWeb.html` only to add components or change the version. `npm test` checks that the bundle matches the version in `package.json`.

## Deployment

The Apps Script project, Spreadsheet and Google Cloud project all belong to the club's Google account. clasp is signed in to that account as the named user `circle`; always pass `-u circle`.

```sh
clasp -u circle push
clasp -u circle update-deployment <deploymentId> -d "<summary>"
```

- Always update the existing deployment. `create-deployment` issues a new URL, which breaks the registered redirect URI, `WEBAPP_URL` and the URL members already have.
- To roll back, point the deployment at an earlier version: `clasp -u circle update-deployment <deploymentId> -V <version>`.
- For about a minute after a deployment, the previous version may still be served. This was observed, not documented.
- First-time setup (Cloud project, consent screen, OAuth client, Script Properties) is in [docs/setup.md](docs/setup.md).

### Versions

| Version | Date | Change |
|---|---|---|
| 5 | 2026-12-16 | Phase 1: profile storage and board API |
| 6 | 2026-12-16 | Phase 2: profile editor (Material Design 3) |
| 7 | 2026-12-17 | Phase 3: board (member list, by artist, member detail) |
| 8 | 2026-12-17 | The member's own artists removed from the suggestions |
| 9 | 2026-12-17 | `Blacklist` sheet; security audit fixes (ADR-009, ADR-010) |
| 10 | 2026-12-17 | Phase 4: annual and extra resets (ADR-011) |
| 11 | 2026-12-17 | `Log` sheet; fixes from the audit and independent reviews (ADR-012) |
| 12 | 2026-12-17 | Board filter: several instruments, matched by any or all (ADR-008) |
| 13 | 2026-12-17 | The page arrives with the board embedded, one round trip fewer (ADR-013) |
| 14, 15 | 2026-12-17 | Temporary measurement deployments for the Sheets API; deleted after use, never served to members (ADR-013) |
| 16 | 2026-12-17 | The board reads its three sheets with one Sheets API call, falling back to `SpreadsheetApp` (ADR-013) |
| 17 | 2026-12-17 | UI wording: 「アーティスト」 is now 「バンド」 (ADR-007) |
| 18 | 2026-12-18 | 「部員一覧で見る」 opens the full list instead of a search for your own nickname (ADR-008) |
| 19 | 2026-12-18 | Drag to reorder the bands within 「やりたい」 and 「興味あり」 in the editor (ADR-006) |
| 20 | 2026-12-18 | 「候補をすべて表示」 opens all band candidates in a dialog; comparisons ignore spaces and punctuation (ADR-005, ADR-008) |
| 21 | 2026-12-18 | The member list opens sorted by most recently updated (ADR-008) |

### Resources

None of these IDs is secret. Never write the client secret here.

| Resource | ID | URL |
|---|---|---|
| Member URL (Keio domain form) | Deployment `AKfycbyPINIQgZC4GNYgz_X_SIlwwKcz3OqqFB5c4xzJeIbMcVc-8N2BmmW0eLroEsFYhXZG` | https://script.google.com/a/macros/keio.jp/s/AKfycbyPINIQgZC4GNYgz_X_SIlwwKcz3OqqFB5c4xzJeIbMcVc-8N2BmmW0eLroEsFYhXZG/exec (add `?openExternalBrowser=1` when sharing on LINE; see ADR-001) |
| Canonical web app URL (redirect URI and `WEBAPP_URL`) | Same deployment | https://script.google.com/macros/s/AKfycbyPINIQgZC4GNYgz_X_SIlwwKcz3OqqFB5c4xzJeIbMcVc-8N2BmmW0eLroEsFYhXZG/exec |
| Apps Script project | scriptId `1ESLOv7PY0X-TovdSgAOHwK3OePi7Nma1uivs3llNFN5sHeGOb6DRmk2j` (also in `.clasp.json`) | https://script.google.com/d/1ESLOv7PY0X-TovdSgAOHwK3OePi7Nma1uivs3llNFN5sHeGOb6DRmk2j/edit |
| Execution log | — | https://script.google.com/home/projects/1ESLOv7PY0X-TovdSgAOHwK3OePi7Nma1uivs3llNFN5sHeGOb6DRmk2j/executions |
| Spreadsheet | `1BcH4RI4Aqd36imeUtiaAXL01QyZdIN93fRMUdIRucOU` | https://docs.google.com/spreadsheets/d/1BcH4RI4Aqd36imeUtiaAXL01QyZdIN93fRMUdIRucOU/edit |
| Google Cloud project (no organization) | Not recorded | https://console.cloud.google.com |
| OAuth consent screen and test users | — | https://console.cloud.google.com/auth/audience (with the project above selected) |
| OAuth client (Web application) | Client ID not recorded | https://console.cloud.google.com/auth/clients |
| Secrets | — | Apps Script editor → Project Settings → Script Properties |

- Only the canonical URL is registered, exactly as shown, both as the redirect URI and as `WEBAPP_URL`. The Keio-domain URL given to members is not registered.
- The Google Cloud console requires 2-step verification on the club account (docs/setup.md, step 5).

## Security

- The server takes the user only from its own session and finds the row by the session's `sub`. Hiding buttons in the UI is not access control.
- The `hd` claim of the ID token is checked on the server. The `hd` parameter in the sign-in URL only filters the account chooser.
- Sign-in uses PKCE (S256), a nonce, and a single-use state bound to the browser (RFC 9700, RFC 7636, OpenID Connect Core 1.0).
- The public board returns only allowlisted fields. Addresses, `sub`, timestamps other than the confirmation date, and profiles that are not listed never appear in it.
- Secrets live only in Script Properties. Tokens, authorization codes and the client secret are never logged.
- The Spreadsheet is private to the club account. It holds members' addresses and unpublished content, including in `Log`, so it must not be shared.
- Threat model: [THREAT-MODEL.md](THREAT-MODEL.md). Audit and review records: ADR-010, ADR-011 and ADR-012 in [docs/decisions.md](docs/decisions.md).
