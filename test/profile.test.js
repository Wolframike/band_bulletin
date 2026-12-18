'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadGas } = require('./gas-harness');

const SUB_A = '108123456789012345678';
const SUB_B = '108999999999999999999';
const SUB_C = '107000000000000000001';
const ISO_JST = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+09:00$/;

/** vm 内のオブジェクトを比較できる形にする（プロトタイプが異なるため）。 */
const plain = (x) => JSON.parse(JSON.stringify(x));

function setup() {
  const gas = loadGas({ props: { SPREADSHEET_ID: 'SPREADSHEET-ID' } });
  // 認証の処理は auth.test.js で確かめる。ここではセッションを直接作る。
  const login = (sub = SUB_A, email = 'taro@keio.jp') =>
    gas.run(`createSession_(${JSON.stringify({ sub, email, hd: 'keio.jp' })}).token`);
  /** 今の掲載開始日時（編集画面が api_getMyProfile で受け取る値。Settings には書かない）。 */
  const currentStart = () => gas.run('listingStartText_(listingStartMs_(readSettings_(getSpreadsheet_()).reset, Date.now()))');
  // 掲載開始日時を省略すれば、今の値を送る（リセットの後に読み込んだ画面と同じ）
  const save = (token, input, rev = null, ...start) =>
    gas.call('api_saveMyProfile', token, input, rev, start.length ? start[0] : currentStart());
  const sheet = (name) => gas.spreadsheet.getSheetByName(name);
  /** シートの見出しと全行（生の値）。 */
  const dump = (name) => sheet(name).getDataRange().getValues();
  const colOf = (name, header) => dump(name)[0].indexOf(header);
  return { gas, login, save, sheet, dump, colOf, currentStart };
}

const input = (o = {}) =>
  Object.assign(
    {
      nickname: 'たなか',
      enrollmentYear: 2025,
      instruments: [{ name: 'ギター', level: 3 }, { name: 'ベース', level: 2 }],
      wanted: ['東京事変', 'キタニタツヤ'],
      acceptable: ['ヨルシカ'],
      published: true,
    },
    o
  );

test('toJstIso_：日本時間の ISO 8601', () => {
  const { gas } = setup();
  assert.equal(gas.run('toJstIso_(Date.UTC(2026, 11, 31, 15, 0, 0))'), '2027-01-01T00:00:00+09:00');
  assert.equal(gas.run('toJstDate_(Date.UTC(2026, 11, 31, 14, 59, 59))'), '2026-12-31');
});

test('api_getBoard：シートが無ければ空で返し、シートを作らない', () => {
  const { gas } = setup();
  const res = gas.call('api_getBoard');
  assert.equal(res.ok, true);
  assert.deepEqual(plain(res.data.profiles), []);
  assert.equal(res.data.levelLabels.length, 5);
  assert.equal(res.data.levelLabels[2], '普通に弾ける');
  assert.deepEqual(plain(res.data.mainInstruments), ['ボーカル', 'ギター', 'ベース', 'ドラム', 'キーボード']);
  assert.equal(gas.spreadsheet.sheets.length, 0);
});

test('未ログインでは取得・保存できず、Spreadsheet を開かない', () => {
  const { gas } = setup();
  for (const t of [undefined, '', 'x', '0'.repeat(64)]) {
    assert.equal(gas.call('api_getMyProfile', t).error.code, 'UNAUTHENTICATED');
    assert.equal(gas.call('api_saveMyProfile', t, input(), null).error.code, 'UNAUTHENTICATED');
  }
  assert.equal(gas.openedIds.length, 0);
});

test('初回保存で Profiles と Settings を作り、本人の行を1行だけ作る', () => {
  const { gas, login, save, sheet, dump, currentStart } = setup();
  const token = login();
  assert.deepEqual(plain(gas.call('api_getMyProfile', token).data), {
    email: 'taro@keio.jp',
    profile: null,
    otherArtists: [],
    listingStart: currentStart(),
  });

  const res = save(token, input());
  assert.equal(res.ok, true, JSON.stringify(res));
  const p = res.data.profile;
  assert.equal(res.data.email, 'taro@keio.jp');
  // 新しい行の Revision は作成時刻（ミリ秒）から始まる
  assert.equal(p.revision, gas.clock.now());
  assert.equal(p.published, true);
  assert.equal(p.hiddenByAdmin, false);
  assert.match(p.confirmedAt, ISO_JST);
  assert.equal('userId' in p, false);

  const rows = dump('Profiles');
  assert.deepEqual(plain(rows[0]), plain(gas.run('PROFILE_COLUMNS_')));
  assert.equal(rows.length, 2);
  const row = Object.fromEntries(rows[0].map((h, i) => [h, rows[1][i]]));
  assert.equal(row.UserId, SUB_A);
  assert.equal(typeof row.UserId, 'string');
  assert.equal(row.Email, 'taro@keio.jp');
  assert.equal(row.Published, true);
  assert.equal(row.HiddenByAdmin, false);
  assert.equal(row.Revision, p.revision);
  assert.equal(row.EnrollmentYear, 2025);
  assert.deepEqual(JSON.parse(row.Instruments), [{ name: 'ギター', level: 3 }, { name: 'ベース', level: 2 }]);
  assert.deepEqual(JSON.parse(row.WantedArtists), ['東京事変', 'キタニタツヤ']);
  assert.match(row.ConfirmedAt, ISO_JST);
  assert.equal(sheet('Profiles').getFrozenRows(), 1);
  assert.ok(gas.spreadsheet.flushCount() >= 1);

  const settingKeys = dump('Settings').slice(1).map((r) => r[0]);
  assert.deepEqual(settingKeys, ['年次リセット', '年次リセット日', '追加リセット日時', '掲載開始日時', 'Lv.1', 'Lv.2', 'Lv.3', 'Lv.4', 'Lv.5']);
  // 最初の保存で、今の掲載開始日時（直近の年次リセット）を文字列で書く
  const startRow = dump('Settings').find((r) => r[0] === '掲載開始日時');
  // 年次リセットが1度も来ていなければ空（2028年4月1日より前。ANNUAL_RESET_FIRST_YEAR_）
  const cs = currentStart();
  assert.equal(startRow[1], cs === null ? '' : cs.slice(0, 19).replace('T', ' '));
  // 04-01 が日付に変換されず文字列のまま
  assert.equal(dump('Settings')[2][1], '04-01');

  assert.deepEqual(plain(gas.call('api_getMyProfile', token).data.profile), plain(p));
});

