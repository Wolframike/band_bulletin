/**
 * 認証: Google OpenID Connect（認可コードフロー）。
 *
 * フロー（詳細と根拠は docs/decisions.md の ADR-001）:
 *  1. api_beginLogin: state / nonce / PKCE verifier / ブラウザ紐付け値 を生成し、
 *     state をキーに CacheService へ保存（10分・1回限り）。認可URLと紐付け値を返す。
 *     クライアントは紐付け値をブラウザのストレージに保存し、利用者が target="_top" の
 *     リンクを押して Google の認可画面へ遷移する。
 *  2. Google が WEBAPP_URL?code=...&state=... にリダイレクトする。doGet は値を検証して
 *     ページに渡すだけで、コード交換はしない。
 *  3. api_completeLogin: クライアントが code / state / 紐付け値 を送る。サーバーは state を
 *     消費し（再利用不可）、紐付け値を照合し、トークンエンドポイントで code を交換し、
 *     IDトークンのクレームを検証して、認証セッションを発行する。
 *
 * 他モジュールは requireSessionUser_(token) が返す {sub, email, hd} だけを使う。
 * 認証方式を Email OTP 等に差し替える場合は、このファイルを置き換え、同じ形の
 * セッションを発行すればよい。
 */

const STATE_KEY_PREFIX_ = 'login:';
const SESSION_KEY_PREFIX_ = 'sess:';

/**
 * ログインを準備する（認証不要の公開API）。
 * クライアントは「Googleでログイン」が押されたときに呼び、返った認可URLへ移動する。
 * ここでは UrlFetch を使わない。Google への通信の回数制限は api_completeLogin で行う。
 */
function api_beginLogin() {
  return apiCall_(() => {
    if (!rateLimitAllow_('login-begin', LOGIN_BEGIN_RATE_LIMIT_, LOGIN_RATE_WINDOW_SEC_)) {
      throw new AppError_('RATE_LIMIT', 'ログインが集中しています。しばらく待ってから再度お試しください。');
    }
    const cfg = getOAuthConfig_();
    const domains = getAllowedDomains_();
    const state = randomHex_();
    const nonce = randomHex_();
    const verifier = randomHex_(); // RFC 7636: 43〜128文字の unreserved 文字
    const binding = randomHex_();

    CacheService.getScriptCache().put(
      STATE_KEY_PREFIX_ + state,
      JSON.stringify({ nonce, verifier, bindingHash: sha256Base64Url_(binding) }),
      LOGIN_STATE_TTL_SEC_
    );

    const authUrl =
      GOOGLE_AUTH_ENDPOINT_ +
      '?' +
      toQueryString_({
        client_id: cfg.clientId,
        redirect_uri: cfg.redirectUri,
        response_type: 'code',
        scope: OAUTH_SCOPE_,
        state: state,
        nonce: nonce,
        code_challenge: sha256Base64Url_(verifier),
        code_challenge_method: 'S256',
        prompt: 'select_account',
        // hd はアカウント選択画面の絞り込み（UI上の補助）にすぎない。
        // アクセス制御は IDトークンの hd クレームで行う（validateIdTokenClaims_）。
        hd: domains.length === 1 ? domains[0] : undefined,
      });

    return { authUrl, state, binding };
  });
}

/** Google からのリダイレクト後にログインを完了する（認証不要の公開API）。 */
function api_completeLogin(code, state, binding) {
  return apiCall_(() => {
    if (!isValidAuthCode_(code) || !isHex64_(state) || !isHex64_(binding)) {
      throw new AppError_('BAD_REQUEST', 'ログイン情報が不正です。もう一度ログインしてください。');
    }

    const entry = consumeLoginState_(state, binding);
    if (!entry) {
      throw new AppError_(
        'STATE_INVALID',
        'ログインの有効期限が切れたか、既に使用されたか、別のブラウザで開始されたログインです。もう一度ログインしてください。'
      );
    }

    // Google への通信（UrlFetch）の回数制限。正しい state と紐付け値を持つ要求だけを数える。
    if (!rateLimitAllow_('login-exchange', LOGIN_EXCHANGE_RATE_LIMIT_, LOGIN_RATE_WINDOW_SEC_)) {
      throw new AppError_('RATE_LIMIT', 'ログインが集中しています。しばらく待ってから再度お試しください。');
    }

    const cfg = getOAuthConfig_();
    const claims = exchangeCodeForIdTokenClaims_(code, entry.verifier, cfg);
    const result = validateIdTokenClaims_(claims, {
      clientId: cfg.clientId,
      nonce: entry.nonce,
      allowedDomains: getAllowedDomains_(),
      nowSec: Math.floor(Date.now() / 1000),
    });
    if (!result.ok) {
      console.warn('Login rejected: ' + result.code + ' (' + result.reason + ')');
      if (result.code === 'ACCOUNT_REJECTED') {
        throw new AppError_(
          'ACCOUNT_REJECTED',
          'このアカウントではログインできません。慶應のGoogleアカウント（@keio.jp）でログインしてください。',
          { reason: result.reason, hd: result.hd, emailDomain: result.emailDomain }
        );
      }
      throw new AppError_('TOKEN_INVALID', '認証結果を確認できませんでした。もう一度ログインしてください。');
    }

    const session = createSession_(result.user);
    return {
      token: session.token,
      expiresAt: session.expiresAt,
      // 本人にのみ返す。公開データには含めない。
      user: { email: result.user.email, hd: result.user.hd },
    };
  });
}

