'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { loadGas, makeIdToken, jsonResponse } = require('./gas-harness');

const PROPS = {
  OAUTH_CLIENT_ID: 'test-client.apps.googleusercontent.com',
  OAUTH_CLIENT_SECRET: 'TEST-SECRET-value-123',
  WEBAPP_URL: 'https://script.google.com/macros/s/DEPLOYMENT/exec',
};
const AUTH_CODE = '4/0Atest-authorization-code_abcdefghijklmnop';

/** ログイン開始〜Google のリダイレクトまでを模擬し、交換時に返すクレームを差し替えられるようにする。 */
function setup({ claims = {}, props = PROPS, tokenStatus = 200 } = {}) {
  let pending;
  const gas = loadGas({
    props,
    fetch: (url, params) => {
      assert.equal(url, 'https://oauth2.googleapis.com/token');
      if (tokenStatus !== 200) return jsonResponse(tokenStatus, { error: 'invalid_grant' });
      const nowSec = Math.floor(gas.clock.now() / 1000);
      const base = {
        iss: 'https://accounts.google.com',
        aud: PROPS.OAUTH_CLIENT_ID,
        azp: PROPS.OAUTH_CLIENT_ID,
        sub: '108123456789012345678',
        email: 'Taro.Keio@keio.jp',
        email_verified: true,
        hd: 'keio.jp',
        nonce: pending.nonce,
        iat: nowSec,
        exp: nowSec + 3600,
      };
      return jsonResponse(200, { access_token: 'ya29.ACCESS', id_token: makeIdToken(Object.assign(base, claims)) });
    },
  });
  const begin = gas.call('api_beginLogin');
  assert.equal(begin.ok, true, JSON.stringify(begin));
  const url = new URL(begin.data.authUrl);
  pending = { nonce: url.searchParams.get('nonce') };
  return { gas, begin: begin.data, url };
}

function complete(gas, begin, overrides = {}) {
  return gas.call(
    'api_completeLogin',
    overrides.code ?? AUTH_CODE,
    overrides.state ?? begin.state,
    overrides.binding ?? begin.binding
  );
}

test('api_beginLogin: 認可URLに必要なパラメータを含み、state を保存する', () => {
  const { gas, begin, url } = setup();
  assert.equal(url.origin + url.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  const q = Object.fromEntries(url.searchParams);
  assert.equal(q.client_id, PROPS.OAUTH_CLIENT_ID);
  assert.equal(q.redirect_uri, PROPS.WEBAPP_URL);
  assert.equal(q.response_type, 'code');
  assert.equal(q.scope, 'openid email');
  assert.equal(q.state, begin.state);
  assert.equal(q.code_challenge_method, 'S256');
  assert.equal(q.hd, 'keio.jp');
  assert.match(q.nonce, /^[0-9a-f]{64}$/);
  assert.match(begin.state, /^[0-9a-f]{64}$/);
  assert.match(begin.binding, /^[0-9a-f]{64}$/);
  assert.notEqual(begin.state, begin.binding);

  // PKCE: code_challenge = BASE64URL(SHA256(verifier))
  const stored = JSON.parse(gas.cache.get('login:' + begin.state));
  const expected = crypto.createHash('sha256').update(stored.verifier, 'ascii').digest('base64url');
  assert.equal(q.code_challenge, expected);
  assert.equal(stored.nonce, q.nonce);
  // 紐付け値そのものはサーバーに保存しない（ハッシュのみ）
  assert.equal(JSON.stringify(stored).includes(begin.binding), false);
  // クライアントシークレットは認可URLに含めない
  assert.equal(begin.authUrl.includes(PROPS.OAUTH_CLIENT_SECRET), false);
});

test('api_completeLogin: 正常系でセッションを発行し、sub はクライアントに返さない', () => {
  const { gas, begin } = setup();
  const res = complete(gas, begin);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.match(res.data.token, /^[0-9a-f]{64}$/);
  assert.deepEqual(JSON.parse(JSON.stringify(res.data.user)), { email: 'taro.keio@keio.jp', hd: 'keio.jp' });
  assert.equal(JSON.stringify(res).includes('108123456789012345678'), false);

  const user = gas.run(`getSessionUser_(${JSON.stringify(res.data.token)})`);
  assert.equal(user.sub, '108123456789012345678');

  // トークンエンドポイントへの送信内容
  const sent = gas.fetchCalls[0].params;
  assert.equal(sent.method, 'post');
  assert.equal(sent.payload.code, AUTH_CODE);
  assert.equal(sent.payload.client_secret, PROPS.OAUTH_CLIENT_SECRET);
  assert.equal(sent.payload.redirect_uri, PROPS.WEBAPP_URL);
  assert.equal(sent.payload.grant_type, 'authorization_code');
  assert.match(sent.payload.code_verifier, /^[0-9a-f]{64}$/);
});

test('api_completeLogin: state は1回しか使えない（認可コードの再利用防止）', () => {
  const { gas, begin } = setup();
  assert.equal(complete(gas, begin).ok, true);
  const again = complete(gas, begin);
  assert.equal(again.ok, false);
  assert.equal(again.error.code, 'STATE_INVALID');
  assert.equal(gas.fetchCalls.length, 1);
});

test('api_completeLogin: 紐付け値が違えば拒否し、正規のログインは妨害されない', () => {
  const { gas, begin } = setup();
  const wrong = complete(gas, begin, { binding: 'f'.repeat(64) });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.error.code, 'STATE_INVALID');
  assert.equal(gas.fetchCalls.length, 0, 'コード交換をしていないこと');
  const legit = complete(gas, begin);
  assert.equal(legit.ok, true, '正しい紐付け値を持つブラウザは完了できること');
  assert.equal(complete(gas, begin).error.code, 'STATE_INVALID', '完了後は再利用できないこと');
});

