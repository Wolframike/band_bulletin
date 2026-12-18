'use strict';
/**
 * 画面（src/Index.html）を、サーバーなしでブラウザで開くためのプレビューを作る（開発用。デプロイしない）。
 *
 *   node test/preview.js <出力する HTML のパス>
 *
 * - google.script.run を、仮のデータを返す偽物に置き換える。ログイン済みの状態から始まる。
 * - google.script.history は、ブラウザの履歴（pushState・popstate）で真似る。
 * - 最初は部員一覧の画面。「プロフィール」を押すと、次の状況の編集画面になる。URL の # で状況を選ぶ：
 *   #new（未登録）、#existing（登録済み・既定）、#conflict（保存すると CONFLICT）、
 *   #expired（保存するとログイン切れ）、#hidden（管理者が非表示）、#loggedout（ログイン前）、#empty（掲載が0人）、
 *   #reset（年度リセットで掲載期限切れ）、#stale（画面を開いた後にリセットが来て、最初の保存が RESET）
 * - 本物の doGet と同じく、掲示板の内容を最初から画面に入れておく。#fetch では入れず、画面が api_getBoard で取る
 *   （doGet が読めなかったとき・リセットの直後と同じ）。
 * - 入力の検証はサーバーと同じではない（空白の整理と楽器名の表記の統一だけを真似る）。本当の確認は実機で行う。
 */
const fs = require('node:fs');
const path = require('node:path');

const out = process.argv[2];
if (!out) {
  console.error('usage: node test/preview.js <output.html>');
  process.exit(1);
}

const html = fs.readFileSync(path.join(__dirname, '..', 'src', 'Index.html'), 'utf8');
const materialWeb = fs.readFileSync(path.join(__dirname, '..', 'src', 'MaterialWeb.html'), 'utf8');

