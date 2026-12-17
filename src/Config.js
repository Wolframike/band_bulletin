/**
 * 設定値。
 *
 * 機密情報（OAuthクライアントシークレット等）はコードに書かず、Script Properties に置く。
 * 設定方法は docs/setup.md を参照。
 *
 * Script Properties:
 *   OAUTH_CLIENT_ID      Google Cloud で作成した OAuth クライアントID
 *   OAUTH_CLIENT_SECRET  同クライアントシークレット（機密）
 *   WEBAPP_URL           デプロイ済みWebアプリの /exec URL（= OAuth リダイレクトURI）
 *   SPREADSHEET_ID       データベースとして使う Spreadsheet のID
 *   ALLOWED_DOMAINS      （任意）許可する Workspace ドメイン。カンマ区切り。既定: keio.jp
 */

/**
 * ブラウザのタブに出す題名。外向きのサービス名は設けない方針なので、最初に開く画面の名前にする。
 * 題名はページを作るときにサーバーが決め、画面（iframe）の中からは変えられないので、画面ごとには変わらない（ADR-008）。
 * 「Band Bulletin」は内部（コード・資料）での呼び名で、利用者に見える所には出さない（docs/decisions.md ADR-007）。
 */
const APP_TITLE_ = '部員一覧';

const GOOGLE_AUTH_ENDPOINT_ = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT_ = 'https://oauth2.googleapis.com/token';
const GOOGLE_ISSUERS_ = ['https://accounts.google.com', 'accounts.google.com'];
const OAUTH_SCOPE_ = 'openid email';

const DEFAULT_ALLOWED_DOMAINS_ = 'keio.jp';

/** ログイン開始から完了までの猶予（秒）。 */
const LOGIN_STATE_TTL_SEC_ = 10 * 60;
/** 認証セッションの有効期限（秒）。CacheService の上限は 21600 秒。 */
const SESSION_TTL_SEC_ = 2 * 60 * 60;
/** IDトークンの iat/exp 判定で許容する時計のずれ（秒）。 */
const CLOCK_SKEW_SEC_ = 60;

/**
 * ログインのレート制限（スクリプト全体、10分ごとの固定枠）。
 *
 * LOGIN_EXCHANGE_RATE_LIMIT_: Google のトークンエンドポイントへの通信（UrlFetch）の回数。
 *   60回/10分 = 最大 8,640回/日。UrlFetch の上限（一般アカウントで 20,000回/日）はアカウント単位で、
 *   同じ運営アカウントで動く他のスクリプト（既存の LINE ボット等）と共有する。
 * LOGIN_BEGIN_RATE_LIMIT_: ログイン準備（state の発行）の回数。「Googleでログイン」が押されるたびに1回使う。
 *   UrlFetch は使わない。CacheService の項目数上限（1,000）を圧迫しないための上限。
 *
 * 匿名の呼び出し元は区別できないため、意図的に枠を使い切られると一時的にログインできなくなる
 * （閲覧とデータの完全性には影響しない。docs/decisions.md ADR-001 参照）。
 */
const LOGIN_EXCHANGE_RATE_LIMIT_ = 60;
const LOGIN_BEGIN_RATE_LIMIT_ = 300;
const LOGIN_RATE_WINDOW_SEC_ = 10 * 60;

const LOCK_TIMEOUT_MS_ = 10000;

/**
 * 年次リセットを始める年。これより前の年の年次リセットは行わない（src/Reset.js）。
 * 公開が2026年12月なので、2027年4月1日は行わず、2028年4月1日から毎年行う（運営の判断、2026-12-17。docs/decisions.md ADR-011）。
 * 追加リセットには関係しない。
 */
const ANNUAL_RESET_FIRST_YEAR_ = 2028;

/**
 * プロフィールの入力の上限（サーバー側で検証する。docs/decisions.md ADR-005）。
 * 文字数は Unicode のコードポイント単位で数える。
 */
const NICKNAME_MAX_LEN_ = 20;
const INSTRUMENT_NAME_MAX_LEN_ = 20;
const INSTRUMENTS_MAX_ = 10;
const ARTIST_NAME_MAX_LEN_ = 50;
const ARTISTS_PER_LIST_MAX_ = 30;
const LEVEL_MIN_ = 1;
const LEVEL_MAX_ = 5;
const ENROLLMENT_YEAR_MIN_ = 2000;

/** 主要な楽器（画面で選択肢として出す）。これ以外の楽器も名前を入力して登録できる。 */
const MAIN_INSTRUMENTS_ = ['ボーカル', 'ギター', 'ベース', 'ドラム', 'キーボード'];

/** プロフィール保存のレート制限（利用者ごと、10分ごとの固定枠）。 */
const SAVE_RATE_LIMIT_ = 20;
const SAVE_RATE_WINDOW_SEC_ = 10 * 60;

function getProp_(key) {
  return PropertiesService.getScriptProperties().getProperty(key);
}

/** OAuth の設定一式。未設定なら CONFIG エラー（値そのものは返さない）。 */
function getOAuthConfig_() {
  const clientId = getProp_('OAUTH_CLIENT_ID');
  const clientSecret = getProp_('OAUTH_CLIENT_SECRET');
  const redirectUri = getProp_('WEBAPP_URL');
  const missing = [];
  if (!clientId) missing.push('OAUTH_CLIENT_ID');
  if (!clientSecret) missing.push('OAUTH_CLIENT_SECRET');
  if (!redirectUri) missing.push('WEBAPP_URL');
  if (missing.length) {
    console.error('Missing Script Properties: ' + missing.join(', '));
    throw new AppError_('CONFIG', 'ログイン機能の設定が完了していません。管理者に連絡してください。');
  }
  return { clientId, clientSecret, redirectUri };
}

/** 許可する Workspace ドメイン（小文字）。空設定は既定値扱い（全拒否や全許可にはしない）。 */
function getAllowedDomains_() {
  const raw = getProp_('ALLOWED_DOMAINS') || DEFAULT_ALLOWED_DOMAINS_;
  const list = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
  return list.length ? list : [DEFAULT_ALLOWED_DOMAINS_];
}

function getSpreadsheet_() {
  return SpreadsheetApp.openById(spreadsheetId_());
}

/** データベースの Spreadsheet の ID。未設定なら CONFIG エラー。 */
function spreadsheetId_() {
  const id = getProp_('SPREADSHEET_ID');
  if (!id) {
    console.error('Missing Script Property: SPREADSHEET_ID');
    throw new AppError_('CONFIG', 'データベースの設定が完了していません。管理者に連絡してください。');
  }
  return id;
}