test('api_completeLogin: state の期限切れ（10分）', () => {
  const { gas, begin } = setup();
  gas.clock.advance(10 * 60 * 1000 + 1);
  const res = complete(gas, begin);
  assert.equal(res.error.code, 'STATE_INVALID');
});

test('api_completeLogin: 一般 Gmail（hd なし）は拒否', () => {
  const { gas, begin } = setup({ claims: { email: 'someone@gmail.com', hd: undefined } });
  const res = complete(gas, begin);
  assert.equal(res.ok, false);
  assert.equal(res.error.code, 'ACCOUNT_REJECTED');
  assert.equal(res.error.detail.reason, 'no_hd');
  assert.equal(res.error.detail.emailDomain, 'gmail.com');
  assert.equal(gas.cache.store.size > 0 && [...gas.cache.store.keys()].some((k) => k.startsWith('sess:')), false);
});

test('api_completeLogin: 他ドメインの Workspace は拒否', () => {
  const { gas, begin } = setup({ claims: { email: 'a@example.ac.jp', hd: 'example.ac.jp' } });
  const res = complete(gas, begin);
  assert.equal(res.error.code, 'ACCOUNT_REJECTED');
  assert.equal(res.error.detail.reason, 'hd_not_allowed');
});

test('api_completeLogin: email_verified が false なら拒否', () => {
  const { gas, begin } = setup({ claims: { email_verified: false } });
  assert.equal(complete(gas, begin).error.detail.reason, 'email_not_verified');
});

test('api_completeLogin: ALLOWED_DOMAINS で許可ドメインを変更できる', () => {
  const props = Object.assign({}, PROPS, { ALLOWED_DOMAINS: ' Keio.jp , keio.ac.jp ' });
  const { gas, begin, url } = setup({ props, claims: { hd: 'keio.ac.jp', email: 'x@keio.ac.jp' } });
  assert.equal(url.searchParams.get('hd'), null, '複数ドメイン時は hd ヒントを付けない');
  assert.equal(complete(gas, begin).ok, true);
});

