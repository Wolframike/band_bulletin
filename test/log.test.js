'use strict';
/**
 * Log シート（src/Log.js、docs/decisions.md ADR-012）のテスト。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadGas } = require('./gas-harness');

const SUB_A = '108123456789012345678';
const SUB_B = '108999999999999999999';
const ms = (iso) => Date.parse(iso);

const input = (o = {}) =>
  Object.assign(
    {
      nickname: 'たなか',
      enrollmentYear: 2025,
      instruments: [{ name: 'ギター', level: 2 }, { name: 'ドラム', level: 1 }],
      wanted: ['Indigo la End', 'キタニタツヤ'],
      acceptable: ['King Gnu'],
      published: false,
    },
    o
  );

function setup(startIso = '2026-12-18T21:03:12+09:00') {
  const gas = loadGas({ props: { SPREADSHEET_ID: 'SPREADSHEET-ID' } });
  const at = (iso) => gas.clock.advance(ms(iso) - gas.clock.now());
  at(startIso);
  const login = (sub = SUB_A, email = 'taro@keio.jp') =>
    gas.run(`createSession_(${JSON.stringify({ sub, email, hd: 'keio.jp' })}).token`);
  /** 編集画面を開いて（api_getMyProfile）、その画面から保存する。 */
  const save = (token, o = {}) => {
    const m = gas.call('api_getMyProfile', token).data;
    return gas.call('api_saveMyProfile', token, input(o), m.profile ? m.profile.revision : null, m.listingStart);
  };
  const sheet = (name) => gas.spreadsheet.getSheetByName(name);
  /** Log の行（見出しを除く）。 */
  const logRows = () => sheet('Log').getDataRange().getValues().slice(1);
  const errors = () => gas.logs.filter((l) => l[0] === 'error').map((l) => l[1]).join('\n');
  return { gas, at, login, save, sheet, logRows, errors };
}

test('登録：最初の保存で Log シートを作り、全項目を書く', () => {
  const { login, save, sheet, logRows } = setup();
  assert.equal(save(login()).ok, true);
  assert.deepEqual(sheet('Log').getDataRange().getValues()[0], ['日時', 'メールアドレス', 'ニックネーム', '操作', '内容']);
  assert.deepEqual(logRows(), [[
    '2026-12-18 21:03:12', 'taro@keio.jp', 'たなか', '登録',
    '非公開\nニックネーム：たなか\n入学年度：2025\n楽器：ギター 2、ドラム 1\nやりたい：Indigo la End、キタニタツヤ\n興味あり：King Gnu',
  ]]);
});

test('登録：空の項目は「未設定」「なし」と書く', () => {
  const { login, save, logRows } = setup();
  assert.equal(save(login(), { enrollmentYear: null, instruments: [], wanted: [], acceptable: [], published: true }).ok, true);
  assert.equal(logRows()[0][4], '公開\nニックネーム：たなか\n入学年度：未設定\n楽器：なし\nやりたい：なし\n興味あり：なし');
});

test('公開・編集・非公開：変わった項目だけを短く書く', () => {
  const { at, login, save, logRows } = setup();
  const token = login();
  assert.equal(save(token).ok, true);
  at('2026-12-18T21:05:40+09:00');
  assert.equal(save(token, { published: true }).ok, true);
  at('2026-12-20T10:11:02+09:00');
  assert.equal(save(login(), {
    published: true,
    nickname: 'たなか改',
    instruments: [{ name: 'ギター', level: 3 }, { name: 'ベース', level: 1 }],
    wanted: ['キタニタツヤ', '東京事変'],
    acceptable: ['King Gnu', 'おいしくるメロンパン'],
  }).ok, true);
  at('2026-12-21T08:30:00+09:00');
  assert.equal(save(login(), {
    published: false,
    nickname: 'たなか改',
    enrollmentYear: null,
    instruments: [{ name: 'ギター', level: 3 }, { name: 'ベース', level: 1 }],
    wanted: ['キタニタツヤ', '東京事変'],
    acceptable: ['King Gnu', 'おいしくるメロンパン'],
  }).ok, true);
  assert.deepEqual(logRows().slice(1), [
    ['2026-12-18 21:05:40', 'taro@keio.jp', 'たなか', '公開', '（内容の変更なし）'],
    ['2026-12-20 10:11:02', 'taro@keio.jp', 'たなか改', '編集',
      'ニックネーム：たなか→たなか改\n楽器：ギター 2→3 -ドラム +ベース 1\nやりたい：-Indigo la End +東京事変　興味あり：+おいしくるメロンパン'],
    ['2026-12-21 08:30:00', 'taro@keio.jp', 'たなか改', '非公開', '入学年度：2025→未設定'],
  ]);
});

