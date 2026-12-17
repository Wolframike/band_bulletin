'use strict';
/**
 * 年度リセット・追加リセット（src/Reset.js、仕様書 §8、docs/decisions.md ADR-011）のテスト。
 * 時刻はハーネスの時計（Date.now）を動かして確かめる。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadGas } = require('./gas-harness');

const SUB_A = '108123456789012345678';
const SUB_B = '108999999999999999999';
const plain = (x) => JSON.parse(JSON.stringify(x));
const ms = (iso) => Date.parse(iso);

const input = (o = {}) =>
  Object.assign(
    {
      nickname: 'たなか',
      enrollmentYear: 2025,
      instruments: [{ name: 'ギター', level: 3 }],
      wanted: ['東京事変'],
      acceptable: [],
      published: true,
    },
    o
  );

function setup(startIso = '2028-03-31T12:00:00+09:00') {
  const gas = loadGas({ props: { SPREADSHEET_ID: 'SPREADSHEET-ID' } });
  const at = (iso) => gas.clock.advance(ms(iso) - gas.clock.now());
  at(startIso);
  const login = (sub = SUB_A, email = 'taro@keio.jp') =>
    gas.run(`createSession_(${JSON.stringify({ sub, email, hd: 'keio.jp' })}).token`);
  const mine = (token) => gas.call('api_getMyProfile', token);
  /** 編集画面を開いて（api_getMyProfile）、その画面から保存する。 */
  const saveFresh = (token, o = {}) => {
    const m = mine(token).data;
    return gas.call('api_saveMyProfile', token, input(o), m.profile ? m.profile.revision : null, m.listingStart);
  };
  const names = () => plain(gas.call('api_getBoard').data.profiles.map((p) => p.nickname));
  const sheet = (name) => gas.spreadsheet.getSheetByName(name);
  const dump = (name) => sheet(name).getDataRange().getValues();
  /** Settings の項目の行（1始まり）。無ければ足す。 */
  const settingRow = (key) => {
    const rows = dump('Settings');
    let i = rows.findIndex((r) => r[0] === key);
    if (i < 0) {
      i = rows.length;
      sheet('Settings').getRange(i + 1, 1, 1, 2).setValues([[key, '']]);
    }
    return i + 1;
  };
  const setSetting = (key, value) => sheet('Settings').getRange(settingRow(key), 2).setValue(value);
  const getSetting = (key) => dump('Settings').find((r) => r[0] === key)[1];
  const errors = () => gas.logs.filter((l) => l[0] === 'error').map((l) => l[1]).join('\n');
  return { gas, at, login, mine, saveFresh, names, sheet, dump, settingRow, setSetting, getSetting, errors };
}

test('日時の読み取り：日本時間として読み、存在しない日時は null', () => {
  const { gas } = setup();
  const p = (s) => gas.run(`parseJstDateTime_(${JSON.stringify(s)})`);
  assert.equal(p('2027-01-15 00:00'), ms('2027-01-15T00:00:00+09:00'));
  assert.equal(p('2027/1/15 9:05:30'), ms('2027-01-15T09:05:30+09:00'));
  assert.equal(p(' 2027-01-15 '), ms('2027-01-15T00:00:00+09:00'));
  assert.equal(p('2027-01-15T23:59'), ms('2027-01-15T23:59:00+09:00'));
  for (const bad of ['', '2027-02-29', '2027-02-30', '2027-13-01', '2027-01-15 24:00', '2027-01-15 10:60', '15/01/2027', '2027年1月15日', 'R9.1.15', '1999-12-31 00:00', '2027-01-15 00:00 +09:00']) {
    assert.equal(p(bad), null, bad);
  }
  assert.equal(p('2028-02-29'), ms('2028-02-29T00:00:00+09:00'));
  // 書いた形は、読むと同じ値に戻る
  const t = ms('2027-04-01T00:00:00+09:00');
  assert.equal(gas.run(`formatJstDateTime_(${t})`), '2027-04-01 00:00:00');
  assert.equal(p(gas.run(`formatJstDateTime_(${t})`)), t);
});

