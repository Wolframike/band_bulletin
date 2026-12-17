/**
 * Spreadsheet（データベース）の読み書き。シートの中身の意味（プロフィール・設定）は扱わない。
 *
 * - 1行目を見出しとし、列は見出し名で探す。管理者が列を並べ替えたり、メモ用の列を足したりしても壊れない。
 * - シートや見出しが無ければ、書き込みのときに作る（ensureTable_）。読み取りのときは作らない（readTable_）。
 * - 文字列は先頭に ' を付けて書く（cellValue_）。Range.setValues は "=" で始まる値を数式として解釈し
 *   （公式リファレンス）、数字だけの文字列は数値に変わる。' は「文字列として格納」の指示で、値には含まれない。
 *   docs/decisions.md ADR-005。
 */

/** 書き込む値を、Sheets に解釈させない形にする。 */
function cellValue_(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v === '' ? '' : "'" + v;
  return v;
}

/**
 * シートを読む。シートが無ければ null（作らない）。
 * 次の場合は CONFIG エラーにする。どの列が正しいか決められず、非公開の値を公開の項目として返しかねないため。
 * - columns に挙げた見出しが2つ以上ある（例：Email 列の見出しを誤って Nickname に書き換えた）。
 * - データの行があるのに、required に挙げた見出しが無い（例：Nickname の見出しを Email の見出しの上に貼り付けた）。
 * @param {string[]} columns このシートで使う見出し
 * @param {string[]=} required データの行があるときに必ず要る見出し
 * @param {boolean=} displayed true なら、値ではなく画面に表示されている文字列で読む（Range.getDisplayValues）
 * @return {{sheet:Object, header:string[], col:Object<string,number>, rows:Array<Array>, width:number, usedWidth:number}|null}
 *   header は1行目（width 列分）。col は見出し名 → 0始まりの列番号。rows は2行目以降（rows[i] はシートの i+2 行目）。
 *   width は見出しのある最後の列まで、usedWidth は値のある最後の列までの列数。
 */
function readTable_(ss, name, columns, required, displayed) {
  const sheet = ss.getSheetByName(name);
  if (!sheet) return null;
  const range = sheet.getDataRange();
  const values = displayed ? range.getDisplayValues() : range.getValues();
  const header = (values[0] || []).map((h) => String(h).trim());
  let width = header.length;
  while (width > 0 && header[width - 1] === '') width--;
  let usedWidth = width;
  values.forEach((r) => {
    for (let i = r.length - 1; i >= usedWidth; i--) {
      if (r[i] !== '' && r[i] !== null && r[i] !== undefined) {
        usedWidth = i + 1;
        break;
      }
    }
  });
  const col = Object.create(null);
  const duplicated = [];
  for (let i = 0; i < width; i++) {
    if (header[i] === '') continue;
    if (header[i] in col) {
      if (columns.indexOf(header[i]) >= 0 && duplicated.indexOf(header[i]) < 0) duplicated.push(header[i]);
    } else {
      col[header[i]] = i;
    }
  }
  if (duplicated.length) {
    console.error('Sheet "' + name + '" has duplicated headers: ' + duplicated.join(', '));
    throw new AppError_('CONFIG', 'データベースのシートの見出しが重複しています。管理者に連絡してください。');
  }
  const rows = values.slice(1);
  const missing = rows.length ? (required || []).filter((c) => !(c in col)) : [];
  if (missing.length) {
    console.error('Sheet "' + name + '" has data rows but no header: ' + missing.join(', '));
    throw new AppError_('CONFIG', 'データベースのシートの見出しが足りません。管理者に連絡してください。');
  }
  return { sheet, header: header.slice(0, width), col, rows, width, usedWidth };
}

/** 行から見出し名の列の値を取り出す。列が無ければ空文字。 */
function cellOf_(table, row, name) {
  return name in table.col ? row[table.col[name]] : '';
}

/**
 * シートと見出しが揃っていることを保証して読む。書き込みの前に、ロックの中で呼ぶ。
 * 足りない見出しは、値のある最後の列の右に足す（既存の列や、見出しの無いメモ列を上書きしない）。
 */
function ensureTable_(ss, name, columns, required) {
  if (!ss.getSheetByName(name)) ss.insertSheet(name);
  let table = readTable_(ss, name, columns, required);
  const missing = columns.filter((c) => !(c in table.col));
  if (missing.length) {
    table.sheet.getRange(1, table.usedWidth + 1, 1, missing.length).setValues([missing.map(cellValue_)]);
    if (table.sheet.getFrozenRows() < 1) table.sheet.setFrozenRows(1);
    table = readTable_(ss, name, columns, required);
  }
  return table;
}

/**
 * 読んだ後に、見出しの行が変わったか（管理者が列を動かした・足した・消した）。書く直前に呼ぶ。
 * スクリプトロックは Spreadsheet の画面での操作を止めないため。
 */
function headerChanged_(table) {
  const now = table.sheet.getRange(1, 1, 1, table.width).getValues()[0];
  return now.some((h, i) => String(h).trim() !== table.header[i]);
}

/**
 * 1行のうち、指定した列だけを書く（他の列は変えない）。隣り合う列はまとめて1回で書く。
 * @param {Object<string,*>} record 見出し名 → 値
 */
function writeCells_(table, rowNumber, record) {
  const entries = Object.keys(record)
    .map((name) => {
      if (!(name in table.col)) throw new Error('Unknown column: ' + name);
      return [table.col[name], cellValue_(record[name])];
    })
    .sort((a, b) => a[0] - b[0]);
  let i = 0;
  while (i < entries.length) {
    let j = i;
    while (j + 1 < entries.length && entries[j + 1][0] === entries[j][0] + 1) j++;
    table.sheet
      .getRange(rowNumber, entries[i][0] + 1, 1, j - i + 1)
      .setValues([entries.slice(i, j + 1).map((e) => e[1])]);
    i = j + 1;
  }
}

const CELL_DATE_MIN_MS_ = Date.UTC(2000, 0, 1);
const CELL_DATE_MAX_MS_ = Date.UTC(9999, 0, 1);

/**
 * セルの値を日時（ミリ秒）にする。読めない値と、2000年〜9998年の範囲外は null。
 * 範囲外の日時は、日本時間に直すときに Date の範囲を超えて例外になることがあるため。
 */
function cellToMs_(v) {
  let ms = null;
  if (v instanceof Date) ms = v.getTime();
  else if (typeof v === 'string' && v.trim() !== '') ms = Date.parse(v.trim());
  return Number.isFinite(ms) && ms >= CELL_DATE_MIN_MS_ && ms < CELL_DATE_MAX_MS_ ? ms : null;
}

/** 日本時間の ISO 8601 文字列（例：2026-12-16T14:30:00+09:00）。日本は夏時間が無いので固定で +9 時間。 */
function toJstIso_(ms) {
  return new Date(ms + 9 * 3600 * 1000).toISOString().replace(/\.\d{3}Z$/, '+09:00');
}

/** 日本時間の日付（例：2026-12-16）。 */
function toJstDate_(ms) {
  return toJstIso_(ms).slice(0, 10);
}