/** ログアウト（セッション破棄）。 */
function api_logout(token) {
  return apiCall_(() => {
    if (isHex64_(token)) CacheService.getScriptCache().remove(SESSION_KEY_PREFIX_ + token);
    return {};
  });
}

/** 認可コードの形式チェック（Google のコードは "4/0A..." のような印字可能ASCII）。 */
function isValidAuthCode_(code) {
  return typeof code === 'string' && /^[\x21-\x7e]{10,2048}$/.test(code);
}

/**
 * 紐付け値が一致した場合に限り state を取り出して削除する（1回限り）。
 * 一致しない要求では削除しない（state を知った第三者が正規のログインを妨害できないように）。
 * ロックで同時消費を防ぐ。
 */
function consumeLoginState_(state, binding) {
  const cache = CacheService.getScriptCache();
  const key = STATE_KEY_PREFIX_ + state;
  const bindingHash = sha256Base64Url_(binding);
  const read = () => {
    const raw = cache.get(key);
    if (!raw) return null;
    try {
      const entry = JSON.parse(raw);
      return entry && entry.bindingHash === bindingHash ? entry : null;
    } catch (e) {
      return null;
    }
  };
  // ロックの前に一度確かめる。でたらめな state・binding の呼び出しで、保存と共有のロックを取らせないため
  // （セキュリティ監査 2026-12-17 の指摘 F-057966f39f）
  if (!read()) return null;
  return withScriptLock_(() => {
    const entry = read();
    if (entry) cache.remove(key);
    return entry;
  });
}

/**
 * 認可コードをトークンエンドポイントで交換し、IDトークンのペイロードを返す。
 * トークン・コード・シークレットはログに出さない。
 */
function exchangeCodeForIdTokenClaims_(code, verifier, cfg) {
  const res = UrlFetchApp.fetch(GOOGLE_TOKEN_ENDPOINT_, {
    method: 'post',
    payload: {
      code: code,
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      redirect_uri: cfg.redirectUri,
      grant_type: 'authorization_code',
      code_verifier: verifier,
    },
    muteHttpExceptions: true,
    followRedirects: false,
  });
  const status = res.getResponseCode();
  let body = null;
  try {
    body = JSON.parse(res.getContentText());
  } catch (e) {
    body = null;
  }
  if (status !== 200 || !body || typeof body.id_token !== 'string') {
    const errCode = body && typeof body.error === 'string' ? body.error.slice(0, 64) : 'unknown';
    console.warn('Token endpoint error: status=' + status + ' error=' + errCode);
    throw new AppError_('TOKEN_EXCHANGE_FAILED', 'Googleとの認証に失敗しました。もう一度ログインしてください。');
  }
  const parts = body.id_token.split('.');
  if (parts.length !== 3) {
    throw new AppError_('TOKEN_INVALID', '認証結果を確認できませんでした。もう一度ログインしてください。');
  }
  try {
    return JSON.parse(base64UrlDecodeToString_(parts[1]));
  } catch (e) {
    throw new AppError_('TOKEN_INVALID', '認証結果を確認できませんでした。もう一度ログインしてください。');
  }
}