test('月日の読み取り：04-01・4/1・日付の表示（月日だけ使う）。2月29日と読めない値は null', () => {
  const { gas } = setup();
  const p = (s) => plain(gas.run(`parseMonthDay_(${JSON.stringify(s)})`));
  assert.deepEqual(p('04-01'), { month: 4, day: 1 });
  assert.deepEqual(p('4/1'), { month: 4, day: 1 });
  assert.deepEqual(p('2026/04/01'), { month: 4, day: 1 });
  assert.deepEqual(p('2026/04/01 0:00:00'), { month: 4, day: 1 });
  assert.deepEqual(p('12-31'), { month: 12, day: 31 });
  for (const bad of ['', '02-29', '04-31', '13-01', '0-1', '4月1日', 'abc']) assert.equal(p(bad), null, bad);
});

test('境目：3月31日 23:59:59 に確認したものは、4月1日 0:00（日本時間）に掲示板から外れる。データは消さない', () => {
  const { gas, at, login, mine, saveFresh, names, dump, getSetting } = setup('2028-03-31T23:59:59+09:00');
  assert.equal(saveFresh(login()).ok, true);
  assert.deepEqual(names(), ['たなか']);

  at('2028-03-31T23:59:59.999+09:00');
  assert.deepEqual(names(), ['たなか']);
  assert.equal(mine(login()).data.profile.expired, false);

  at('2028-04-01T00:00:00+09:00');
  assert.deepEqual(names(), []);
  const m = mine(login()).data;
  assert.equal(m.profile.expired, true);
  assert.equal(m.profile.published, true);
  assert.equal(m.listingStart, '2028-04-01T00:00:00+09:00');
  // 一度効いたリセットを Settings に書く。Profiles の行は変えない
  assert.equal(getSetting('掲載開始日時'), '2028-04-01 00:00:00');
  const rows = dump('Profiles');
  const row = Object.fromEntries(rows[0].map((h, i) => [h, rows[1][i]]));
  assert.equal(row.Published, true);
  assert.equal(row.Nickname, 'たなか');
});

test('2027年4月1日の年次リセットは行わず、2028年4月1日から毎年行う（ANNUAL_RESET_FIRST_YEAR_）', () => {
  const { gas, at, login, mine, saveFresh, names, getSetting } = setup('2026-12-20T12:00:00+09:00');
  assert.equal(gas.run('ANNUAL_RESET_FIRST_YEAR_'), 2028);
  assert.equal(saveFresh(login()).ok, true);
  assert.equal(mine(login()).data.listingStart, null);
  at('2027-04-01T00:00:00+09:00');
  assert.deepEqual(names(), ['たなか']);
  assert.equal(mine(login()).data.profile.expired, false);
  at('2028-03-31T23:59:59+09:00');
  assert.deepEqual(names(), ['たなか']);
  assert.equal(getSetting('掲載開始日時'), '');
  at('2028-04-01T00:00:00+09:00');
  assert.deepEqual(names(), []);
  assert.equal(getSetting('掲載開始日時'), '2028-04-01 00:00:00');
  at('2029-04-01T00:00:00+09:00');
  assert.equal(mine(login()).data.listingStart, '2029-04-01T00:00:00+09:00');
});

test('2028年より前でも、追加リセットは効く', () => {
  const { at, login, saveFresh, names, setSetting } = setup('2026-12-20T12:00:00+09:00');
  assert.equal(saveFresh(login()).ok, true);
  setSetting('追加リセット日時', "'2027-01-10 00:00");
  at('2027-01-10T00:00:00+09:00');
  assert.deepEqual(names(), []);
});

test('日本時間で判定する：4月1日 0:00 JST は 3月31日 15:00 UTC', () => {
  const { at, login, saveFresh, names } = setup('2028-03-31T14:59:00Z');
  assert.equal(saveFresh(login()).ok, true);
  at('2028-03-31T14:59:59Z');
  assert.deepEqual(names(), ['たなか']);
  at('2028-03-31T15:00:00Z');
  assert.deepEqual(names(), []);
});