test('アーティストを「興味あり」から「やりたい」へ移すと、両方に書く', () => {
  const { login, save, logRows } = setup();
  const token = login();
  assert.equal(save(token).ok, true);
  assert.equal(save(token, { wanted: ['Indigo la End', 'キタニタツヤ', 'King Gnu'], acceptable: [] }).ok, true);
  assert.equal(logRows()[1][4], 'やりたい：+King Gnu　興味あり：-King Gnu');
});

test('何も変わらない保存と、順番だけが変わった保存は記録しない', () => {
  const { login, save, logRows } = setup();
  const token = login();
  assert.equal(save(token).ok, true);
  assert.equal(save(token).ok, true);
  assert.equal(save(token, {
    instruments: [{ name: 'ドラム', level: 1 }, { name: 'ギター', level: 2 }],
    wanted: ['キタニタツヤ', 'Indigo la End'],
  }).ok, true);
  assert.equal(logRows().length, 1);
  // 公開のまま変更なしで保存し直す（掲載期限内）も記録しない
  assert.equal(save(token, { published: true }).ok, true);
  assert.equal(save(token, { published: true }).ok, true);
  assert.deepEqual(logRows().map((r) => r[3]), ['登録', '公開']);
});

test('再掲載：掲載期限が切れた後に公開のまま保存すると記録する', () => {
  const { at, login, save, logRows } = setup('2028-03-31T12:00:00+09:00');
  assert.equal(save(login(), { published: true }).ok, true);
  at('2028-04-03T12:00:00+09:00');
  assert.equal(save(login(), { published: true }).ok, true);
  assert.deepEqual(logRows()[1], ['2028-04-03 12:00:00', 'taro@keio.jp', 'たなか', '再掲載', '（内容の変更なし）']);
});

test('メールアドレスは本人のセッションのもの。部員ごとに記録する', () => {
  const { login, save, logRows } = setup();
  assert.equal(save(login()).ok, true);
  assert.equal(save(login(SUB_B, 'hanako@keio.jp'), { nickname: 'はなこ' }).ok, true);
  assert.deepEqual(logRows().map((r) => [r[1], r[2]]), [['taro@keio.jp', 'たなか'], ['hanako@keio.jp', 'はなこ']]);
});

test('数式として解釈されない', () => {
  const { login, save, logRows, gas } = setup();
  assert.equal(save(login(), { nickname: '=1+1', wanted: ['=HYPERLINK("http://example.com","x")'] }).ok, true);
  const row = logRows()[0];
  assert.equal(row[2], '=1+1');
  assert.equal(gas.spreadsheet.getSheetByName('Log').getDataRange().getValues().flat()
    .some((v) => typeof v === 'string' && v.startsWith('#FORMULA:')), false);
});

test('Log に書けなくても保存は成功し、実行ログにエラーを出す', () => {
  const { login, save, sheet, logRows, errors, gas } = setup();
  const token = login();
  assert.equal(save(token).ok, true);
  // 見出しの重複（readTable_ が CONFIG にする）
  sheet('Log').getRange(1, 6).setValue('内容');
  const res = save(token, { nickname: 'かわった' });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.data.profile.nickname, 'かわった');
  assert.equal(logRows().length, 1);
  assert.match(errors(), /Log: a row was not written: CONFIG/);
  // プロフィールは保存されている
  assert.equal(gas.call('api_getMyProfile', token).data.profile.nickname, 'かわった');
});

test('Log は掲示板にも本人の画面にも出ない', () => {
  const { gas, login, save } = setup();
  const token = login();
  assert.equal(save(token, { published: true }).ok, true);
  const board = JSON.stringify(gas.call('api_getBoard'));
  const mine = JSON.stringify(gas.call('api_getMyProfile', token));
  for (const s of [board, mine]) {
    assert.equal(s.includes('登録'), false);
    assert.equal(s.includes('2026-12-18 21:03:12'), false);
  }
});
