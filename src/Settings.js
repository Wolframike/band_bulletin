/**
 * Settings シート（管理者が Spreadsheet 上で変更する設定）。
 *
 * 列は「項目」「値」「説明」。項目名で値を探す。行の順番は問わない。
 * 機密情報（クライアントシークレット等）はここに置かない（Script Properties に置く）。
 * 掲載開始日時（Reset.js）だけは、アプリが書き込む。
 * 許可ドメインは Script Property ALLOWED_DOMAINS で管理し、ここには置かない（docs/decisions.md ADR-005）。
 */

const SETTINGS_SHEET_ = 'Settings';
const SETTINGS_COLUMNS_ = ['項目', '値', '説明'];
/**
 * データの行があるのに、この見出しが無ければ CONFIG エラーにする（読み取り・保存とも）。
 * 掲載開始日時（Reset.js）を読めないまま掲示板を出すと、リセットで外した古いプロフィールが戻りうるため。
 */
const SETTINGS_REQUIRED_ = ['項目', '値'];

/**
 * 初期値。シートを作るとき（最初のプロフィール保存時）に、無い項目だけを書き足す。管理者が変えた値は上書きしない。
 * リセットの項目の意味は Reset.js と docs/decisions.md ADR-011。
 */
const SETTINGS_DEFAULTS_ = [
  ['年次リセット', '有効', '「有効」なら、毎年「年次リセット日」の午前0時（日本時間）に、それより前に確認されたプロフィールを掲示板に出さなくなる（データは消えない）。「無効」で止める。すでに効いたリセットは、無効にしても戻らない。'],
  ['年次リセット日', '04-01', '月-日（例：04-01）。2月29日は指定できない。'],
  ['追加リセット日時', '', '任意の日時に掲示板をリセットするとき、「2027-01-15 00:00」の形（日本時間）で書く。その日時が来ると効く。複数あるときは、この項目名の行を増やす。すでに効いたリセットは、行を消しても戻らない。'],
  ['掲載開始日時', '', 'アプリが自動で書く。リセットが効くと、その日時に進む。この日時より前に確認されたプロフィールは掲示板に出ない。間違ったリセットを取り消すときだけ、そのリセットの行を消してから、ここを前の値に書き換える（リセットが1度も来ていなかったなら空欄）。'],
  ['Lv.1', 'さっき始めた', '修練度の説明。掲示板と編集画面に表示する。'],
  ['Lv.2', '簡単な曲なら', '同上'],
  ['Lv.3', '普通に弾ける', '同上'],
  ['Lv.4', '難しすぎなければ', '同上'],
  ['Lv.5', '基本的になんでも', '同上'],
];

const LEVEL_LABEL_MAX_LEN_ = 100;

/**
 * Settings シートを用意する（無い項目だけを書き足す）。ロックの中で呼ぶ。
 * 見出しが壊れていれば CONFIG エラーにし、見出しを足して直すことはしない（空の列が見出しの下にでき、
 * 掲載開始日時を黙って失うため。Blacklist と同じ。docs/decisions.md ADR-011）。
 */
function ensureSettings_(ss) {
  const table = ensureTable_(ss, SETTINGS_SHEET_, SETTINGS_COLUMNS_, SETTINGS_REQUIRED_);
  const present = new Set(table.rows.map((row) => String(cellOf_(table, row, '項目')).trim()));
  let next = table.sheet.getLastRow() + 1;
  SETTINGS_DEFAULTS_.forEach((d) => {
    if (present.has(d[0])) return;
    writeCells_(table, next++, { 項目: d[0], 値: d[1], 説明: d[2] });
  });
}

/**
 * 設定を読む。シートや項目が無い・値が読めない場合は初期値を使う。見出しが壊れていれば CONFIG エラー。
 *
 * 値は、画面に表示されている文字列で読む（Range.getDisplayValues）。管理者が日時を書くと Sheets が日時の値に
 * 変えることがあり、値（Date）で読むと、どのタイムゾーンで変換されたかが公式文書で確かめられないため。
 * 表示どおりの文字列を日本時間として読む（Reset.js）。
 * @return {{levelLabels:string[], reset:Object}} levelLabels[0] が Lv.1。reset は resetSettingsFrom_ の戻り値
 */
function readSettings_(ss) {
  return settingsFromTable_(readTable_(ss, SETTINGS_SHEET_, SETTINGS_REQUIRED_, SETTINGS_REQUIRED_, true));
}

/** readSettings_ の中身。表（表示されている文字列で読んだもの。無ければ null）から設定を作る。 */
function settingsFromTable_(table) {
  // 項目名 → その項目の行の値（上から順。同じ項目名の行が複数ありうる）
  const values = new Map();
  if (table) {
    table.rows.forEach((row) => {
      const key = String(cellOf_(table, row, '項目')).trim();
      if (!key) return;
      if (!values.has(key)) values.set(key, []);
      values.get(key).push(String(cellOf_(table, row, '値')).trim());
    });
  }
  const levelLabels = [];
  for (let lv = LEVEL_MIN_; lv <= LEVEL_MAX_; lv++) {
    const key = 'Lv.' + lv;
    const def = SETTINGS_DEFAULTS_.find((d) => d[0] === key)[1];
    const v = values.has(key) ? values.get(key)[0] : '';
    levelLabels.push(v && Array.from(v).length <= LEVEL_LABEL_MAX_LEN_ ? v : def);
  }
  return { levelLabels, reset: resetSettingsFrom_(values) };
}