test('再掲載：リセットの後に開いた画面から、変更なしで保存すれば掲示板に戻る', () => {
  const { gas, at, login, mine, saveFresh, names } = setup();
  assert.equal(saveFresh(login()).ok, true);
  at('2028-04-02T10:00:00+09:00');
  const token = login();
  const before = mine(token).data;
  assert.equal(before.profile.expired, true);
  // 以前の内容を読み込める（仕様書 §8.3）
  assert.equal(before.profile.nickname, 'たなか');
  const res = gas.call('api_saveMyProfile', token, input(), before.profile.revision, before.listingStart);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.data.profile.expired, false);
  assert.equal(res.data.profile.confirmedAt, '2028-04-02T10:00:00+09:00');
  assert.deepEqual(names(), ['たなか']);
  assert.equal(mine(token).data.profile.expired, false);
});

test('古い画面：リセットの前に開いた画面から公開で保存すると RESET。何も書かない', () => {
  const { gas, at, login, mine, saveFresh, names, dump } = setup();
  assert.equal(saveFresh(login()).ok, true);
  const token = login();
  const old = mine(token).data;
  // 2028年4月1日より前は、年次リセットが1度も来ていない（ANNUAL_RESET_FIRST_YEAR_）
  assert.equal(old.listingStart, null);
  at('2028-04-01T00:30:00+09:00');
  const token2 = login();
  const beforeRows = plain(dump('Profiles'));
  const res = gas.call('api_saveMyProfile', token2, input({ nickname: '変更' }), old.profile.revision, old.listingStart);
  assert.equal(res.error.code, 'RESET');
  assert.deepEqual(plain(dump('Profiles')), beforeRows);
  assert.deepEqual(names(), []);
  // 更新前の画面（掲載開始日時を送らない）からも同じ
  assert.equal(gas.call('api_saveMyProfile', token2, input(), old.profile.revision).error.code, 'RESET');
  // 非公開での保存は掲示板に載らないので、そのまま保存できる
  const res2 = gas.call('api_saveMyProfile', token2, input({ published: false }), old.profile.revision, old.listingStart);
  assert.equal(res2.ok, true, JSON.stringify(res2));
  assert.equal(res2.data.profile.expired, false);
  assert.deepEqual(names(), []);
});

test('未登録の人：リセットの後に開いた画面からの保存で、そのまま掲載される（空のフォームから）', () => {
  const { at, login, mine, saveFresh, names } = setup();
  at('2028-04-05T12:00:00+09:00');
  const token = login(SUB_B, 'hanako@keio.jp');
  assert.equal(mine(token).data.profile, null);
  assert.equal(saveFresh(token, { nickname: 'はなこ' }).ok, true);
  assert.deepEqual(names(), ['はなこ']);
});

test('追加リセット：未来の日時はその時刻から効く。効いた後に行を消しても、年次リセットを無効にしても戻らない', () => {
  const { at, login, mine, saveFresh, names, setSetting, getSetting, sheet, settingRow } = setup('2027-05-01T12:00:00+09:00');
  assert.equal(saveFresh(login()).ok, true);
  setSetting('追加リセット日時', "'2027-06-15 09:00");
  at('2027-06-15T08:59:59+09:00');
  assert.deepEqual(names(), ['たなか']);
  at('2027-06-15T09:00:00+09:00');
  assert.deepEqual(names(), []);
  assert.equal(getSetting('掲載開始日時'), '2027-06-15 09:00:00');
  assert.equal(mine(login()).data.listingStart, '2027-06-15T09:00:00+09:00');

  // 管理者が追加リセットの行を消し、年次リセットを無効にしても、古いプロフィールは戻らない（仕様書 §8.5）
  sheet('Settings').getRange(settingRow('追加リセット日時'), 2).setValue('');
  setSetting('年次リセット', "'無効");
  at('2027-06-20T00:00:00+09:00');
  assert.deepEqual(names(), []);
  assert.equal(getSetting('掲載開始日時'), '2027-06-15 09:00:00');
});