test('再保存は同じ行を更新し、行が増えない（Upsert）', () => {
  const { gas, login, save, dump, colOf } = setup();
  const token = login();
  const first = save(token, input()).data.profile;
  gas.clock.advance(60 * 1000);
  const second = save(token, input({ nickname: 'たなか2' }), first.revision);
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.data.profile.revision, first.revision + 1);
  assert.equal(second.data.profile.createdAt, first.createdAt);
  assert.notEqual(second.data.profile.updatedAt, first.updatedAt);
  assert.equal(dump('Profiles').length, 2);
  assert.equal(dump('Profiles')[1][colOf('Profiles', 'Nickname')], 'たなか2');

  save(login(SUB_B, 'hanako@keio.jp'), input({ nickname: 'はなこ' }));
  assert.equal(dump('Profiles').length, 3);
});

test('古い Revision からの保存は CONFLICT（未登録の状態から作る画面も含む）', () => {
  const { login, save, dump } = setup();
  const token = login();
  const r = save(token, input()).data.profile.revision;
  assert.equal(save(token, input(), null).error.code, 'CONFLICT');
  assert.equal(save(token, input(), r - 1).error.code, 'CONFLICT');
  assert.equal(save(token, input(), r + 1).error.code, 'CONFLICT');
  assert.equal(save(token, input(), r).ok, true);
  assert.equal(save(token, input(), r).error.code, 'CONFLICT');
  assert.equal(dump('Profiles').length, 2);
});

test('入力に userId・email があっても無視し、セッションの利用者の行だけを変える', () => {
  const { login, save, dump, colOf } = setup();
  save(login(SUB_A, 'taro@keio.jp'), input({ nickname: 'たろう' }));
  const res = save(login(SUB_B, 'hanako@keio.jp'), input({ nickname: '乗っ取り', userId: SUB_A, UserId: SUB_A, email: 'taro@keio.jp' }));
  assert.equal(res.ok, true);
  const rows = dump('Profiles');
  assert.equal(rows.length, 3);
  const nick = colOf('Profiles', 'Nickname');
  const uid = colOf('Profiles', 'UserId');
  const email = colOf('Profiles', 'Email');
  assert.deepEqual(rows.slice(1).map((r) => [r[uid], r[nick], r[email]]), [
    [SUB_A, 'たろう', 'taro@keio.jp'],
    [SUB_B, '乗っ取り', 'hanako@keio.jp'],
  ]);
});

const longArtist = 'あ'.repeat(51);
const INVALID = [
  ['入力が null', null],
  ['入力が配列', []],
  ['公開設定が文字列', input({ published: 'true' })],
  ['公開なのにニックネームが空', input({ nickname: '  ' })],
  ['ニックネームが21文字', input({ nickname: 'あ'.repeat(21) })],
  ['ニックネームが文字列でない', input({ nickname: 123 })],
  ['ニックネームに制御文字', input({ nickname: 'a\u0007b' })],
  ['ニックネームに双方向テキストの制御文字', input({ nickname: 'a\u202eb' })],
  ['入学年度が範囲外', input({ enrollmentYear: 1999 })],
  ['入学年度が小数', input({ enrollmentYear: 2025.5 })],
  ['入学年度が文字列', input({ enrollmentYear: '2025' })],
  ['修練度が0', input({ instruments: [{ name: 'ギター', level: 0 }] })],
  ['修練度が6', input({ instruments: [{ name: 'ギター', level: 6 }] })],
  ['修練度が文字列', input({ instruments: [{ name: 'ギター', level: '3' }] })],
  ['楽器名が空', input({ instruments: [{ name: '', level: 3 }] })],
  ['楽器が配列でない', input({ instruments: 'ギター' })],
  ['楽器が11件', input({ instruments: Array.from({ length: 11 }, (_, i) => ({ name: '楽器' + i, level: 1 })) })],
  ['同じ楽器（半角カナ）', input({ instruments: [{ name: 'ギター', level: 3 }, { name: 'ｷﾞﾀｰ', level: 2 }] })],
  ['同じバンドが両方の分類に（全角・大文字小文字の違い）', input({ wanted: ['King Gnu'], acceptable: ['ＫＩＮＧ　ＧＮＵ'] })],
  ['同じバンドが両方の分類に（空白・句読点・ハイフンの違い）', input({ wanted: ['ASIAN KUNG-FU GENERATION'], acceptable: ['asiankungfu generation。'] })],
  ['バンドが31件', input({ wanted: Array.from({ length: 31 }, (_, i) => 'A' + i) })],
  ['バンド名が51文字', input({ wanted: [longArtist] })],
  ['バンド名が文字列でない', input({ wanted: [1] })],
  ['バンド名が空', input({ acceptable: [' '] })],
  ['ニックネームの途中に改行', input({ nickname: 'a\nb' })],
  ['ニックネームに右から左への記号（U+200F）', input({ nickname: 'a\u200fb' })],
  ['バンド名の途中にタブ', input({ wanted: ['a\tb'] })],
];
for (const [name, value] of INVALID) {
  test(`入力の検証：${name} → VALIDATION（書き込まない）`, () => {
    const { gas, login, save } = setup();
    const res = save(login(), value);
    assert.equal(res.ok, false);
    assert.equal(res.error.code, 'VALIDATION', JSON.stringify(res));
    assert.equal(gas.spreadsheet.sheets.length, 0);
  });
}

