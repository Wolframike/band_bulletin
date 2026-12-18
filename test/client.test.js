'use strict';
/**
 * 画面（src/Index.html）の処理のテスト。
 * - <script id="bb-core"> だけを取り出し、画面に依存しない処理（入力の整え方・重複の判定・候補）を確かめる。
 * - サーバー（Config.js・Profile.js）と同じ規則であることを、両方を読み込んで比べる。
 * - 画面のすべての script が構文として正しいことと、XSS につながる書き方をしていないことを確かめる。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { loadGas } = require('./gas-harness');

const HTML = fs.readFileSync(path.join(__dirname, '..', 'src', 'Index.html'), 'utf8');
const MAINS = ['ボーカル', 'ギター', 'ベース', 'ドラム', 'キーボード'];

function loadCore() {
  const m = HTML.match(/<script id="bb-core">([\s\S]*?)<\/script>/);
  assert.ok(m, 'bb-core の script が見つからない');
  const ctx = vm.createContext({});
  vm.runInContext(m[1] + '\nthis.BB = BB;', ctx);
  return ctx.BB;
}
const BB = loadCore();
const plain = (x) => JSON.parse(JSON.stringify(x));
const draft = (o = {}) => Object.assign(BB.emptyDraft(), o);

test('画面のすべての script が構文として正しい', () => {
  const scripts = [...HTML.matchAll(/<script(?: id="[^"]*")?>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(scripts.length >= 3);
  for (const code of scripts) {
    // テンプレートの差し込み（<?!= bootJson ?>）は JSON が入る位置なので、仮の値に置き換える
    new vm.Script(code.replace('<?!= bootJson ?>', '{}'));
  }
});

test('テンプレートの差し込みは bootJson と materialWeb の2か所だけ（ほかに <? を書かない）', () => {
  assert.deepEqual([...HTML.matchAll(/<\?[\s\S]*?\?>/g)].map((m) => m[0]), ['<?!= materialWeb ?>', '<?!= bootJson ?>']);
  assert.equal([...HTML.matchAll(/<\?/g)].length, 2);
  assert.ok(HTML.includes('const BOOT = <?!= bootJson ?>;'));
  // 部品は <head> で、画面の script より先に定義する（後から定義すると、先に設定した値が部品に渡らないことがある）
  assert.ok(HTML.indexOf('<?!= materialWeb ?>') < HTML.indexOf('</head>'));
});

test('部品のファイル（src/MaterialWeb.html）：script 1つだけで、package.json の版から作られている', () => {
  const file = fs.readFileSync(path.join(__dirname, '..', 'src', 'MaterialWeb.html'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  const version = pkg.devDependencies['@material/web'];
  assert.ok(file.includes('@material/web ' + version + '、'), '版が package.json と違う。npm run build:material で作り直す');
  assert.equal([...file.matchAll(/<script/gi)].length, 1);
  assert.equal([...file.matchAll(/<\/script/gi)].length, 1);
  assert.equal(file.includes('<!--', file.indexOf('<script')), false);
  assert.ok(file.includes('Apache License'), 'ライセンスの全文が無い');
  new vm.Script(file.slice(file.indexOf('<script>') + 8, file.lastIndexOf('</script>')));
});

test('XSS 対策：HTML を文字列で組み立てる API を使わない（文字は textContent で入れる）', () => {
  for (const api of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function']) {
    assert.equal(HTML.includes(api), false, api);
  }
});

test('サーバーと同じ上限・禁止文字・比較用のキー', () => {
  const gas = loadGas();
  assert.deepEqual(plain(BB.LIMITS), {
    nickname: gas.run('NICKNAME_MAX_LEN_'),
    instrumentName: gas.run('INSTRUMENT_NAME_MAX_LEN_'),
    instruments: gas.run('INSTRUMENTS_MAX_'),
    artistName: gas.run('ARTIST_NAME_MAX_LEN_'),
    artistsPerList: gas.run('ARTISTS_PER_LIST_MAX_'),
    levelMin: gas.run('LEVEL_MIN_'),
    levelMax: gas.run('LEVEL_MAX_'),
    yearMin: gas.run('ENROLLMENT_YEAR_MIN_'),
  });
  assert.equal(BB.FORBIDDEN_CHARS.source, gas.run('FORBIDDEN_CHARS_.source'));
  const samples = ['ＫＩＮＧ　ＧＮＵ', ' King  Gnu ', 'ｷﾞﾀｰ', '℃-ute', 'Mrs.\tGREEN APPLE', 'ﾖﾙｼｶ', 'ASIAN KUNG-FU GENERATION', 'ずっと真夜中でいいのに。', "B'z", 'L’Arc～en～Ciel', 'King & Prince', '!!!', '★', 'スーパー・ビーバー'];
  for (const s of samples) {
    assert.equal(BB.textKey(s), gas.run(`textKey_(${JSON.stringify(s)})`), s);
  }
});

test('画面での事前確認を通る入力は、サーバーの検証も通る', () => {
  const gas = loadGas({ props: { SPREADSHEET_ID: 'X' } });
  const d = draft({ nickname: '  たなか　', enrollmentYear: 2025, published: true });
  assert.equal(BB.addInstrument(d, 'ｷﾞﾀｰ', MAINS).ok, true);
  d.instruments[0].level = 3;
  assert.equal(BB.addArtist(d, '東京事変', 'wanted').ok, true);
  assert.equal(BB.addArtist(d, 'King Gnu', 'acceptable').ok, true);
  assert.deepEqual(plain(BB.validateDraft(d, 2027)), []);
  const input = JSON.stringify(plain(BB.toSaveInput(d)));
  const v = gas.run(`validateProfileInput_(${input}, Date.UTC(2026, 11, 16))`);
  assert.equal(v.nickname, 'たなか');
  assert.deepEqual(plain(v.instruments), [{ name: 'ギター', level: 3 }]);
});

test('楽器の追加：主要楽器の表記にそろえ、重複と件数の上限を止める', () => {
  const d = draft();
  assert.deepEqual(plain(BB.addInstrument(d, 'ｷﾞﾀｰ', MAINS)), { ok: true, name: 'ギター' });
  assert.equal(BB.addInstrument(d, 'ギター', MAINS).ok, false);
  // ひらがなは NFKC でもカタカナと一致しないので、別の楽器として入る（主要楽器の表記にはそろえない）
  assert.equal(BB.addInstrument(d, ' ぎたー ', MAINS).name, 'ぎたー');
  assert.equal(BB.addInstrument(d, '', MAINS).message, '楽器名を入力してください。');
  assert.match(BB.addInstrument(d, 'a\tb', MAINS).message, /使えない文字/);
  assert.match(BB.addInstrument(d, 'あ'.repeat(21), MAINS).message, /20 文字以内/);
  assert.equal(BB.addInstrument(d, 'constructor', MAINS).ok, true);
  while (d.instruments.length < 10) BB.addInstrument(d, '楽器' + d.instruments.length, MAINS);
  assert.match(BB.addInstrument(d, 'サックス', MAINS).message, /10 件まで/);
  assert.equal(d.instruments[0].level, null);
});

test('バンドの追加：両方の分類をまたいで重複を止める（全角・大文字小文字の違いも同じとみなす）', () => {
  const d = draft();
  assert.equal(BB.addArtist(d, 'King Gnu', 'wanted').ok, true);
  assert.equal(BB.addArtist(d, 'ＫＩＮＧ　ＧＮＵ', 'acceptable').message, '「ＫＩＮＧ ＧＮＵ」はすでに「やりたい」に入っています。');
  assert.equal(BB.addArtist(d, '  ', 'wanted').message, 'バンド名を入力してください。');
  assert.match(BB.addArtist(d, 'a\nb', 'wanted').message, /使えない文字/);
  assert.match(BB.addArtist(d, 'a‏b', 'wanted').message, /使えない文字/);
  assert.equal(BB.addArtist(d, '😀'.repeat(50), 'wanted').ok, true);
  assert.match(BB.addArtist(d, 'あ'.repeat(51), 'wanted').message, /50 文字以内/);
  assert.equal(BB.addArtist(d, '__proto__', 'acceptable').ok, true);
  assert.equal(BB.addArtist(d, '  東京   事変 ', 'acceptable').name, '東京 事変');
  for (let i = d.wanted.length; i < 30; i++) BB.addArtist(d, 'W' + i, 'wanted');
  assert.match(BB.addArtist(d, 'もう1組', 'wanted').message, /「やりたい」は 30 件まで/);
});

test('バンドの分類の移動', () => {
  const d = draft({ wanted: ['A', 'B'], acceptable: ['C'] });
  assert.equal(BB.moveArtist(d, 'wanted', 0).ok, true);
  assert.deepEqual(plain(d), plain(draft({ wanted: ['B'], acceptable: ['C', 'A'] })));
  const full = draft({ wanted: ['X'], acceptable: Array.from({ length: 30 }, (_, i) => 'A' + i) });
  assert.match(BB.moveArtist(full, 'wanted', 0).message, /「興味あり」は 30 件まで/);
  assert.deepEqual(plain(full.wanted), ['X']);
});

test('バンドの並べ替え：同じ分類の中で動かし、保存する内容の順番も変わる。範囲外・同じ位置は動かさない', () => {
  const d = draft({ wanted: ['A', 'B', 'C'], acceptable: ['D', 'E'] });
  const before = BB.draftKey(d);
  assert.equal(BB.reorderArtist(d, 'wanted', 2, 0).ok, true);
  assert.deepEqual(plain(d.wanted), ['C', 'A', 'B']);
  assert.equal(BB.reorderArtist(d, 'wanted', 0, 2).ok, true);
  assert.deepEqual(plain(d.wanted), ['A', 'B', 'C']);
  assert.equal(BB.reorderArtist(d, 'acceptable', 0, 1).ok, true);
  assert.deepEqual(plain(d.acceptable), ['E', 'D']);
  // 順番だけの違いも「保存していない変更」になり、保存する内容に順番が入る
  assert.notEqual(BB.draftKey(d), before);
  assert.deepEqual(plain(BB.toSaveInput(d).acceptable), ['E', 'D']);
  for (const [from, to] of [[1, 1], [-1, 0], [0, 3], [3, 0], [0.5, 1], [0, '1'], [null, 0]]) {
    assert.equal(BB.reorderArtist(d, 'wanted', from, to).ok, false, from + '→' + to);
  }
  assert.equal(BB.reorderArtist(d, 'nothing', 0, 1).ok, false);
  assert.deepEqual(plain(d.wanted), ['A', 'B', 'C']);
});

test('並べ替えのドラッグで入る位置：先の端が隣の行の中央を越えたら入れ替わり、一覧の両端にも届く', () => {
  // 1行目は区切り線が無いので 1px 低い（本物の画面と同じ）
  const heights = [48, 49, 49, 49];
  const tops = [0, 48, 97, 146];
  const bottomLimit = 146 + 49;
  // 一覧の上端・下端まで動かせば、端に入る（以前は中央どうしで比べていて、届かなかった）
  assert.equal(BB.dropIndex(tops, heights, 3, 0), 0);
  assert.equal(BB.dropIndex(tops, heights, 2, 0), 0);
  assert.equal(BB.dropIndex(tops, heights, 0, bottomLimit - 48), 3);
  assert.equal(BB.dropIndex(tops, heights, 1, bottomLimit - 49), 3);
  // 隣の行の中央を越えるまでは動かない。越えたら1つ動く
  assert.equal(BB.dropIndex(tops, heights, 1, 48), 1);
  assert.equal(BB.dropIndex(tops, heights, 1, 48 + 24), 1);
  assert.equal(BB.dropIndex(tops, heights, 1, 48 + 25), 2);
  assert.equal(BB.dropIndex(tops, heights, 2, 97 - 24), 2);
  assert.equal(BB.dropIndex(tops, heights, 2, 97 - 25), 1);
  // 2行より先まで動かせば、まとめて動く
  assert.equal(BB.dropIndex(tops, heights, 0, 97 + 1), 2);
});

test('バンド別の候補をすべて表示：上限なしで、全員の「やりたい」「興味あり」の和集合を同じ順番で返す', () => {
  const profiles = [
    { wanted: ['A1', 'A2', 'A3', 'A4', 'A5'], acceptable: ['B1', 'B2'] },
    { wanted: ['a1', 'C1', 'C2'], acceptable: ['A2', 'B3'] },
    { wanted: [], acceptable: ['D1'] },
  ];
  const index = BB.buildArtistIndex(profiles);
  const all = plain(BB.suggest(index, '', [], Infinity));
  // 表記の違い（A1 と a1）は1つにまとめ、重複なし
  assert.equal(all.length, 11);
  assert.deepEqual([...all].sort(), ['A1', 'A2', 'A3', 'A4', 'A5', 'B1', 'B2', 'B3', 'C1', 'C2', 'D1']);
  // 上限ありのときは、すべて表示の先頭と同じものが出る
  assert.deepEqual(plain(BB.suggest(index, '', [], 8)), all.slice(0, 8));
  // 入力があれば、合うものだけを全部
  assert.deepEqual(plain(BB.suggest(index, 'b', [], Infinity)).sort(), ['B1', 'B2', 'B3']);
});

test('比較用のキー：大文字・小文字、空白の有無、句読点・ハイフン・括弧などの読まない文字は区別しない。別のバンドはまとめない', () => {
  const same = [
    ['King Gnu', 'KingGnu', 'KING GNU', 'ｋｉｎｇ　ｇｎｕ', 'king-gnu'],
    ['Mrs. GREEN APPLE', 'Mrs GREEN APPLE', 'mrs.greenapple'],
    ['ASIAN KUNG-FU GENERATION', 'ASIAN KUNG FU GENERATION', 'asiankungfugeneration'],
    ['ずっと真夜中でいいのに。', 'ずっと真夜中でいいのに', 'ずっと、真夜中でいいのに'],
    ["B'z", 'Bz', 'B’z'],
    ['L’Arc～en～Ciel', "L'Arc〜en〜Ciel", 'larcenciel'],
    ['ゲスの極み乙女。', 'ゲスの極み乙女', '「ゲスの極み乙女」'],
    ['スーパー・ビーバー', 'スーパービーバー', 'スーパー ビーバー'],
  ];
  for (const group of same) {
    for (const s of group) assert.equal(BB.textKey(s), BB.textKey(group[0]), s);
  }
  // 読む記号・長音は区別する。読まない文字だけの名前は、そのままの形で比べる
  assert.notEqual(BB.textKey('King & Prince'), BB.textKey('King Prince'));
  assert.notEqual(BB.textKey('スーパー'), BB.textKey('スパ'));
  assert.equal(BB.textKey('!!!'), '!!!');
  assert.notEqual(BB.textKey('★'), BB.textKey('♪'));
  // ★ ♪ ° などの記号は残す（℃ は NFKC で °C になる。° を除くと ℃-ute と Cute が同じになってしまう）
  assert.notEqual(BB.textKey('℃-ute'), BB.textKey('Cute'));
  assert.notEqual(BB.textKey('★STAR'), BB.textKey('STAR'));
  // 候補と重複の判定も、このキーでまとめる
  const index = BB.buildArtistIndex([{ wanted: ['Mrs. GREEN APPLE'], acceptable: [] }, { wanted: ['Mrs GREEN APPLE', 'Mrs.GREEN APPLE'], acceptable: [] }, { wanted: ['Mrs GREEN APPLE'], acceptable: [] }]);
  assert.deepEqual(plain(index.map((e) => [e.name, e.count])), [['Mrs GREEN APPLE', 4]]);
  const d = draft({ wanted: ['ASIAN KUNG-FU GENERATION'] });
  assert.match(BB.addArtist(d, 'asian kung fu generation', 'acceptable').message, /すでに「やりたい」に入っています/);
});

test('候補：いちばん多い表記を代表にし、先頭一致・登録の多い順。追加済みは出さない', () => {
  const index = BB.buildArtistIndex([
    { wanted: ['King Gnu', '東京事変'], acceptable: ['ヨルシカ'] },
    { wanted: ['king gnu'], acceptable: ['King Gnu'] },
    { wanted: ['KING GNU', 'Kinggu'], acceptable: [] },
    { wanted: [1, null, ''], acceptable: 'x' },
    null,
  ]);
  const byName = Object.fromEntries(index.map((e) => [e.name, e.count]));
  assert.deepEqual(byName, { 'King Gnu': 4, 東京事変: 1, ヨルシカ: 1, Kinggu: 1 });
  assert.deepEqual(plain(BB.suggest(index, 'ｋｉｎｇ', [], 8)), ['King Gnu', 'Kinggu']);
  assert.deepEqual(plain(BB.suggest(index, 'gnu', [], 8)), ['King Gnu']);
  assert.deepEqual(plain(BB.suggest(index, '', [], 2)), ['King Gnu', 'Kinggu']);
  assert.deepEqual(plain(BB.suggest(index, 'king', [BB.textKey('KING GNU')], 8)), ['Kinggu']);
  assert.deepEqual(plain(BB.suggest(index, 'ない', [], 8)), []);
});

test('保存前の確認：ニックネームは非公開でも必須、修練度の未選択、入学年度の範囲', () => {
  assert.deepEqual(plain(BB.validateDraft(draft({ nickname: ' ', published: true }), 2027)), [
    'ニックネームを入力してください。',
  ]);
  assert.deepEqual(plain(BB.validateDraft(draft({ nickname: '', published: false }), 2027)), [
    'ニックネームを入力してください。',
  ]);
  assert.deepEqual(plain(BB.validateDraft(draft({ nickname: 'たなか', published: false }), 2027)), []);
  assert.match(BB.validateDraft(draft({ nickname: 'a\nb' }), 2027)[0], /使えない文字/);
  assert.match(BB.validateDraft(draft({ nickname: 'あ'.repeat(21) }), 2027)[0], /20 文字以内/);
  assert.equal(BB.validateDraft(draft({ nickname: '😀'.repeat(20) }), 2027).length, 0);
  assert.deepEqual(plain(BB.validateDraft(draft({ nickname: 'a', instruments: [{ name: 'ギター', level: null }] }), 2027)), [
    'ギターの修練度を選んでください。',
  ]);
  assert.match(BB.validateDraft(draft({ nickname: 'a', enrollmentYear: 2028 }), 2027)[0], /2000〜2027/);
  assert.match(BB.validateDraft(draft({ nickname: 'a', enrollmentYear: 1999 }), 2027)[0], /2000〜2027/);
});

test('下書き：登録済みのプロフィールから作り、送る形は決まった項目だけ', () => {
  assert.deepEqual(plain(BB.draftFromProfile(null)), plain(BB.emptyDraft()));
  assert.equal(BB.emptyDraft().published, true);
  const profile = {
    nickname: 'たなか', enrollmentYear: 2025, instruments: [{ name: 'ギター', level: 3 }],
    wanted: ['A'], acceptable: ['B'], published: false, hiddenByAdmin: false, revision: 5,
    createdAt: 'x', updatedAt: 'y', confirmedAt: null,
  };
  const d = BB.draftFromProfile(profile);
  assert.deepEqual(Object.keys(plain(BB.toSaveInput(d))).sort(), ['acceptable', 'enrollmentYear', 'instruments', 'nickname', 'published', 'wanted']);
  assert.equal(BB.draftKey(d), BB.draftKey(BB.draftFromProfile(profile)));
  d.wanted.push('C');
  assert.notEqual(BB.draftKey(d), BB.draftKey(BB.draftFromProfile(profile)));
});

test('下書き：一時保存から戻すときは、形の合わない値を捨てる', () => {
  const d = BB.coerceDraft({
    nickname: 1, enrollmentYear: '2025', published: 'true',
    instruments: [{ name: 'ギター', level: '3' }, { level: 2 }, null, { name: 'ベース', level: 2 }],
    wanted: ['A', 2, null], acceptable: 'B',
  });
  assert.deepEqual(plain(d), {
    nickname: '', enrollmentYear: null, published: false,
    instruments: [{ name: 'ギター', level: null }, { name: 'ベース', level: 2 }],
    wanted: ['A'], acceptable: [],
  });
  assert.deepEqual(plain(BB.coerceDraft('x')), plain(BB.emptyDraft()));
});

test('日付：日本時間の年と表示', () => {
  assert.equal(BB.jstYear(Date.UTC(2026, 11, 31, 15, 0, 0)), 2027);
  assert.equal(BB.jstYear(Date.UTC(2026, 11, 31, 14, 59, 59)), 2026);
  assert.equal(BB.formatDate('2026-12-16T21:32:33+09:00'), '2026/12/16');
  assert.equal(BB.formatDate(null), '');
  assert.equal(BB.previewProfile(draft({ nickname: ' a ' }), Date.UTC(2026, 11, 31, 15, 0, 0)).confirmedAt, '2027-01-01');
});

// --- 部員一覧・バンド別（ADR-008） ---

const BOARD = [
  { nickname: 'たなか', enrollmentYear: 2025, instruments: [{ name: 'ギター', level: 3 }, { name: 'ベース', level: 2 }], wanted: ['東京事変'], acceptable: ['King Gnu'], confirmedAt: '2026-12-16' },
  { nickname: 'すずき', enrollmentYear: null, instruments: [{ name: 'ボーカル', level: 4 }], wanted: ['king gnu'], acceptable: ['東京事変'], confirmedAt: '2026-12-15' },
  { nickname: 'Kenta', enrollmentYear: 2024, instruments: [{ name: 'サックス', level: 5 }, { name: 'ギター', level: 1 }], wanted: ['ヨルシカ'], acceptable: [], confirmedAt: '2026-12-14' },
  { nickname: 'ゆい', enrollmentYear: 2026, instruments: [], wanted: ['東京事変'], acceptable: [], confirmedAt: '2026-12-13' },
  { nickname: 'さとう', enrollmentYear: 2023, instruments: [{ name: 'ギター', level: 3 }], wanted: [], acceptable: ['ＴＯＫＹＯ'], confirmedAt: '2026-12-12' },
];
const filter = (cond) => [...BB.filterBoard(BOARD, Object.assign({ query: '', instruments: [], match: 'any', wantedOnly: false, sort: 'recent' }, cond), MAINS)];

test('部員一覧：条件なし・更新順は受け取った順のまま', () => {
  assert.deepEqual(filter({}), [0, 1, 2, 3, 4]);
});

test('部員一覧：並び順の初期値は更新順（画面の状態と選択欄の両方）', () => {
  assert.match(HTML, /var ui = \{[^}]*\bsort: 'recent'/);
  const select = HTML.match(/<md-outlined-select id="sort"[\s\S]*?<\/md-outlined-select>/)[0];
  const selected = select.match(/<md-select-option [^>]*\bselected\b[^>]*>/g);
  assert.equal(selected.length, 1);
  assert.match(selected[0], /value="recent"/);
});

test('部員一覧：検索はニックネームとバンド名の一部。全角・半角と大文字・小文字は区別しない', () => {
  assert.deepEqual(filter({ query: 'KING' }), [0, 1]);
  assert.deepEqual(filter({ query: 'ｋｅｎ' }), [2]);
  assert.deepEqual(filter({ query: 'tokyo' }), [4]);
  assert.deepEqual(filter({ query: '  東京事変 ' }), [0, 1, 3]);
  assert.deepEqual(filter({ query: 'だれも' }), []);
});

test('部員一覧：「やりたい」のみは、バンド名の一致を「やりたい」に限る（ニックネームの一致はそのまま）', () => {
  assert.deepEqual(filter({ query: '東京事変', wantedOnly: true }), [0, 3]);
  assert.deepEqual(filter({ query: 'すずき', wantedOnly: true }), [1]);
  assert.deepEqual(filter({ wantedOnly: true }), [0, 1, 2, 3, 4]);
});

test('部員一覧：楽器の絞り込み。主要楽器以外は「その他」', () => {
  assert.deepEqual(filter({ instruments: ['ギター'] }), [0, 2, 4]);
  assert.deepEqual(filter({ instruments: [BB.OTHER_GROUP] }), [2]);
  assert.deepEqual(filter({ instruments: ['ドラム'] }), []);
  // 1つだけなら「どれか」と「全部」は同じ
  assert.deepEqual(filter({ instruments: ['ギター'], match: 'all' }), [0, 2, 4]);
  assert.equal(BB.instrumentGroup('サックス', MAINS), 'その他');
  assert.equal(BB.instrumentGroup('ベース', MAINS), 'ベース');
});

test('部員一覧：楽器を2つ以上選んだとき、「どれか」はどれかを弾ける人、「全部」は全部を弾ける人', () => {
  assert.deepEqual(filter({ instruments: ['ギター', 'ベース'] }), [0, 2, 4]);
  assert.deepEqual(filter({ instruments: ['ギター', 'ベース'], match: 'all' }), [0]);
  assert.deepEqual(filter({ instruments: ['ボーカル', 'ギター'] }), [0, 1, 2, 4]);
  assert.deepEqual(filter({ instruments: ['ボーカル', 'ギター'], match: 'all' }), []);
  // 「その他」も1つの分類として扱う（サックスとギターを弾く Kenta）
  assert.deepEqual(filter({ instruments: ['ギター', BB.OTHER_GROUP], match: 'all' }), [2]);
  // 検索・「やりたい」のみとも組み合わさる
  assert.deepEqual(filter({ instruments: ['ギター', 'ボーカル'], query: '東京事変', wantedOnly: true }), [0]);
});

test('部員一覧：修練度順は、楽器を選んでいればその楽器、なければ最も高い楽器。同じなら受け取った順', () => {
  assert.deepEqual(filter({ sort: 'level' }), [2, 1, 0, 4, 3]);
  assert.deepEqual(filter({ sort: 'level', instruments: ['ギター'] }), [0, 4, 2]);
  assert.equal(BB.levelFor(BOARD[3], [], 'any', MAINS), 0);
  assert.equal(BB.levelFor(BOARD[3], null, 'any', MAINS), 0);
  assert.equal(BB.levelText(3), '3 / 5');
});

test('部員一覧：複数の楽器での修練度順は、「どれか」なら選んだ楽器で最も高い修練度、「全部」なら最も低い修練度', () => {
  // Kenta：サックス 5（その他）・ギター 1。たなか：ギター 3・ベース 2。さとう：ギター 3
  assert.equal(BB.levelFor(BOARD[2], ['ギター', BB.OTHER_GROUP], 'any', MAINS), 5);
  assert.equal(BB.levelFor(BOARD[2], ['ギター', BB.OTHER_GROUP], 'all', MAINS), 1);
  assert.equal(BB.levelFor(BOARD[0], ['ギター', 'ベース'], 'any', MAINS), 3);
  assert.equal(BB.levelFor(BOARD[0], ['ギター', 'ベース'], 'all', MAINS), 2);
  // 弾かない分類は 0 として数える（「全部」では絞り込みで外れるので、並べ替えには出てこない）
  assert.equal(BB.levelFor(BOARD[4], ['ギター', 'ベース'], 'all', MAINS), 0);
  assert.deepEqual(filter({ sort: 'level', instruments: ['ギター', BB.OTHER_GROUP] }), [2, 0, 4]);
  assert.deepEqual(filter({ sort: 'level', instruments: ['ギター', 'ベース'] }), [0, 4, 2]);
  assert.equal(BB.levelText(null), '– / 5');
});

test('バンド別：楽器ごとにまとめ、「やりたい」が先、次に修練度の高い順', () => {
  const r = BB.candidatesByInstrument(BOARD, '東京事変', false, MAINS);
  assert.equal(r.people, 3);
  assert.deepEqual(plain(r.groups.map((g) => [g.group, g.rows.map((x) => [x.nickname, x.level, x.wish])])), [
    ['ボーカル', [['すずき', 4, 'acceptable']]],
    ['ギター', [['たなか', 3, 'wanted']]],
    ['ベース', [['たなか', 2, 'wanted']]],
    [null, [['ゆい', null, 'wanted']]],
  ]);
});

test('バンド別：表記の違いは同じバンドとみなす。「やりたい」のみ・その他の楽器・空の入力', () => {
  const r = BB.candidatesByInstrument(BOARD, 'KING GNU', false, MAINS);
  assert.equal(r.people, 2);
  assert.deepEqual(plain(r.groups.map((g) => g.group)), ['ボーカル', 'ギター', 'ベース']);
  assert.equal(BB.candidatesByInstrument(BOARD, 'King Gnu', true, MAINS).people, 1);
  const y = BB.candidatesByInstrument(BOARD, 'ヨルシカ', false, MAINS);
  assert.deepEqual(plain(y.groups.map((g) => [g.group, g.rows.map((x) => x.instrument)])), [['ギター', ['ギター']], ['その他', ['サックス']]]);
  assert.deepEqual(plain(BB.candidatesByInstrument(BOARD, '  ', false, MAINS)), { people: 0, groups: [] });
});

test('バンドを選んでいる人の数（本人を除く。表記の違いは同じとみなす）', () => {
  assert.equal(BB.countChosen(BOARD, '東京事変', 0), 2);
  assert.equal(BB.countChosen(BOARD, 'KING GNU', 0), 1);
  assert.equal(BB.countChosen(BOARD, 'ヨルシカ', 2), 0);
});

test('入力候補：名前の並びから作る（表記の違いはまとめ、多い表記を代表にする）', () => {
  const index = BB.indexArtistNames(['king gnu', 'King Gnu', 'King Gnu', 'ヨルシカ', 3, null]);
  assert.deepEqual(plain(index.map((e) => [e.name, e.count])), [['King Gnu', 3], ['ヨルシカ', 1]]);
  assert.deepEqual(plain(BB.indexArtistNames(undefined)), []);
});