/**
 * IDトークンのクレームを検証する（純粋関数）。
 *
 * 署名検証は行わない。このトークンはクライアントシークレットで認証した上で
 * Google のトークンエンドポイントから TLS で直接受け取ったものに限られるため
 * （OpenID Connect Core 1.0 §3.1.3.7 6、Google OIDC ドキュメント）。
 * この関数を、ブラウザ等から受け取ったトークンの検証に流用してはならない。
 *
 * @return {{ok:true,user:{sub:string,email:string,hd:string}}
 *        | {ok:false,code:string,reason:string,hd:(string|null),emailDomain:(string|null)}}
 */
function validateIdTokenClaims_(c, opt) {
  const hd = c && typeof c.hd === 'string' ? c.hd.toLowerCase() : null;
  const email = c && typeof c.email === 'string' ? c.email.toLowerCase() : null;
  const emailDomain = email && email.indexOf('@') > 0 ? email.slice(email.lastIndexOf('@') + 1) : null;
  const fail = (code, reason) => ({ ok: false, code, reason, hd, emailDomain });

  if (!c || typeof c !== 'object') return fail('TOKEN_INVALID', 'no_claims');

  // 発行元・宛先・有効期限・nonce（トークン自体の正当性）
  if (GOOGLE_ISSUERS_.indexOf(c.iss) < 0) return fail('TOKEN_INVALID', 'iss');
  // 宛先は自クライアントのみ（複数 aud のトークンは受け付けない）
  if (c.aud !== opt.clientId) return fail('TOKEN_INVALID', 'aud');
  if (c.azp !== undefined && c.azp !== opt.clientId) return fail('TOKEN_INVALID', 'azp');
  if (typeof c.exp !== 'number' || c.exp + CLOCK_SKEW_SEC_ <= opt.nowSec) return fail('TOKEN_INVALID', 'exp');
  if (typeof c.iat !== 'number' || c.iat > opt.nowSec + CLOCK_SKEW_SEC_) return fail('TOKEN_INVALID', 'iat');
  if (typeof opt.nonce !== 'string' || c.nonce !== opt.nonce) return fail('TOKEN_INVALID', 'nonce');
  if (typeof c.sub !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(c.sub)) return fail('TOKEN_INVALID', 'sub');

  // 利用者の資格（所属ドメイン）
  if (!(c.email_verified === true || c.email_verified === 'true')) return fail('ACCOUNT_REJECTED', 'email_not_verified');
  if (!email || !emailDomain) return fail('ACCOUNT_REJECTED', 'no_email');
  // hd が無い = Google Workspace 所属ではない（一般の Gmail 等）
  if (!hd) return fail('ACCOUNT_REJECTED', 'no_hd');
  if (opt.allowedDomains.indexOf(hd) < 0) return fail('ACCOUNT_REJECTED', 'hd_not_allowed');

  return { ok: true, user: { sub: c.sub, email: email, hd: hd } };
}

function createSession_(user) {
  const token = randomHex_();
  const expiresAt = Date.now() + SESSION_TTL_SEC_ * 1000;
  CacheService.getScriptCache().put(
    SESSION_KEY_PREFIX_ + token,
    JSON.stringify({ sub: user.sub, email: user.email, hd: user.hd, expiresAt: expiresAt }),
    SESSION_TTL_SEC_
  );
  return { token, expiresAt };
}

/** セッショントークンから利用者を得る。無効なら null。 */
function getSessionUser_(token) {
  if (!isHex64_(token)) return null;
  const raw = CacheService.getScriptCache().get(SESSION_KEY_PREFIX_ + token);
  if (!raw) return null;
  let s;
  try {
    s = JSON.parse(raw);
  } catch (e) {
    return null;
  }
  if (!s || typeof s.sub !== 'string' || !(s.expiresAt > Date.now())) return null;
  // 許可ドメインから外されたドメインのセッションは、期限前でも無効にする（セキュリティ監査 2026-12-17 の指摘 F-37564591be）
  if (getAllowedDomains_().indexOf(s.hd) < 0) return null;
  return { sub: s.sub, email: s.email, hd: s.hd };
}

/**
 * 認証必須APIの入口。更新対象の利用者は必ずこの戻り値（サーバー側の
 * セッション）から決め、クライアントが送る ID やメールアドレスは使わない。
 */
function requireSessionUser_(token) {
  const user = getSessionUser_(token);
  if (!user) {
    throw new AppError_('UNAUTHENTICATED', 'ログインが必要です（ログインの有効期限が切れた可能性があります）。');
  }
  return user;
}
