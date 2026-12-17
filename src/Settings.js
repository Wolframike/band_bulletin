/**
 * Settings シート（管理者が Spreadsheet 上で変更する設定）。
 *
 * 列は「項目」「値」「説明」。項目名で値を探す。行の順番は問わない。
 * 機密情報（クライアントシークレット等）はここに置かない（Script Properties に置く）。
 * 許可ドメインは Script Property ALLOWED_DOMAINS で管理し、ここには置かない（docs/decisions.md ADR-005）。
 */

const SETTINGS_SHEET_ = 'Settings';
const SETTINGS_COLUMNS_ = ['項目', '値', '説明'];

/**
 * 初期値。シートを作るとき（最初のプロフィール保存時）に、無い項目だけを書き足す。管理者が変えた値は上書きしない。
 * 年次リセット・追加リセットは Phase 4 で実装する（それまでは値を変えても動作は変わらない）。
 */
const SETTINGS_DEFAULTS_ = [
  ['年次リセット', '有効', '「有効」なら、毎年「年次リセット日」の午前0時（日本時間）に、それより前に確認されたプロフィールを掲示板に出さなくなる。「無効」で止める。'],
  ['年次リセット日', '04-01', '月-日（例：04-01）。'],
  ['追加リセット日時', '', '任意の日時に掲示板をリセットするとき、「2027-01-15 00:00」の形（日本時間）で書く。複数あるときは、この項目名の行を増やす。'],
  ['Lv.1', 'さっき始めた', '修練度の説明。掲示板と編集画面に表示する。'],
  ['Lv.2', '簡単な曲なら', '同上'],
  ['Lv.3', '普通に弾ける', '同上'],
  ['Lv.4', '難しすぎなければ', '同上'],
  ['Lv.5', '基本的になんでも', '同上'],
];

const LEVEL_LABEL_MAX_LEN_ = 100;

/** Settings シートを用意する（無い項目だけを書き足す）。ロックの中で呼ぶ。 */
function ensureSettings_(ss) {
  let table;
  try {
    table = ensureTable_(ss, SETTINGS_SHEET_, SETTINGS_COLUMNS_);
  } catch (e) {
    // 見出しが壊れていても、プロフィールの保存は止めない（設定は初期値で動く。ログは readTable_ が出す）
    if (e instanceof AppError_ && e.code === 'CONFIG') return;
    throw e;
  }
  const present = new Set(table.rows.map((row) => String(cellOf_(table, row, '項目')).trim()));
  let next = table.sheet.getLastRow() + 1;
  SETTINGS_DEFAULTS_.forEach((d) => {
    if (present.has(d[0])) return;
    writeCells_(table, next++, { 項目: d[0], 値: d[1], 説明: d[2] });
  });
}

/**
 * 設定を読む。シートや項目が無い・値が不正な場合は初期値を使う。
 * @return {{levelLabels:string[]}} levelLabels[0] が Lv.1
 */
function readSettings_(ss) {
  // 読むのは「項目」「値」だけ。見出しが壊れていれば初期値を使う（Settings に非公開の情報は無いので、
  // 掲示板は止めない。ログは readTable_ が出す）
  let table = null;
  try {
    table = readTable_(ss, SETTINGS_SHEET_, ['項目', '値']);
  } catch (e) {
    if (!(e instanceof AppError_ && e.code === 'CONFIG')) throw e;
  }
  const values = new Map();
  if (table) {
    table.rows.forEach((row) => {
      const key = String(cellOf_(table, row, '項目')).trim();
      if (key && !values.has(key)) values.set(key, cellOf_(table, row, '値'));
    });
  }
  const levelLabels = [];
  for (let lv = LEVEL_MIN_; lv <= LEVEL_MAX_; lv++) {
    const key = 'Lv.' + lv;
    const def = SETTINGS_DEFAULTS_.find((d) => d[0] === key)[1];
    const v = values.has(key) ? String(values.get(key)).trim() : '';
    levelLabels.push(v && Array.from(v).length <= LEVEL_LABEL_MAX_LEN_ ? v : def);
  }
  return { levelLabels };
}