test('追加リセット：複数の行。来ていない行は無視し、来た中で最も新しい日時を使う', () => {
  const { at, login, saveFresh, names, sheet, dump, getSetting } = setup('2027-05-01T12:00:00+09:00');
  assert.equal(saveFresh(login()).ok, true);
  const s = sheet('Settings');
  const n = dump('Settings').length;
  s.getRange(n + 1, 1, 3, 2).setValues([
    ['追加リセット日時', "'2027-05-10 00:00"],
    ['追加リセット日時', "'2027-07-01 00:00"],
    ['追加リセット日時', "'2027-05-20 00:00"],
  ]);
  at('2027-05-25T00:00:00+09:00');
  assert.deepEqual(names(), []);
  assert.equal(getSetting('掲載開始日時'), '2027-05-20 00:00:00');
});

test('取り消し：管理者がリセットの行を消し、掲載開始日時を前の日時に書き換えれば戻る', () => {
  const { at, login, saveFresh, names, setSetting, sheet, settingRow, getSetting } = setup('2027-05-01T12:00:00+09:00');
  assert.equal(saveFresh(login()).ok, true);
  // 間違って過去の日時（今日）を書いてしまい、すぐ効いた
  at('2027-05-02T10:00:00+09:00');
  setSetting('追加リセット日時', "'2027-05-02 09:00");
  assert.deepEqual(names(), []);
  assert.equal(getSetting('掲載開始日時'), '2027-05-02 09:00:00');
  // 取り消す：リセットの行を消してから、掲載開始日時を前の値に戻す
  sheet('Settings').getRange(settingRow('追加リセット日時'), 2).setValue('');
  setSetting('掲載開始日時', "'2027-04-01 00:00:00");
  assert.deepEqual(names(), ['たなか']);
  assert.equal(getSetting('掲載開始日時'), '2027-04-01 00:00:00');
});

test('Sheets が日時の値に変えたセル（表示は 2027/06/15 9:00:00）も、表示どおり日本時間として読む', () => {
  const { at, login, saveFresh, names, setSetting, getSetting } = setup('2027-05-01T12:00:00+09:00');
  assert.equal(saveFresh(login()).ok, true);
  setSetting('追加リセット日時', new Date(ms('2027-06-15T09:00:00+09:00')));
  // 年次リセット日も日付に変わっている（月日だけ使う）
  setSetting('年次リセット日', new Date(ms('2026-04-01T00:00:00+09:00')));
  at('2027-06-15T09:00:00+09:00');
  assert.deepEqual(names(), []);
  assert.equal(getSetting('掲載開始日時'), '2027-06-15 09:00:00');
});

test('年次リセット日を変えられる。「無効」で、リセットが1度も来ていなければ期限で外さない', () => {
  const { gas, at, login, saveFresh, names, setSetting } = setup('2028-05-01T12:00:00+09:00');
  assert.equal(saveFresh(login()).ok, true);
  setSetting('年次リセット日', "'05-02");
  at('2028-05-02T00:00:00+09:00');
  assert.deepEqual(names(), []);

  const g2 = setup('2027-05-01T12:00:00+09:00');
  assert.equal(g2.saveFresh(g2.login()).ok, true);
  g2.setSetting('年次リセット', "'無効");
  g2.setSetting('掲載開始日時', '');
  g2.at('2028-05-01T00:00:00+09:00');
  assert.equal(g2.gas.run('listingStartMs_(readSettings_(getSpreadsheet_()).reset, Date.now())'), null);
  assert.deepEqual(g2.names(), ['たなか']);
  assert.equal(gas.call('api_getBoard').ok, true);
});

test('掲載開始日時が未来でも、来た追加リセットは記録され、行を消しても戻らない。リセットが1度も来ていなければ、未来の値はその時刻に効く', () => {
  const { at, login, saveFresh, names, setSetting, getSetting } = setup('2027-01-10T12:00:00+09:00');
  assert.equal(saveFresh(login()).ok, true);
  setSetting('掲載開始日時', "'2027-06-01 00:00:00");
  setSetting('追加リセット日時', "'2027-01-15 00:00");
  at('2027-01-20T00:00:00+09:00');
  assert.deepEqual(names(), []);
  assert.equal(getSetting('掲載開始日時'), '2027-01-15 00:00:00');
  setSetting('追加リセット日時', '');
  assert.deepEqual(names(), []);

  // 未来の値より前に来たリセットが他に無ければ、上書きするものが無いので、未来の値はその時刻に効く（docs/admin.md に書いてある）
  setSetting('掲載開始日時', "'2027-06-01 00:00:00");
  assert.equal(saveFresh(login(), { nickname: '再掲載' }).ok, true);
  at('2027-05-31T23:59:59+09:00');
  assert.deepEqual(names(), ['再掲載']);
  at('2027-06-01T00:00:00+09:00');
  assert.deepEqual(names(), []);
});

