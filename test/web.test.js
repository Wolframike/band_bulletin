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
  // SPREADSHEET_ID が無いので掲示板は読めず、入れない（画面が api_getBoard で取り、エラーを出す）
  assert.deepEqual(JSON.parse(out.template.bootJson), { view: 'home', callback: null, board: null });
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
  // ログインの戻りでは掲示板を読まない（画面が本人のプロフィールと一緒に取る）
  assert.equal(boot.board, null);
});

/** 掲示板を入れる doGet のテスト用。SUB_A の部員が1人、公開で保存してある。 */
function boardSetup(startIso, nickname = 'たなか') {
  const gas = loadGas({ props: { SPREADSHEET_ID: 'SPREADSHEET-ID' } });
  const at = (iso) => gas.clock.advance(Date.parse(iso) - gas.clock.now());
  at(startIso);
  const token = gas.run(`createSession_(${JSON.stringify({ sub: '108123456789012345678', email: 'taro@keio.jp', hd: 'keio.jp' })}).token`);
  const m = gas.call('api_getMyProfile', token).data;
  const saved = gas.call(
    'api_saveMyProfile',
    token,
    { nickname, enrollmentYear: 2025, instruments: [{ name: 'ギター', level: 3 }], wanted: ['東京事変'], acceptable: [], published: true },
    null,
    m.listingStart
  );
  assert.equal(saved.ok, true, JSON.stringify(saved));
  const boot = () => JSON.parse(gas.call('doGet', { parameter: {} }).template.bootJson);
  // シートの中身をまとめて写す（doGet が何も書かないことの確認用）
  const snapshot = () =>
    JSON.stringify(['Profiles', 'Settings', 'Blacklist', 'Log'].map((n) => {
      const s = gas.spreadsheet.getSheetByName(n);
      return s ? s.getDataRange().getValues() : null;
    }));
  return { gas, at, boot, snapshot };
}

test('doGet: 掲示板の内容を api_getBoard と同じ形で入れる（何も書かない）', () => {
  const { gas, boot, snapshot } = boardSetup('2026-12-17T12:00:00+09:00');
  const before = snapshot();
  const flushes = gas.spreadsheet.flushCount();
  const b = boot();
  assert.equal(snapshot(), before);
  assert.equal(gas.spreadsheet.flushCount(), flushes);
  assert.deepEqual(b.board, JSON.parse(JSON.stringify(gas.call('api_getBoard').data)));
  assert.deepEqual(b.board.profiles.map((p) => p.nickname), ['たなか']);
  // 公開してよい項目だけ（publicProfileView_ と同じ）
  assert.deepEqual(Object.keys(b.board.profiles[0]).sort(), ['acceptable', 'confirmedAt', 'enrollmentYear', 'instruments', 'nickname', 'wanted']);
});

test('doGet: リセットの直後（掲載開始日時を書く必要がある）は入れず、書かない。api_getBoard が書いた後は入れる', () => {
  const { gas, at, boot, snapshot } = boardSetup('2028-03-31T12:00:00+09:00');
  at('2028-04-01T00:00:00+09:00');
  const before = snapshot();
  assert.equal(boot().board, null);
  assert.equal(snapshot(), before);
  // 画面が api_getBoard で取り直し、そちらが掲載開始日時を書く
  assert.equal(gas.call('api_getBoard').ok, true);
  assert.notEqual(snapshot(), before);
  const b = boot();
  assert.ok(b.board);
  // 4月1日より前に確認したので、掲示板から外れている
  assert.deepEqual(b.board.profiles, []);
});

test('掲示板の読み取り：Sheets API を1回だけ呼び、SpreadsheetApp は開かない', () => {
  const { gas, boot } = boardSetup('2026-12-17T12:00:00+09:00');
  const opened = gas.openedIds.length;
  gas.sheetsApi.calls.length = 0;
  assert.ok(boot().board);
  assert.equal(gas.call('api_getBoard').ok, true);
  assert.equal(gas.sheetsApi.calls.length, 2);
  for (const c of gas.sheetsApi.calls) {
    assert.deepEqual(c.options, { ranges: ['Profiles', 'Settings', 'Blacklist'], valueRenderOption: 'UNFORMATTED_VALUE', dateTimeRenderOption: 'FORMATTED_STRING' });
  }
  assert.equal(gas.openedIds.length, opened);
});

