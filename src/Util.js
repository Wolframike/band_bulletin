/**
 * 汎用ユーティリティ（サーバー側）。
 *
 * 規約: 名前が "_" で終わる関数は google.script.run から呼び出せない（GASの仕様）。
 * クライアントに公開する関数は api_ で始め、末尾に "_" を付けない。
 * 公開関数の一覧は test/surface.test.js で固定している。
 */

/** アプリケーションエラー。message は利用者に表示してよい文言のみを入れる。 */
class AppError_ extends Error {
  constructor(code, message, detail) {
    super(message);
    this.code = code;
    this.detail = detail || null;
  }
}

/**
 * 公開APIの共通ラッパー。例外をクライアント向けの {ok:false, error} に変換する。
 * 想定外の例外は内部情報を返さず、ログにのみ記録する。
 */
function apiCall_(fn) {
  try {
    return { ok: true, data: fn() };
  } catch (err) {
    if (err instanceof AppError_) {
      return { ok: false, error: { code: err.code, message: err.message, detail: err.detail } };
    }
    console.error('Unexpected error: ' + (err && err.stack ? err.stack : String(err)));
    return {
      ok: false,
      error: { code: 'INTERNAL', message: 'サーバーでエラーが発生しました。時間をおいて再度お試しください。', detail: null },
    };
  }
}

/**
 * 推測不可能な16進文字列（64文字）。
 * Utilities.getUuid() は java.util.UUID.randomUUID() 相当（公式リファレンス）で、
 * UUIDv4 1個あたり122bitの乱数を含む。2個連結して244bit。
 */
function randomHex_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
}

function isHex64_(s) {
  return typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
}

/** バイト列を base64url（パディングなし）に変換する。 */
function base64UrlEncode_(bytes) {
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '');
}

/** base64url 文字列（パディング有無どちらでも）を UTF-8 文字列に復号する。 */
function base64UrlDecodeToString_(s) {
  let t = String(s);
  while (t.length % 4 !== 0) t += '=';
  return Utilities.newBlob(Utilities.base64DecodeWebSafe(t)).getDataAsString('UTF-8');
}

/** ASCII文字列の SHA-256 を base64url で返す（PKCE の S256 と同じ計算）。 */
function sha256Base64Url_(asciiString) {
  const digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    asciiString,
    Utilities.Charset.US_ASCII
  );
  return base64UrlEncode_(digest);
}

/** オブジェクトを application/x-www-form-urlencoded 形式のクエリ文字列にする。 */
function toQueryString_(params) {
  return Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== null)
    .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(String(params[k])))
    .join('&');
}

/**
 * HTML の <script> 内に埋め込むための JSON。
 * "</script>" による脱出や U+2028/2029 による構文破壊を防ぐ。
 */
function jsonForScript_(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** スクリプトロックを取得して fn を実行する。取得できなければ BUSY。 */
function withScriptLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_TIMEOUT_MS_)) {
    throw new AppError_('BUSY', 'アクセスが集中しています。少し待ってから再度お試しください。');
  }
  try {
    return fn();
  } finally {
    lock.releaseLock();
  }
}

/**
 * 固定ウィンドウ方式の簡易レート制限（スクリプト全体で共有）。
 * CacheService は揮発的なので厳密ではないが、乱用対策としてはこれで足りる。
 * @return {boolean} 許可するなら true
 */
function rateLimitAllow_(name, limit, windowSec) {
  const cache = CacheService.getScriptCache();
  const windowIndex = Math.floor(Date.now() / 1000 / windowSec);
  const key = 'rl:' + name + ':' + windowIndex;
  return withScriptLock_(() => {
    const count = Number(cache.get(key) || '0');
    if (count >= limit) return false;
    cache.put(key, String(count + 1), windowSec + 5);
    return true;
  });
}