test('ロックを待つ間に他の実行が新しいリセットを書いたら、古い日時で上書きしない', () => {
  const { gas, at, login, saveFresh, names, sheet, setSetting, getSetting } = setup('2027-01-10T12:00:00+09:00');
  assert.equal(saveFresh(login()).ok, true);
  // 01-15 のリセットはまだ記録されていない（その後に読み取りが無い）。10:00 のリセットも書いておく
  setSetting('追加リセット日時', "'2027-01-15 00:00");
  sheet('Settings').appendRow(['追加リセット日時', "'2027-01-20 10:00", '']);
  at('2027-01-20T09:59:59+09:00');
  // ロックを待つ2秒の間に 10:00 の追加リセットが来て、他の実行がそれを書いた、という状況を作る
  const orig = gas.context.LockService.getScriptLock;
  gas.context.LockService.getScriptLock = () => ({
    tryLock: () => {
      at('2027-01-20T10:00:01+09:00');
      setSetting('掲載開始日時', "'2027-01-20 10:00:00");
      return true;
    },
    waitLock: () => {},
    releaseLock: () => {},
  });
  names();
  gas.context.LockService.getScriptLock = orig;
  assert.equal(getSetting('掲載開始日時'), '2027-01-20 10:00:00');
});

test('保存の途中でリセットの時刻が来ても、確認日時は掲載開始日時を求めた時刻にする（古い画面の確認をすり抜けない）', () => {
  const { gas, at, login, mine, saveFresh, names, sheet, setSetting } = setup('2027-01-14T12:00:00+09:00');
  assert.equal(saveFresh(login()).ok, true);
  setSetting('追加リセット日時', "'2027-01-15 00:00");
  at('2027-01-14T23:59:59.999+09:00');
  const token = login();
  const m = mine(token).data;
  assert.equal(m.listingStart, null);
  // 書く直前の確かめ（本人の行の UserId の読み取り）の時点で、リセットの時刻を過ぎたことにする
  const s = sheet('Profiles');
  const orig = s.getRange;
  let moved = false;
  s.getRange = (r, c, nr, nc) => {
    if (nr === undefined && !moved) { moved = true; at('2027-01-15T00:00:00.000+09:00'); }
    return orig(r, c, nr, nc);
  };
  const res = gas.call('api_saveMyProfile', token, input({ nickname: 'すり抜け' }), m.profile.revision, m.listingStart);
  s.getRange = orig;
  assert.equal(res.ok, true);
  assert.equal(moved, true);
  assert.equal(res.data.profile.confirmedAt, '2027-01-14T23:59:59+09:00');
  at('2027-01-15T00:00:01+09:00');
  assert.deepEqual(names(), []);
});

test('読めない値：追加リセット日時は無視、年次リセット日は 04-01、どちらもログに出す', () => {
  const { at, login, saveFresh, names, setSetting, errors } = setup('2027-05-01T12:00:00+09:00');
  assert.equal(saveFresh(login()).ok, true);
  setSetting('追加リセット日時', "'2027年5月10日");
  setSetting('年次リセット日', "'02-29");
  at('2027-05-11T00:00:00+09:00');
  assert.deepEqual(names(), ['たなか']);
  assert.match(errors(), /追加リセット日時 row could not be read/);
  assert.match(errors(), /年次リセット日 could not be read/);
  at('2028-04-01T00:00:00+09:00');
  assert.deepEqual(names(), []);
});

