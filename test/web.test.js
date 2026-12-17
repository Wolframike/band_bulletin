'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadGas } = require('./gas-harness');

/**
 * google.script.run から呼べる関数（= 末尾が "_" でないトップレベル関数）を固定する。
 * 公開関数を追加するときは、認証の要否を確認した上でこの一覧を更新すること。
 */
const PUBLIC_FUNCTIONS = {
  doGet: '画面を返す（認証不要・更新なし）',
  api_beginLogin: '認証不要',
  api_completeLogin: '認証不要（ログイン処理そのもの）',
  api_logout: '認証不要（自分のトークンを破棄するだけ）',
  api_getBoard: '認証不要（公開してよい項目だけを返す）',
  api_getMyProfile: '認証必須（本人のプロフィール）',
  api_saveMyProfile: '認証必須（本人のプロフィール）',
};

test('公開関数の一覧が想定どおり', () => {
  const gas = loadGas();
  const all = gas.globalFunctionNames();
  assert.ok(all.includes('requireSessionUser_'), '列挙が機能していること');
  const exposed = all.filter((k) => !k.endsWith('_')).sort();
  assert.deepEqual(exposed, Object.keys(PUBLIC_FUNCTIONS).sort());
});

test('doGet: 通常アクセスはホーム画面', () => {
  const gas = loadGas();
  const out = gas.call('doGet', { parameter: {} });
  assert.equal(out.template.name, 'Index');
  assert.deepEqual(JSON.parse(out.template.bootJson), { view: 'home', callback: null });
  assert.equal(out.meta.viewport, 'width=device-width, initial-scale=1');
  // 画面の部品は src/MaterialWeb.html をテンプレートとして評価せずに入れる
  assert.equal(out.template.materialWeb, '<!-- MaterialWeb -->');
  // 内部の呼び名（Band Bulletin）をタブの題名に出さない
  assert.equal(/band\s*bulletin/i.test(out.title), false);
});

test('doGet: OAuth コールバックの値を検証して渡す', () => {
  const gas = loadGas();
  const state = 'a'.repeat(64);
  const out = gas.call('doGet', { parameter: { code: '4/0Aabcdefghijkl', state, scope: 'email openid' } });
  const boot = JSON.parse(out.template.bootJson);
  assert.equal(boot.view, 'callback');
  assert.deepEqual(boot.callback, { code: '4/0Aabcdefghijkl', state, error: null });
});

test('doGet: 細工された URL パラメータで <script> から脱出できない', () => {
  const gas = loadGas();
  const out = gas.call('doGet', {
    parameter: { code: '</script><script>alert(1)</script>', state: '"><img src=x>', error: '</script>' },
  });
  const json = out.template.bootJson;
  assert.equal(/[<>&\u2028\u2029]/.test(json), false);
  const boot = JSON.parse(json);
  // code は空白を含まない印字可能ASCIIなので形式上は通る。エスケープで無害化されていること
  assert.equal(boot.callback.code, '</script><script>alert(1)</script>');
  assert.equal(boot.callback.state, null);
  assert.equal(boot.callback.error, 'invalid_error');
});

test('Index.html: hidden 属性が CSS の display 指定で無効にならない', () => {
  // 2026-12-10 の不具合：.btn { display: inline-block } が hidden に勝ち、
  // 準備前のログインリンク（href="#"）が表示・クリックされて画面が止まった
  const html = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'Index.html'), 'utf8');
  assert.match(html, /\[hidden\]\s*\{\s*display:\s*none\s*!important;?\s*\}/);
  assert.equal(/href\s*=\s*["']#["']/.test(html), false, '遷移先が未設定のリンクを置かない');
});

test('jsonForScript_: 改行区切り文字もエスケープ', () => {
  const gas = loadGas();
  const s = gas.run(`jsonForScript_({ a: 'x\\u2028y\\u2029z</script>' })`);
  assert.equal(/[<>\u2028\u2029]/.test(s), false);
  assert.deepEqual(JSON.parse(s), { a: 'x\u2028y\u2029z</script>' });
});