test('Revision の形式が不正なら BAD_REQUEST', () => {
  const { gas, login, save } = setup();
  const token = login();
  for (const rev of ['1', -1, 1.5, undefined, {}, true, 2 ** 53]) {
    assert.equal(gas.call('api_saveMyProfile', token, input(), rev).error.code, 'BAD_REQUEST');
  }
  assert.equal(save(token, input()).ok, true);
});

test('入力の上限ちょうどは受け付ける（文字数はコードポイントで数える）', () => {
  const { login, save } = setup();
  const res = save(
    login(),
    input({
      nickname: '😀'.repeat(20),
      instruments: Array.from({ length: 10 }, (_, i) => ({ name: '楽器' + i, level: 5 })),
      wanted: Array.from({ length: 30 }, (_, i) => 'W' + i),
      acceptable: ['あ'.repeat(50)],
      enrollmentYear: null,
    })
  );
  assert.equal(res.ok, true, JSON.stringify(res));
});

test('ニックネームは非公開でも必須。非公開なら最終確認日時は付かない', () => {
  const { login, save } = setup();
  const token = login();
  const empty = save(token, input({ nickname: ' ', published: false }));
  assert.equal(empty.ok, false);
  assert.equal(empty.error.code, 'VALIDATION');
  assert.match(empty.error.message, /ニックネームを入力してください/);
  const res = save(token, input({ nickname: 'たなか', published: false }));
  assert.equal(res.ok, true);
  assert.equal(res.data.profile.confirmedAt, null);
});

test('正規化：空白の整理、主要楽器名への統一。表示名には NFKC を使わない', () => {
  const { login, save } = setup();
  const res = save(
    login(),
    input({
      nickname: '  たなか　 ',
      instruments: [{ name: 'ｷﾞﾀｰ', level: 3 }, { name: ' Sax ', level: 2 }],
      wanted: ['℃-ute', 'Mrs.  GREEN   APPLE'],
      acceptable: [],
    })
  );
  assert.equal(res.ok, true, JSON.stringify(res));
  const p = res.data.profile;
  assert.equal(p.nickname, 'たなか');
  assert.deepEqual(plain(p.instruments), [{ name: 'ギター', level: 3 }, { name: 'Sax', level: 2 }]);
  assert.deepEqual(plain(p.wanted), ['℃-ute', 'Mrs. GREEN APPLE']);
});

test('数式・数値として解釈されない（数式インジェクション対策）', () => {
  const { gas, login, save, dump } = setup();
  const token = login();
  const nasty = ['=HYPERLINK("http://example.com","x")', '+1', '-1', '@SUM(1)', '0123', 'TRUE', "'quoted"];
  const res = save(token, input({ nickname: '=1+1', wanted: nasty, acceptable: [] }));
  assert.equal(res.ok, true, JSON.stringify(res));
  const all = dump('Profiles').flat().concat(dump('Settings').flat());
  assert.equal(all.some((v) => typeof v === 'string' && v.startsWith('#FORMULA:')), false);
  const p = gas.call('api_getMyProfile', token).data.profile;
  assert.equal(p.nickname, '=1+1');
  assert.deepEqual(plain(p.wanted), nasty);
});

test('掲示板：掲載対象だけを、公開してよい項目だけで返す', () => {
  const { gas, login, save, sheet, colOf } = setup();
  save(login(SUB_A, 'a@keio.jp'), input({ nickname: 'A' }));
  save(login(SUB_B, 'b@keio.jp'), input({ nickname: 'B', published: false }));
  save(login(SUB_C, 'c@keio.jp'), input({ nickname: 'C' }));
  // 管理者が C を非表示にする
  sheet('Profiles').getRange(4, colOf('Profiles', 'HiddenByAdmin') + 1).setValue(true);

  const res = gas.call('api_getBoard');
  assert.equal(res.ok, true);
  assert.deepEqual(plain(res.data.profiles.map((p) => p.nickname)), ['A']);
  assert.deepEqual(Object.keys(res.data.profiles[0]).sort(), ['acceptable', 'confirmedAt', 'enrollmentYear', 'instruments', 'nickname', 'wanted']);
  assert.match(res.data.profiles[0].confirmedAt, /^\d{4}-\d\d-\d\d$/);
  const json = JSON.stringify(res);
  for (const secret of [SUB_A, SUB_B, SUB_C, '@keio.jp', 'a@', 'UserId', 'Email']) {
    assert.equal(json.includes(secret), false, secret);
  }
});