test('掲載開始日時が未来なら使わず、来たリセットで上書きする。読めない値も、求めた日時で上書きする', () => {
  const { at, login, saveFresh, names, setSetting, getSetting, errors } = setup('2028-05-01T12:00:00+09:00');
  assert.equal(saveFresh(login()).ok, true);
  // 未来の値を使うと、今保存した人も出なくなる
  setSetting('掲載開始日時', "'2099-01-01 00:00:00");
  assert.deepEqual(names(), ['たなか']);
  assert.match(errors(), /掲載開始日時 is in the future/);
  // 2028年4月1日の年次リセットは来ているので、その日時で上書きする
  assert.equal(getSetting('掲載開始日時'), '2028-04-01 00:00:00');
  assert.equal(saveFresh(login(), { nickname: '更新' }).ok, true);
  assert.deepEqual(names(), ['更新']);

  setSetting('掲載開始日時', "'よくわからない");
  assert.deepEqual(names(), ['更新']);
  assert.equal(getSetting('掲載開始日時'), '2028-04-01 00:00:00');
  assert.match(errors(), /掲載開始日時 could not be read/);
});

test('入力候補：期限切れのプロフィールのアーティスト名は出さない', () => {
  const { gas, at, login, mine, saveFresh } = setup();
  assert.equal(saveFresh(login(SUB_B, 'hanako@keio.jp'), { nickname: 'はなこ', wanted: ['ヨルシカ'] }).ok, true);
  const a = login(SUB_A);
  assert.deepEqual(plain(mine(a).data.otherArtists), ['ヨルシカ']);
  at('2028-04-01T00:00:00+09:00');
  assert.deepEqual(plain(mine(login(SUB_A)).data.otherArtists), []);
  assert.equal(gas.call('api_getBoard').data.profiles.length, 0);
});

test('読み取りでロックを取るのは、掲載開始日時を書く必要があるときだけ。Settings が無ければ書かず、シートも作らない', () => {
  const { gas, at, login, saveFresh, names } = setup();
  let locks = 0;
  const orig = gas.context.LockService.getScriptLock;
  gas.context.LockService.getScriptLock = () => {
    locks++;
    return orig();
  };
  // シートが無い状態の読み取り
  assert.deepEqual(names(), []);
  assert.equal(gas.spreadsheet.sheets.length, 0);
  assert.equal(locks, 0);

  assert.equal(saveFresh(login()).ok, true);
  locks = 0;
  names();
  names();
  assert.equal(locks, 0);
  at('2028-04-01T00:00:00+09:00');
  names();
  assert.equal(locks, 1);
  names();
  gas.call('api_getBoard');
  assert.equal(locks, 1);
});

test('Settings の掲載開始日時の行が無い（バージョン9で作ったシート）なら、読み取りで行を足して書く', () => {
  const { gas, login, saveFresh, sheet, dump, getSetting } = setup('2028-05-01T12:00:00+09:00');
  assert.equal(saveFresh(login()).ok, true);
  const rows = dump('Settings');
  const i = rows.findIndex((r) => r[0] === '掲載開始日時');
  sheet('Settings').deleteRow(i + 1);
  assert.equal(dump('Settings').some((r) => r[0] === '掲載開始日時'), false);
  assert.equal(gas.call('api_getBoard').ok, true);
  assert.equal(getSetting('掲載開始日時'), '2028-04-01 00:00:00');
});

test('書く直前に管理者が行を動かしていたら、掲載開始日時を書かない（他の項目を上書きしない）', () => {
  const { gas, at, login, saveFresh, sheet, dump, getSetting } = setup();
  assert.equal(saveFresh(login()).ok, true);
  at('2028-04-01T00:00:00+09:00');
  const s = sheet('Settings');
  const orig = s.getRange;
  // 書く直前の確かめ（1つのセルの読み取り）で、別の項目が見えたことにする
  s.getRange = (r, c, nr, nc) => {
    const range = orig(r, c, nr, nc);
    if (nr === undefined && c === 1 && dump('Settings')[r - 1][0] === '掲載開始日時') {
      return Object.assign({}, range, { getValue: () => 'Lv.1' });
    }
    return range;
  };
  assert.equal(gas.call('api_getBoard').ok, true);
  s.getRange = orig;
  // 2028年4月1日より前に保存したので、まだ何も書かれていない
  assert.equal(getSetting('掲載開始日時'), '');
  assert.equal(getSetting('Lv.1'), 'さっき始めた');
  assert.match(gas.logs.map((l) => l[1]).join('\n'), /掲載開始日時 was not written because the sheet changed/);
});