const fake = `<script>
(function () {
  var scenario = (location.hash || '#existing').slice(1);
  var LABELS = ['さっき始めた', '簡単な曲なら', '普通に弾ける', '難しすぎなければ', '基本的になんでも'];
  var MAINS = ['ボーカル', 'ギター', 'ベース', 'ドラム', 'キーボード'];
  var board = [
    { nickname: 'はなこ', enrollmentYear: 2024, instruments: [{ name: 'ボーカル', level: 4 }], wanted: ['ヨルシカ', 'YOASOBI', '東京事変'], acceptable: ['King Gnu'], confirmedAt: '2026-12-10' },
    { nickname: 'じろう', enrollmentYear: 2025, instruments: [{ name: 'ドラム', level: 3 }], wanted: ['king gnu', 'Official髭男dism'], acceptable: ['ヨルシカ'], confirmedAt: '2026-12-12' },
    { nickname: 'さぶ', enrollmentYear: 2023, instruments: [{ name: 'ベース', level: 5 }], wanted: ['King Gnu', 'キタニタツヤ'], acceptable: ['Mrs. GREEN APPLE'], confirmedAt: '2026-12-14' },
    { nickname: 'こばやし', enrollmentYear: 2025, instruments: [{ name: 'ギター', level: 4 }, { name: 'ボーカル', level: 2 }], wanted: ['東京事変', 'Mrs. GREEN APPLE'], acceptable: ['back number', 'サカナクション', 'Ado', 'Creepy Nuts', 'SEKAI NO OWARI', 'ASIAN KUNG-FU GENERATION'], confirmedAt: '2026-12-15' },
    { nickname: 'いとう', enrollmentYear: null, instruments: [{ name: 'ベース', level: 3 }], wanted: ['東京事変'], acceptable: ['キタニタツヤ', 'ヨルシカ'], confirmedAt: '2026-12-01' },
    { nickname: 'わたなべ', enrollmentYear: 2026, instruments: [{ name: 'ギター', level: 2 }], wanted: ['スピッツ'], acceptable: ['東京事変'], confirmedAt: '2026-12-13' },
    { nickname: 'Kenta', enrollmentYear: 2024, instruments: [{ name: 'サックス', level: 3 }, { name: 'キーボード', level: 1 }], wanted: ['ずっと真夜中でいいのに。', '東京事変'], acceptable: ['RADWIMPS', 'BUMP OF CHICKEN', 'ONE OK ROCK', 'Vaundy', 'あいみょん'], confirmedAt: '2026-12-02' },
    { nickname: 'ゆい', enrollmentYear: 2026, instruments: [], wanted: ['YOASOBI'], acceptable: ['東京事変', 'ヨルシカ', 'King Gnu', 'Official髭男dism', 'スピッツ'], confirmedAt: '2026-12-11' }
  ];
  // 部員が多いときの候補の数を見るための人（サンプルのバンド名を 30 件ずつ）
  var sample = function (prefix) { return Array.from({ length: 30 }, function (_, i) { return prefix + ('0' + (i + 1)).slice(-2); }); };
  board.push({ nickname: 'たくさん', enrollmentYear: 2025, instruments: [{ name: 'ギター', level: 3 }], wanted: sample('サンプルバンド'), acceptable: sample('Sample Band '), confirmedAt: '2026-12-09' });
  if (scenario === 'empty') board = [];
  var mine = scenario === 'new' ? null : {
    nickname: 'たなか', enrollmentYear: 2025,
    instruments: [{ name: 'ギター', level: 3 }, { name: 'ベース', level: 2 }],
    wanted: ['東京事変', 'キタニタツヤ'], acceptable: ['King Gnu'],
    published: true, hiddenByAdmin: scenario === 'hidden',
    createdAt: '2026-12-01T10:00:00+09:00', updatedAt: '2026-12-16T21:32:33+09:00', confirmedAt: '2026-12-16T21:32:33+09:00',
    revision: 1797424317216
  };
  // 掲載開始日時（本物と同じく、これより前に確認したプロフィールは掲示板に出ない）
  var listingStart = '2026-04-01T00:00:00+09:00';
  if (scenario === 'reset' && mine) mine.confirmedAt = '2026-03-20T10:00:00+09:00';
  function expired(p) { return !!(p && p.published && p.confirmedAt && p.confirmedAt < listingStart); }
  function own(p) { return p ? Object.assign({}, p, { expired: expired(p) }) : null; }
  function iso(ms) { return new Date(ms + 9 * 3600 * 1000).toISOString().replace(/\\.\\d{3}Z$/, '+09:00'); }
  function clean(s) { return String(s).normalize('NFC').trim().replace(/\\s+/g, ' '); }
  function err(code, message) { return { ok: false, error: { code: code, message: message, detail: null } }; }
  var api = {
    // 本物と同じく、自分のプロフィールも公開中なら掲示板に入る（最終確認の新しい順）
    api_getBoard: function () {
      var list = board.slice();
      if (mine && mine.published && !mine.hiddenByAdmin && mine.confirmedAt && !expired(mine)) {
        list.push({ nickname: mine.nickname, enrollmentYear: mine.enrollmentYear, instruments: mine.instruments, wanted: mine.wanted, acceptable: mine.acceptable, confirmedAt: mine.confirmedAt.slice(0, 10) });
      }
      list.sort(function (a, b) { return a.confirmedAt < b.confirmedAt ? 1 : a.confirmedAt > b.confirmedAt ? -1 : 0; });
      return { ok: true, data: { profiles: list, levelLabels: LABELS, mainInstruments: MAINS } };
    },
    // 入力候補は、本人を除いた掲載中のバンド名（本物と同じ）
    api_getMyProfile: function () {
      var others = [];
      board.forEach(function (p) { others = others.concat(p.wanted, p.acceptable); });
      return { ok: true, data: { email: 'taro@keio.jp', profile: own(mine), otherArtists: others, listingStart: listingStart } };
    },
    api_saveMyProfile: function (token, input, rev, start) {
      // #stale：画面を開いた後にリセットが来たことにする（最初の保存のときだけ）
      if (scenario === 'stale' && listingStart === '2026-04-01T00:00:00+09:00') listingStart = '2026-12-17T00:00:00+09:00';
      if (input.published && start !== listingStart) return err('RESET', '画面が古いため保存できませんでした。画面を再読み込みしてから、もう一度保存してください。');
      if (scenario === 'conflict') return err('CONFLICT', 'プロフィールが別の画面で更新されています。再読み込みしてから、もう一度編集してください。');
      if (scenario === 'expired') return err('UNAUTHENTICATED', 'ログインの有効期限が切れました。もう一度ログインしてください。');
      if ((mine ? mine.revision : null) !== rev) return err('CONFLICT', 'プロフィールが別の画面で更新されています。再読み込みしてから、もう一度編集してください。');
      var now = Date.now();
      mine = {
        nickname: clean(input.nickname), enrollmentYear: input.enrollmentYear,
        instruments: input.instruments.map(function (i) { return { name: clean(i.name), level: i.level }; }),
        wanted: input.wanted.map(clean), acceptable: input.acceptable.map(clean),
        published: input.published, hiddenByAdmin: mine ? mine.hiddenByAdmin : false,
        createdAt: mine ? mine.createdAt : iso(now), updatedAt: iso(now),
        confirmedAt: input.published ? iso(now) : (mine ? mine.confirmedAt : null),
        revision: mine ? mine.revision + 1 : now
      };
      return { ok: true, data: { email: 'taro@keio.jp', profile: own(mine) } };
    },
    api_logout: function () { return { ok: true, data: null }; },
    api_beginLogin: function () { return err('CONFIG', 'プレビューではログインできません。'); }
  };
  function runner(onOk, onNg) {
    var r = {
      withSuccessHandler: function (f) { return runner(f, onNg); },
      withFailureHandler: function (f) { return runner(onOk, f); }
    };
    Object.keys(api).forEach(function (name) {
      r[name] = function () {
        var args = JSON.parse(JSON.stringify(Array.prototype.slice.call(arguments)));
        setTimeout(function () {
          try { if (onOk) onOk(JSON.parse(JSON.stringify(api[name].apply(null, args)))); } catch (e) { if (onNg) onNg(e); }
        }, 300);
      };
    });
    return r;
  }
  var history = {
    push: function (state) { window.history.pushState({ bb: state }, ''); },
    replace: function (state) { window.history.replaceState({ bb: state }, ''); },
    setChangeHandler: function (fn) {
      window.addEventListener('popstate', function (e) {
        fn({ state: e.state ? e.state.bb : null, location: { hash: location.hash.slice(1), parameter: {}, parameters: {} } });
      });
    }
  };
  window.google = { script: { run: runner(null, null), history: history } };
  // doGet が入れる掲示板の内容（下の BOOT で使う）
  window.__previewBoard = scenario === 'fetch' ? null : api.api_getBoard().data;
  try {
    if (scenario === 'loggedout') sessionStorage.removeItem('bb_session');
    else sessionStorage.setItem('bb_session', JSON.stringify({ token: 'p'.repeat(64), expiresAt: Date.now() + 7200000, user: { email: 'taro@keio.jp', hd: 'keio.jp' } }));
  } catch (e) {}
})();
</script>
`;

const filled = html
  .replace('<?!= bootJson ?>', '{ "view": "home", "callback": null, "board": window.__previewBoard }')
  .replace('<script>\n  const BOOT', fake + '<script>\n  const BOOT');
// 部品のファイルは GAS でもテンプレートとして評価しない（中に Lit の "<?>" がある）ので、確認の後で入れる
if (filled === html || filled.replace('<?!= materialWeb ?>', '').includes('<?')) throw new Error('Index.html の形が想定と違う');
// 置き換え後の文字列中の $ を特別扱いさせないため、関数で渡す
const page = filled.replace('<?!= materialWeb ?>', () => materialWeb);
fs.writeFileSync(out, page);
console.log('wrote', out);