test('掲示板：確認日時の新しい順', () => {
  const { gas, login, save } = setup();
  const revA = save(login(SUB_A), input({ nickname: 'A' })).data.profile.revision;
  gas.clock.advance(1000);
  save(login(SUB_B), input({ nickname: 'B' }));
  gas.clock.advance(1000);
  save(login(SUB_A), input({ nickname: 'A' }), revA);
  assert.deepEqual(plain(gas.call('api_getBoard').data.profiles.map((p) => p.nickname)), ['A', 'B']);
});

test('管理者の非表示（HiddenByAdmin）は本人の保存で解除されない', () => {
  const { gas, login, save, sheet, colOf } = setup();
  const token = login();
  save(token, input());
  sheet('Profiles').getRange(2, colOf('Profiles', 'HiddenByAdmin') + 1).setValue(true);
  const res = save(token, input({ published: true }), revOf_(gas, token));
  assert.equal(res.ok, true);
  assert.equal(res.data.profile.hiddenByAdmin, true);
  assert.equal(gas.call('api_getMyProfile', token).data.profile.hiddenByAdmin, true);
  assert.deepEqual(plain(gas.call('api_getBoard').data.profiles), []);
});

test('非公開にすると掲示板から消え、ConfirmedAt は変わらない', () => {
  const { gas, login, save } = setup();
  const token = login();
  const first = save(token, input()).data.profile;
  gas.clock.advance(3600 * 1000);
  const res = save(token, input({ published: false }), first.revision);
  assert.equal(res.data.profile.confirmedAt, first.confirmedAt);
  assert.equal(gas.call('api_getMyProfile', token).data.profile.confirmedAt, first.confirmedAt);
  assert.deepEqual(plain(gas.call('api_getBoard').data.profiles), []);
  // 再掲載すると確認日時が新しくなる
  const again = save(token, input({ published: true }), first.revision + 1).data.profile;
  assert.notEqual(again.confirmedAt, first.confirmedAt);
  assert.equal(gas.call('api_getBoard').data.profiles.length, 1);
});

test('管理者が列を並べ替えたり、メモ列を足したりしても動く', () => {
  const { gas, login, save, sheet, dump } = setup();
  const token = login();
  save(token, input());
  // 先頭にメモ列を挿入し、Nickname と Email の列を入れ替える
  const cells = sheet('Profiles').cells;
  cells[0].unshift('メモ');
  cells[1].unshift('部長に確認済み');
  const h = cells[0];
  const i = h.indexOf('Nickname');
  const j = h.indexOf('Email');
  for (const row of cells) [row[i], row[j]] = [row[j], row[i]];

  const res = save(token, input({ nickname: '並べ替え後' }), revOf_(gas, token));
  assert.equal(res.ok, true, JSON.stringify(res));
  const rows = dump('Profiles');
  assert.equal(rows[1][0], '部長に確認済み');
  assert.equal(rows[1][rows[0].indexOf('Nickname')], '並べ替え後');
  assert.equal(rows[1][rows[0].indexOf('Email')], 'taro@keio.jp');
  assert.equal(gas.call('api_getBoard').data.profiles[0].nickname, '並べ替え後');
});

test('見出しが足りなければ右端に足し、既存の列は動かさない', () => {
  const { gas, login, save, dump } = setup();
  const s = gas.spreadsheet.insertSheet('Profiles');
  s.getRange(1, 1, 1, 3).setValues([['メモ', 'UserId', 'Nickname']]);
  const res = save(login(), input());
  assert.equal(res.ok, true, JSON.stringify(res));
  const header = dump('Profiles')[0];
  assert.deepEqual(header.slice(0, 3), ['メモ', 'UserId', 'Nickname']);
  assert.deepEqual(plain(header.slice(3)), plain(gas.run('PROFILE_COLUMNS_')).filter((c) => c !== 'UserId' && c !== 'Nickname'));
});

test('管理者が手で壊した値は読み飛ばす（掲示板は止まらない）', () => {
  const { gas, login, save, sheet, colOf } = setup();
  const token = login();
  save(token, input());
  const s = sheet('Profiles');
  s.getRange(2, colOf('Profiles', 'Instruments') + 1).setValue('壊れた JSON');
  s.getRange(2, colOf('Profiles', 'WantedArtists') + 1).setValue("'" + JSON.stringify(['OK', 3, null, '']));
  const board = gas.call('api_getBoard');
  assert.equal(board.ok, true);
  assert.deepEqual(plain(board.data.profiles[0].instruments), []);
  assert.deepEqual(plain(board.data.profiles[0].wanted), ['OK']);
  // 公開欄が真偽値でなければ非公開として扱う
  s.getRange(2, colOf('Profiles', 'Published') + 1).setValue("'TRUE");
  assert.deepEqual(plain(gas.call('api_getBoard').data.profiles), []);
});