for (const [name, claims, reason] of [
  ['iss が Google でない', { iss: 'https://evil.example.com' }, 'iss'],
  ['aud が別クライアント', { aud: 'other.apps.googleusercontent.com' }, 'aud'],
  ['aud が複数（自クライアントを含む）', { aud: [PROPS.OAUTH_CLIENT_ID, 'other.apps.googleusercontent.com'] }, 'aud'],
  ['azp が別クライアント', { azp: 'other.apps.googleusercontent.com' }, 'azp'],
  ['期限切れ', { exp: 1000 }, 'exp'],
  ['iat が未来', { iat: 9999999999 }, 'iat'],
  ['nonce 不一致', { nonce: 'a'.repeat(64) }, 'nonce'],
  ['sub なし', { sub: '' }, 'sub'],
]) {
  test(`api_completeLogin: ${name} → TOKEN_INVALID`, () => {
    const { gas, begin } = setup({ claims });
    const res = complete(gas, begin);
    assert.equal(res.ok, false);
    assert.equal(res.error.code, 'TOKEN_INVALID');
    const warn = gas.logs.find((l) => l[1].startsWith('Login rejected'));
    assert.ok(warn && warn[1].includes(`(${reason})`), JSON.stringify(gas.logs));
  });
}

test('validateIdTokenClaims_: iss は "accounts.google.com" も許可', () => {
  const gas = loadGas({ props: PROPS });
  const r = gas.run(`validateIdTokenClaims_({
    iss: 'accounts.google.com', aud: 'cid', sub: '1', email: 'a@keio.jp', email_verified: true,
    hd: 'keio.jp', nonce: 'n', iat: 100, exp: 4000 }, { clientId: 'cid', nonce: 'n', allowedDomains: ['keio.jp'], nowSec: 200 })`);
  assert.equal(r.ok, true);
});

test('api_completeLogin: トークンエンドポイントのエラー', () => {
  const { gas, begin } = setup({ tokenStatus: 400 });
  const res = complete(gas, begin);
  assert.equal(res.error.code, 'TOKEN_EXCHANGE_FAILED');
});

test('api_completeLogin: 不正な形式の入力はコード交換前に拒否', () => {
  const { gas, begin } = setup();
  const bad = [
    [123, begin.state, begin.binding],
    ['short', begin.state, begin.binding],
    ['x'.repeat(3000), begin.state, begin.binding],
    [AUTH_CODE + '\n', begin.state, begin.binding],
    [AUTH_CODE, 'NOT-HEX', begin.binding],
    [AUTH_CODE, begin.state, { toString: () => begin.binding }],
    [AUTH_CODE, begin.state, undefined],
  ];
  for (const args of bad) {
    const res = gas.call('api_completeLogin', ...args);
    assert.equal(res.error.code, 'BAD_REQUEST', JSON.stringify(args));
  }
  assert.equal(gas.fetchCalls.length, 0);
});

test('ログにコード・シークレット・トークン・メールアドレスを出さない', () => {
  for (const claims of [{}, { hd: undefined }, { aud: 'x' }]) {
    const { gas, begin } = setup({ claims });
    const res = complete(gas, begin);
    const all = gas.logs.map((l) => l[1]).join('\n');
    for (const secret of [AUTH_CODE, PROPS.OAUTH_CLIENT_SECRET, 'ya29.ACCESS', begin.binding, begin.state, 'taro.keio']) {
      assert.equal(all.toLowerCase().includes(secret.toLowerCase()), false, `leaked: ${secret}`);
    }
    if (res.ok) assert.equal(all.includes(res.data.token), false);
  }
});

test('セッション: 期限切れ・ログアウト・不正トークン', () => {
  const { gas, begin } = setup();
  const token = complete(gas, begin).data.token;
  const getUser = (t) => gas.run(`getSessionUser_(${JSON.stringify(t)})`);
  assert.ok(getUser(token));
  assert.equal(getUser('0'.repeat(64)), null);
  assert.equal(getUser('not-a-token'), null);
  assert.equal(getUser(null), null);

  assert.equal(gas.call('api_logout', token).ok, true);
  assert.equal(getUser(token), null);

  const s2 = setup();
  const t2 = complete(s2.gas, s2.begin).data.token;
  s2.gas.clock.advance(2 * 60 * 60 * 1000 + 1);
  assert.equal(s2.gas.run(`getSessionUser_(${JSON.stringify(t2)})`), null);
});

test('設定不足は CONFIG エラーで、値をログに出さない', () => {
  const gas = loadGas({ props: { OAUTH_CLIENT_ID: 'cid' } });
  const res = gas.call('api_beginLogin');
  assert.equal(res.error.code, 'CONFIG');
  assert.ok(gas.logs.some((l) => l[1].includes('OAUTH_CLIENT_SECRET')));
  assert.equal(gas.logs.some((l) => l[1].includes('cid')), false);
});