test('掲示板の読み取り：Sheets API と SpreadsheetApp で同じ内容になる（非表示・Blacklist・非公開・設定の日時を含む）', () => {
  const { gas, at, boot } = boardSetup('2026-12-17T12:00:00+09:00');
  const save = (sub, email, o) => {
    const token = gas.run(`createSession_(${JSON.stringify({ sub, email, hd: 'keio.jp' })}).token`);
    const m = gas.call('api_getMyProfile', token).data;
    const r = gas.call('api_saveMyProfile', token, Object.assign({ enrollmentYear: 2024, instruments: [{ name: 'ベース', level: 2 }], wanted: [], acceptable: ['東京事変'], published: true }, o), null, m.listingStart);
    assert.equal(r.ok, true, JSON.stringify(r));
  };
  save('108000000000000000002', 'hana@keio.jp', { nickname: 'はなこ' });
  save('108000000000000000003', 'jiro@keio.jp', { nickname: 'じろう', published: false });
  save('108000000000000000004', 'sabu@keio.jp', { nickname: 'さぶ' });
  // さぶは Blacklist で外す（メモの列は空のまま。末尾の空のセルが返らない形になる）
  const bl = gas.spreadsheet.getSheetByName('Blacklist');
  bl.getRange(2, 1).setValue('SABU@keio.jp');
  // 設定：修練度の名前と、管理者が日時として書いた追加リセット日時（まだ来ていない）
  const st = gas.spreadsheet.getSheetByName('Settings');
  const rows = st.getDataRange().getValues();
  st.getRange(rows.findIndex((r) => r[0] === 'Lv.1') + 1, 2).setValue('はじめたて');
  st.getRange(rows.length + 1, 1, 1, 2).setValues([['追加リセット日時', new Date(Date.parse('2027-01-15T00:00:00+09:00'))]]);
  at('2026-12-18T12:00:00+09:00');
  const viaApi = boot().board;
  gas.sheetsApi.fail = 'Quota exceeded for quota metric \'Read requests\'';
  const viaApp = boot().board;
  assert.deepEqual(viaApi, viaApp);
  assert.deepEqual(viaApi.profiles.map((p) => p.nickname).sort(), ['たなか', 'はなこ']);
  assert.equal(viaApi.levelLabels[0], 'はじめたて');
  // 追加リセット日時が来たら、両方とも全員を外す（日時のセルを同じように読めている）
  gas.sheetsApi.fail = null;
  at('2027-01-15T00:00:01+09:00');
  assert.equal(gas.call('api_getBoard').ok, true); // 掲載開始日時を書く
  const afterApi = boot().board;
  gas.sheetsApi.fail = 'Quota exceeded';
  assert.deepEqual(boot().board, afterApi);
  assert.deepEqual(afterApi.profiles, []);
});

test('掲示板の読み取り：Sheets API が失敗したら SpreadsheetApp で読み、ログに値を書かない', () => {
  const { gas, boot } = boardSetup('2026-12-17T12:00:00+09:00');
  const opened = gas.openedIds.length;
  gas.sheetsApi.fail = "Quota exceeded for quota metric 'Read requests' and limit 'Read requests per minute per user'";
  const b = boot().board;
  assert.deepEqual(b.profiles.map((p) => p.nickname), ['たなか']);
  assert.equal(gas.openedIds.length, opened + 1);
  const warns = gas.logs.filter((l) => l[0] === 'warn').map((l) => l[1]);
  assert.equal(warns.length, 1);
  assert.match(warns[0], /Quota exceeded/);
  assert.equal(/たなか|taro@keio\.jp/.test(gas.logs.map((l) => l[1]).join('\n')), false);
});

test('掲示板の読み取り：シートが無ければ Sheets API は例外になり、SpreadsheetApp で読む（シートを作らない）', () => {
  const gas = loadGas({ props: { SPREADSHEET_ID: 'SPREADSHEET-ID' } });
  const res = gas.call('api_getBoard');
  assert.equal(res.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(res.data.profiles)), []);
  assert.equal(gas.sheetsApi.calls.length, 1);
  assert.equal(gas.openedIds.length, 1);
  assert.equal(gas.spreadsheet.sheets.length, 0);
});

test('doGet: 部員が書いた文字で <script> から脱出できない', () => {
  // ニックネームは20文字まで。改行区切り文字のエスケープは jsonForScript_ のテストで確かめている
  const { boot, gas } = boardSetup('2026-12-17T12:00:00+09:00', '</script><!--&');
  const json = gas.call('doGet', { parameter: {} }).template.bootJson;
  assert.equal(/[<>&\u2028\u2029]/.test(json), false);
  assert.equal(boot().board.profiles[0].nickname, '</script><!--&');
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