test('同じ UserId の行が重複していても掲示板には1件だけ出し、ログに UserId を出さない', () => {
  const { gas, login, save, sheet } = setup();
  save(login(), input());
  const s = sheet('Profiles');
  s.appendRow(s.getRange(2, 1, 1, s.getLastColumn()).getValues()[0].map((v) => (typeof v === 'string' ? "'" + v : v)));
  assert.equal(gas.call('api_getBoard').data.profiles.length, 1);
  assert.equal(save(login(), input({ nickname: '更新' }), revOf_(gas, login())).ok, true);
  const warn = gas.logs.filter((l) => l[0] === 'warn').map((l) => l[1]).join('\n');
  assert.match(warn, /duplicate UserId/);
  assert.equal(warn.includes(SUB_A), false);
});

test('Settings：管理者が変えた修練度の説明を返す。不正な値は初期値。保存しても上書きしない', () => {
  const { gas, login, save, sheet, dump } = setup();
  const token = login();
  save(token, input());
  const rows = dump('Settings');
  const s = sheet('Settings');
  s.getRange(rows.findIndex((r) => r[0] === 'Lv.3') + 1, 2).setValue('バンドで1曲通せる');
  s.getRange(rows.findIndex((r) => r[0] === 'Lv.4') + 1, 2).setValue('');
  save(token, input(), revOf_(gas, token));
  const labels = gas.call('api_getBoard').data.levelLabels;
  assert.equal(labels[2], 'バンドで1曲通せる');
  assert.equal(labels[3], '難しすぎなければ');
  assert.equal(dump('Settings').length, rows.length);
});

test('保存のレート制限（利用者ごと）', () => {
  const { gas, login, save } = setup();
  const token = login();
  const limit = gas.run('SAVE_RATE_LIMIT_');
  let rev = null;
  for (let i = 0; i < limit; i++) {
    const r = save(token, input(), rev);
    assert.equal(r.ok, true);
    rev = r.data.profile.revision;
  }
  assert.equal(save(token, input(), rev).error.code, 'RATE_LIMIT');
  // 他の利用者は影響を受けない
  assert.equal(save(login(SUB_B), input()).ok, true);
  gas.clock.advance(10 * 60 * 1000);
  assert.equal(save(token, input(), rev).ok, true);
});

test('ロックを取れなければ BUSY で、書き込まない', () => {
  const { gas, login, save } = setup();
  const token = login();
  let calls = 0;
  gas.context.LockService = {
    getScriptLock: () => ({
      // レート制限のロックは通し、保存のロックだけ取れない状況を作る
      tryLock: () => ++calls === 1,
      releaseLock: () => {},
    }),
  };
  const res = save(token, input());
  assert.equal(res.error.code, 'BUSY');
  assert.equal(gas.spreadsheet.sheets.length, 0);
});

test('見出しが重複していれば CONFIG エラーにし、非公開の値を返さない', () => {
  const { gas, login, save, sheet, colOf } = setup();
  const token = login();
  save(token, input({ nickname: 'たなか' }));
  // 管理者が誤って Email 列の見出しを Nickname に書き換えた（Email 列は Nickname 列より左にある）
  const emailCol = colOf('Profiles', 'Email');
  assert.ok(emailCol < colOf('Profiles', 'Nickname'));
  sheet('Profiles').getRange(1, emailCol + 1).setValue('Nickname');

  const board = gas.call('api_getBoard');
  assert.equal(board.ok, false);
  assert.equal(board.error.code, 'CONFIG');
  assert.equal(JSON.stringify(board).includes('@keio.jp'), false);
  assert.equal(gas.call('api_getMyProfile', token).error.code, 'CONFIG');
  // 見出しの検査は Revision の比較より前に行われる
  assert.equal(save(token, input(), 0).error.code, 'CONFIG');
  const err = gas.logs.filter((l) => l[0] === 'error').map((l) => l[1]).join('\n');
  assert.match(err, /duplicated headers: Nickname/);
  assert.equal(err.includes('@keio.jp'), false);
});

test('Settings の「説明」の見出しが重複していても掲示板は動く（保存は CONFIG）', () => {
  const { gas, login, save, sheet, dump } = setup();
  // 年次リセットが来た後（掲載開始日時を書く必要がある状態を作るため）
  gas.clock.advance(Date.parse('2028-05-01T00:00:00+09:00') - gas.clock.now());
  const token = login();
  save(token, input());
  sheet('Settings').getRange(1, dump('Settings')[0].length + 1).setValue('説明');
  assert.equal(gas.call('api_getBoard').ok, true);
  // 掲載開始日時を書く必要があるとき（Settings の値を消した）も、書けないまま掲示板は動く
  const s = sheet('Settings');
  const row = dump('Settings').findIndex((r) => r[0] === '掲載開始日時');
  s.getRange(row + 1, 2).setValue('');
  const board = gas.call('api_getBoard');
  assert.equal(board.ok, true);
  assert.equal(board.data.profiles.length, 1);
  assert.equal(dump('Settings')[row][1], '');
  assert.match(gas.logs.map((l) => l[1]).join('\n'), /掲載開始日時 was not written: CONFIG/);
  assert.equal(save(token, input({ nickname: '更新' }), revOf_(gas, token)).error.code, 'CONFIG');
});