test('ログイン準備のレート制限（CacheService の項目数を守る）', () => {
  const gas = loadGas({ props: PROPS });
  const limit = gas.run('LOGIN_BEGIN_RATE_LIMIT_');
  for (let i = 0; i < limit; i++) assert.equal(gas.call('api_beginLogin').ok, true);
  assert.equal(gas.call('api_beginLogin').error.code, 'RATE_LIMIT');
  gas.clock.advance(gas.run('LOGIN_RATE_WINDOW_SEC_') * 1000);
  assert.equal(gas.call('api_beginLogin').ok, true);
});

test('Google への通信のレート制限（正しい state と紐付け値の要求だけを数える）', () => {
  const { gas } = setup({ tokenStatus: 400 });
  const limit = gas.run('LOGIN_EXCHANGE_RATE_LIMIT_');
  assert.ok(limit < gas.run('LOGIN_BEGIN_RATE_LIMIT_'));

  // 紐付け値が違う要求は、何回来ても枠を消費しない
  const victim = gas.call('api_beginLogin').data;
  for (let i = 0; i < limit + 5; i++) {
    assert.equal(complete(gas, victim, { binding: 'f'.repeat(64) }).error.code, 'STATE_INVALID');
  }
  assert.equal(gas.fetchCalls.length, 0);

  for (let i = 0; i < limit; i++) {
    const b = gas.call('api_beginLogin').data;
    assert.equal(complete(gas, b).error.code, 'TOKEN_EXCHANGE_FAILED');
  }
  assert.equal(gas.fetchCalls.length, limit);

  const over = gas.call('api_beginLogin').data;
  assert.equal(complete(gas, over).error.code, 'RATE_LIMIT');
  assert.equal(gas.fetchCalls.length, limit, '上限を超えたら Google に通信しない');

  gas.clock.advance(gas.run('LOGIN_RATE_WINDOW_SEC_') * 1000);
  const next = gas.call('api_beginLogin').data;
  assert.equal(complete(gas, next).error.code, 'TOKEN_EXCHANGE_FAILED');
  assert.equal(gas.fetchCalls.length, limit + 1);
});

test('想定外の例外は内部情報を返さない', () => {
  const gas = loadGas({ props: PROPS });
  const res = gas.run(`apiCall_(function () { throw new Error('secret internal detail'); })`);
  assert.equal(res.error.code, 'INTERNAL');
  assert.equal(JSON.stringify(res).includes('secret internal detail'), false);
});

test('セッション: 許可ドメインから外したドメインのセッションは、期限前でも無効になる', () => {
  const props = Object.assign({}, PROPS, { ALLOWED_DOMAINS: 'keio.jp, keio.ac.jp' });
  const { gas, begin } = setup({ props });
  const token = complete(gas, begin).data.token;
  const getUser = () => gas.run(`getSessionUser_(${JSON.stringify(token)})`);
  assert.ok(getUser());
  gas.props.ALLOWED_DOMAINS = 'keio.ac.jp';
  assert.equal(getUser(), null);
  assert.equal(gas.call('api_getMyProfile', token).error.code, 'UNAUTHENTICATED');
  gas.props.ALLOWED_DOMAINS = 'keio.jp';
  assert.ok(getUser(), '許可に戻せば、期限内のセッションはまた使える');
});

test('api_completeLogin: でたらめな state・紐付け値では、スクリプトロックを取らない', () => {
  const { gas, begin } = setup();
  gas.run(`(() => {
    const orig = LockService.getScriptLock;
    globalThis.__locks = 0;
    LockService.getScriptLock = () => { globalThis.__locks++; return orig(); };
  })()`);
  const locks = () => gas.run('globalThis.__locks');
  assert.equal(complete(gas, begin, { state: 'a'.repeat(64) }).error.code, 'STATE_INVALID');
  assert.equal(complete(gas, begin, { binding: 'f'.repeat(64) }).error.code, 'STATE_INVALID');
  assert.equal(locks(), 0);
  // 正しい組み合わせは、ロックの中で消費する（同時に2回は使えない）
  assert.equal(complete(gas, begin).ok, true);
  assert.ok(locks() >= 1);
  assert.equal(complete(gas, begin).error.code, 'STATE_INVALID');
});