test('読んでから書くまでに管理者が行を消して位置がずれたら、書かずに BUSY', () => {
  const { gas, login, save, sheet, dump, colOf } = setup();
  save(login(SUB_A), input({ nickname: 'A' }));
  const tokenB = login(SUB_B);
  const revB = save(tokenB, input({ nickname: 'B' })).data.profile.revision;
  const s = sheet('Profiles');
  const orig = s.getDataRange;
  // 保存処理がシートを読んだ直後に、管理者が A の行（2行目）を削除したことにする
  s.getDataRange = () => {
    const vals = orig().getValues();
    s.deleteRow(2);
    s.getDataRange = orig;
    return { getValues: () => vals };
  };
  const res = save(tokenB, input({ nickname: 'B2' }), revB);
  assert.equal(res.error.code, 'BUSY');
  const rows = dump('Profiles');
  assert.equal(rows.length, 2);
  assert.equal(rows[1][colOf('Profiles', 'UserId')], SUB_B);
  assert.equal(rows[1][colOf('Profiles', 'Nickname')], 'B');
  // 再試行すれば正しい行に書ける
  assert.equal(save(tokenB, input({ nickname: 'B2' }), revB).ok, true);
  assert.equal(dump('Profiles')[1][colOf('Profiles', 'Nickname')], 'B2');
});

test('#2 見出しを Email の上に貼り付けた（Email の見出しが無い）ら CONFIG。見出しを足して直そうともしない', () => {
  const { gas, login, save, sheet, dump, colOf } = setup();
  const token = login();
  const r = save(token, input({ nickname: 'たなか' })).data.profile.revision;
  // 管理者が Nickname の見出しを切り取り、Email の見出しの上に貼り付けた
  const s = sheet('Profiles');
  const emailCol = colOf('Profiles', 'Email');
  const nickCol = colOf('Profiles', 'Nickname');
  s.getRange(1, emailCol + 1).setValue('Nickname');
  s.getRange(1, nickCol + 1).setValue('');
  const headerBefore = plain(dump('Profiles')[0]);

  const board = gas.call('api_getBoard');
  assert.equal(board.error.code, 'CONFIG');
  assert.equal(JSON.stringify(board).includes('@keio.jp'), false);
  assert.equal(gas.call('api_getMyProfile', token).error.code, 'CONFIG');
  assert.equal(save(token, input(), r).error.code, 'CONFIG');
  assert.deepEqual(plain(dump('Profiles')[0]), headerBefore);
  assert.match(gas.logs.filter((l) => l[0] === 'error').map((l) => l[1]).join('\n'), /no header: Email/);
});

test('#3 足りない見出しは、見出しの無いメモ列より右に足す（メモを上書きせず、公開もしない）', () => {
  const { gas, login, save, sheet, dump, colOf } = setup();
  const tokenA = login(SUB_A);
  const revA = save(tokenA, input({ nickname: 'A' })).data.profile.revision;
  save(login(SUB_B), input({ nickname: 'B' }));
  const s = sheet('Profiles');
  const width = dump('Profiles')[0].length;
  // 管理者が Nickname の見出しを消し、右端の見出しの無い列にメモを書いた
  s.getRange(1, colOf('Profiles', 'Nickname') + 1).setValue('');
  s.getRange(2, width + 1).setValue('退部予定（メモ）');
  s.getRange(3, width + 1).setValue('連絡先 090-xxxx（メモ）');

  assert.equal(save(tokenA, input({ nickname: 'A2' }), revA).ok, true);
  const rows = dump('Profiles');
  assert.equal(rows[0][width], '');
  assert.equal(rows[1][width], '退部予定（メモ）');
  assert.equal(rows[2][width], '連絡先 090-xxxx（メモ）');
  assert.equal(rows[0][width + 1], 'Nickname');
  assert.equal(rows[1][width + 1], 'A2');
  const board = gas.call('api_getBoard');
  assert.deepEqual(plain(board.data.profiles.map((p) => p.nickname)), ['A2']);
  assert.equal(JSON.stringify(board).includes('メモ'), false);
});

test('#4 HiddenByAdmin が真偽値の FALSE でなければ（空欄・"TRUE" という文字列）掲示板に出さない', () => {
  const { gas, login, save, sheet, colOf } = setup();
  save(login(), input());
  const cell = sheet('Profiles').getRange(2, colOf('Profiles', 'HiddenByAdmin') + 1);
  for (const v of ['', "'TRUE", "'false", 0]) {
    cell.setValue(v);
    assert.deepEqual(plain(gas.call('api_getBoard').data.profiles), [], String(v));
  }
  cell.setValue(false);
  assert.equal(gas.call('api_getBoard').data.profiles.length, 1);
});

test('#5 UserId が数値に変わった行は掲示板に出さない', () => {
  const { gas, login, save, sheet, colOf } = setup();
  save(login(), input());
  sheet('Profiles').getRange(2, colOf('Profiles', 'UserId') + 1).setValue(Number(SUB_A));
  assert.deepEqual(plain(gas.call('api_getBoard').data.profiles), []);
  assert.equal(gas.call('api_getMyProfile', login()).data.profile, null);
});

test('#6 管理者が行を消した後に作り直しても、消す前の画面からの保存は CONFLICT', () => {
  const { gas, login, save, sheet, dump, colOf } = setup();
  const token = login();
  const oldRev = save(token, input({ nickname: '古い画面' })).data.profile.revision;
  sheet('Profiles').deleteRow(2);
  gas.clock.advance(60 * 1000);
  const newRev = save(token, input({ nickname: '新しい画面' }), null).data.profile.revision;
  assert.notEqual(newRev, oldRev);
  assert.equal(save(token, input({ nickname: '古い画面' }), oldRev).error.code, 'CONFLICT');
  assert.equal(dump('Profiles')[1][colOf('Profiles', 'Nickname')], '新しい画面');
});

test('#7 Revision のセルが数値でなければ（TRUE など）型変換せず 0 とみなし、古い画面の Revision と一致させない', () => {
  const { gas, login, save, sheet, colOf } = setup();
  const token = login();
  save(token, input());
  sheet('Profiles').getRange(2, colOf('Profiles', 'Revision') + 1).setValue(true);
  assert.equal(save(token, input(), 1).error.code, 'CONFLICT');
  assert.equal(gas.call('api_getMyProfile', token).data.profile.revision, 0);
  gas.clock.advance(1000);
  const res = save(token, input(), 0);
  assert.equal(res.ok, true);
  assert.equal(res.data.profile.revision, gas.clock.now());
});

test('#8 Settings の「値」の見出しが重複していれば、掲示板・編集画面・保存を止める（掲載開始日時を読めないため）', () => {
  const { gas, login, save, sheet, dump } = setup();
  const token = login();
  save(token, input());
  const rev = revOf_(gas, token);
  sheet('Settings').getRange(1, dump('Settings')[0].length + 1).setValue('値');
  const before = plain(dump('Settings'));
  assert.equal(gas.call('api_getBoard').error.code, 'CONFIG');
  assert.equal(gas.call('api_getMyProfile', token).error.code, 'CONFIG');
  assert.equal(save(token, input({ nickname: '更新' }), rev, null).error.code, 'CONFIG');
  assert.deepEqual(plain(dump('Settings')), before);
  assert.match(gas.logs.filter((l) => l[0] === 'error').map((l) => l[1]).join('\n'), /Settings.*duplicated headers: 値/);
});

test('#9 範囲外の日時（+275760年など）が入っていても掲示板は止まらず、その行は出さない', () => {
  const { gas, login, save, sheet, colOf } = setup();
  save(login(SUB_A), input({ nickname: 'A' }));
  save(login(SUB_B), input({ nickname: 'B' }));
  const s = sheet('Profiles');
  s.getRange(2, colOf('Profiles', 'ConfirmedAt') + 1).setValue("'+275760-09-13T00:00:00.000Z");
  s.getRange(3, colOf('Profiles', 'CreatedAt') + 1).setValue("'1999-12-31T23:59:59Z");
  const board = gas.call('api_getBoard');
  assert.equal(board.ok, true, JSON.stringify(board));
  assert.deepEqual(plain(board.data.profiles.map((p) => p.nickname)), ['B']);
  assert.equal(gas.call('api_getMyProfile', login(SUB_B)).data.profile.createdAt, null);
});

test('#10 "Constructor" "__proto__" などの名前も受け付ける', () => {
  const { login, save } = setup();
  const res = save(
    login(),
    input({
      instruments: [{ name: 'constructor', level: 1 }, { name: 'toString', level: 2 }],
      wanted: ['Constructor', '__proto__'],
      acceptable: ['hasOwnProperty'],
    })
  );
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.deepEqual(plain(res.data.profile.instruments), [{ name: 'constructor', level: 1 }, { name: 'toString', level: 2 }]);
  assert.deepEqual(plain(res.data.profile.wanted), ['Constructor', '__proto__']);
});

test('#11 前後の改行・空白は取り除く（途中の改行は拒否する。入力の検証の一覧を参照）', () => {
  const { login, save } = setup();
  const res = save(login(), input({ nickname: '\n たなか\r\n', wanted: ['\tKing Gnu\n'], acceptable: [] }));
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.data.profile.nickname, 'たなか');
  assert.deepEqual(plain(res.data.profile.wanted), ['King Gnu']);
});

test('#1 読んでから書くまでに管理者が列を挿入したら、書かずに BUSY', () => {
  const { gas, login, save, sheet, dump, colOf } = setup();
  const token = login();
  const r = save(token, input({ nickname: '前' })).data.profile.revision;
  const s = sheet('Profiles');
  const orig = s.getDataRange;
  // 保存処理がシートを読んだ直後に、管理者が先頭に列を挿入したことにする
  s.getDataRange = () => {
    const vals = orig().getValues();
    s.cells.forEach((row) => row.unshift(''));
    s.getDataRange = orig;
    return { getValues: () => vals };
  };
  assert.equal(save(token, input({ nickname: '後' }), r).error.code, 'BUSY');
  const rows = dump('Profiles');
  assert.equal(rows[1][colOf('Profiles', 'Nickname')], '前');
  assert.equal(rows[1][colOf('Profiles', 'Email')], 'taro@keio.jp');
  assert.equal(rows[1].filter((v) => v === 'taro@keio.jp').length, 1);
});

/** 本人の今の Revision（画面に読み込んだときの値）。 */
function revOf_(gas, token) {
  return gas.call('api_getMyProfile', token).data.profile.revision;
}

test('入力候補：掲示板に出ている他の部員のバンド名だけを返し、本人の分は含めない', () => {
  const { gas, login, save } = setup();
  const a = login(SUB_A, 'a@keio.jp');
  const revA = save(a, input({ nickname: 'A', wanted: ['適当な文字列', '東京事変'], acceptable: [] })).data.profile.revision;
  save(login(SUB_B, 'b@keio.jp'), input({ nickname: 'B', wanted: ['東京事変'], acceptable: ['ヨルシカ'] }));
  save(login(SUB_C, 'c@keio.jp'), input({ nickname: 'C', wanted: ['非公開の人'], acceptable: [], published: false }));
  // 本人：自分の名前（適当な文字列）は含まれない。非公開の C も含まれない
  assert.deepEqual(plain(gas.call('api_getMyProfile', a).data.otherArtists), ['東京事変', 'ヨルシカ']);
  // 本人が消して保存しても、他人の候補は変わらない
  save(a, input({ nickname: 'A', wanted: [], acceptable: [] }), revA);
  assert.deepEqual(plain(gas.call('api_getMyProfile', a).data.otherArtists), ['東京事変', 'ヨルシカ']);
  // 他の部員から見ると、A の名前は掲示板に出ている間だけ候補になる
  assert.deepEqual(plain(gas.call('api_getMyProfile', login(SUB_B, 'b@keio.jp')).data.otherArtists), []);
});

test('Blacklist：保存で見出しだけのシートを作る', () => {
  const { login, save, dump } = setup();
  save(login(), input());
  assert.deepEqual(plain(dump('Blacklist')), [['メールアドレス', 'メモ']]);
});

test('Blacklist：アドレスのある部員は、本人の設定にかかわらず掲示板と入力候補に出ず、行は書き換えない', () => {
  const { gas, login, save, sheet, dump, colOf } = setup();
  const a = login(SUB_A, 'a@keio.jp');
  const b = login(SUB_B, 'b@keio.jp');
  const revA = save(a, input({ nickname: 'A', wanted: ['Aだけの名前'], acceptable: [] })).data.profile.revision;
  save(b, input({ nickname: 'B', wanted: ['東京事変'], acceptable: [] }));
  const rowA = () => dump('Profiles')[1];

  // 全角・大文字・前後の空白があっても同じアドレスとみなす
  sheet('Blacklist').getRange(2, 1, 1, 2).setValues([['  Ａ@KEIO.JP ', '迷惑行為']]);
  assert.deepEqual(plain(gas.call('api_getBoard').data.profiles.map((p) => p.nickname)), ['B']);
  assert.deepEqual(plain(gas.call('api_getMyProfile', b).data.otherArtists), []);
  // 本人には「管理者の判断で非表示」と伝わる（行の HiddenByAdmin・Published は変えない）
  assert.equal(gas.call('api_getMyProfile', a).data.profile.hiddenByAdmin, true);
  const saved = save(a, input({ nickname: 'A', wanted: ['Aだけの名前'], acceptable: [] }), revA);
  assert.equal(saved.ok, true);
  assert.equal(saved.data.profile.hiddenByAdmin, true);
  assert.equal(rowA()[colOf('Profiles', 'HiddenByAdmin')], false);
  assert.equal(rowA()[colOf('Profiles', 'Published')], true);
  assert.deepEqual(plain(gas.call('api_getBoard').data.profiles.map((p) => p.nickname)), ['B']);
  // 公開の取得結果にアドレスは出ない
  assert.equal(JSON.stringify(gas.call('api_getBoard')).includes('@'), false);

  // アドレスを消せば元に戻る
  sheet('Blacklist').getRange(2, 1, 1, 2).setValues([['', '']]);
  assert.deepEqual(plain(gas.call('api_getBoard').data.profiles.map((p) => p.nickname)).sort(), ['A', 'B']);
  assert.equal(gas.call('api_getMyProfile', a).data.profile.hiddenByAdmin, false);
  assert.deepEqual(plain(gas.call('api_getMyProfile', b).data.otherArtists), ['Aだけの名前']);
});

test('Blacklist：見出しが壊れていれば、推測で読まずに掲示板と保存を止める', () => {
  const { gas, login, save, sheet, dump } = setup();
  save(login(SUB_A, 'a@keio.jp'), input({ nickname: 'A' }));
  // 見出しの行を消して、アドレスを1行目から書いた
  sheet('Blacklist').getRange(1, 1, 1, 2).setValues([['a@keio.jp', '']]);
  assert.equal(gas.call('api_getBoard').error.code, 'CONFIG');
  // データの行があるのに「メールアドレス」の見出しが無い
  sheet('Blacklist').getRange(1, 1, 2, 2).setValues([['アドレス', 'メモ'], ['a@keio.jp', '']]);
  assert.equal(gas.call('api_getBoard').error.code, 'CONFIG');
  // 保存も止まり、見出しを勝手に足さない（足すと空の列が見出しになり、誰も外れなくなる）
  const before = plain(dump('Blacklist'));
  assert.equal(save(login(SUB_B, 'b@keio.jp'), input({ nickname: 'B' })).error.code, 'CONFIG');
  assert.deepEqual(plain(dump('Blacklist')), before);
  assert.equal(gas.call('api_getBoard').error.code, 'CONFIG');
  // 見出しを直せば戻る（A は載っているので出ない）
  sheet('Blacklist').getRange(1, 1, 1, 1).setValues([['メールアドレス']]);
  assert.deepEqual(plain(gas.call('api_getBoard').data.profiles), []);
});
