'use strict';
/**
 * src/*.js を Node の vm 上で GAS と同じく「1つのグローバル空間」に読み込み、
 * GAS のサービスを最小限のモックで置き換えるテスト用ハーネス。
 *
 * モックは GAS の公開仕様に合わせている（例: CacheService のキー長250文字・値100KB・
 * 有効期限21600秒の上限を超えると例外）。実環境での挙動確認の代わりにはならない。
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const SRC_DIR = path.join(__dirname, '..', 'src');

const toSigned = (buf) => Array.from(buf, (b) => (b > 127 ? b - 256 : b));
const toBuffer = (bytes) => Buffer.from(bytes.map((b) => b & 255));

function createCache(clock) {
  const store = new Map();
  const live = (key) => {
    const e = store.get(key);
    if (!e) return null;
    if (e.expiresAt <= clock.now()) {
      store.delete(key);
      return null;
    }
    return e.value;
  };
  return {
    store,
    get: (key) => live(key),
    put: (key, value, ttlSec) => {
      if (typeof key !== 'string' || key.length > 250) throw new Error('Cache key too long');
      if (typeof value !== 'string' || Buffer.byteLength(value) > 100 * 1024) throw new Error('Cache value too large');
      const ttl = ttlSec === undefined ? 600 : ttlSec;
      if (ttl > 21600) throw new Error('Cache expiration exceeds 21600 seconds');
      store.set(key, { value, expiresAt: clock.now() + ttl * 1000 });
    },
    remove: (key) => {
      store.delete(key);
    },
  };
}

/**
 * Spreadsheet の最小限のモック。
 *
 * 書き込んだ値の解釈は Google Sheets に合わせている。
 * - 公式リファレンス（Range.setValue / setValues）："If it begins with '=' it is interpreted as a formula."
 *   → このモックでは数式を { formula } として保存し、getValues では '#FORMULA:' 付きの文字列を返す（テストで検出するため）。
 * - 数字だけの文字列は数値になる、と仮定している（文書の裏付けなし・実機未確認。Phase 1 の実機確認で確かめる）。
 * - 先頭の ' は「文字列として格納」の指示で、値には含まれない（Phase 0 の実機で、' を付けて書いた sub が
 *   文字列のまま往復したことと、Phase 1 の実機で "=1+1" "0123" "TRUE" "1/2" 等が文字列のまま往復したことに基づく）。
 * 実機の挙動確認の代わりにはならない。
 */
function createSpreadsheet() {
  const sheets = [];
  let flushes = 0;
  const convert = (v) => {
    if (v === null || v === undefined) return '';
    if (typeof v !== 'string') return v;
    if (v.startsWith("'")) return v.slice(1);
    if (v.startsWith('=')) return { formula: v };
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(v.trim())) return Number(v);
    if (/^(true|false)$/i.test(v)) return v.toLowerCase() === 'true';
    return v;
  };
  const read = (c) => (c && typeof c === 'object' && 'formula' in c ? '#FORMULA:' + c.formula : c === undefined ? '' : c);
  /**
   * getDisplayValues の表示。日時は、日本語の Spreadsheet の既定の表示（例：2027/01/15 0:00:00）を真似て、
   * 日本時間で表示する（実機の表示形式は、書式・言語の設定で変わる。テストでは表示の文字列を直接置いてもよい）。
   */
  const display = (c) => {
    const v = read(c);
    if (v instanceof Date) {
      const j = new Date(v.getTime() + 9 * 3600 * 1000);
      const p2 = (n) => String(n).padStart(2, '0');
      return j.getUTCFullYear() + '/' + p2(j.getUTCMonth() + 1) + '/' + p2(j.getUTCDate()) + ' ' +
        j.getUTCHours() + ':' + p2(j.getUTCMinutes()) + ':' + p2(j.getUTCSeconds());
    }
    if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
    return String(v);
  };

  function makeSheet(name) {
    const cells = []; // cells[row][col]（0始まり）
    let frozen = 0;
    const lastRow = () => {
      for (let r = cells.length - 1; r >= 0; r--) if ((cells[r] || []).some((c) => c !== '' && c !== undefined)) return r + 1;
      return 0;
    };
    const lastColumn = () => {
      let m = 0;
      cells.forEach((row) => (row || []).forEach((c, i) => { if (c !== '' && c !== undefined) m = Math.max(m, i + 1); }));
      return m;
    };
    const range = (r, c, nr = 1, nc = 1) => {
      if (r < 1 || c < 1 || nr < 1 || nc < 1) throw new Error('Invalid range');
      return {
        getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => read((cells[r - 1 + i] || [])[c - 1 + j]))),
        getDisplayValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => display((cells[r - 1 + i] || [])[c - 1 + j]))),
        setValues: (vals) => {
          if (vals.length !== nr || vals.some((row) => row.length !== nc)) throw new Error('The number of rows or columns in the data does not match the range');
          vals.forEach((row, i) => row.forEach((v, j) => {
            cells[r - 1 + i] = cells[r - 1 + i] || [];
            cells[r - 1 + i][c - 1 + j] = convert(v);
          }));
        },
        setValue: (v) => range(r, c).setValues([[v]]),
        getValue: () => range(r, c).getValues()[0][0],
      };
    };
    const sheet = {
      cells,
      getName: () => name,
      getLastRow: lastRow,
      getLastColumn: lastColumn,
      getRange: range,
      getDataRange: () => range(1, 1, Math.max(1, lastRow()), Math.max(1, lastColumn())),
      appendRow: (row) => range(lastRow() + 1, 1, 1, row.length).setValues([row]),
      getFrozenRows: () => frozen,
      setFrozenRows: (n) => { frozen = n; },
      deleteRow: (r) => { cells.splice(r - 1, 1); },
    };
    return sheet;
  }

  return {
    sheets,
    flushCount: () => flushes,
    flush: () => { flushes++; },
    getSheetByName: (name) => sheets.find((s) => s.getName() === name) || null,
    insertSheet: (name) => {
      if (sheets.some((s) => s.getName() === name)) throw new Error('A sheet with the name "' + name + '" already exists.');
      const s = makeSheet(name);
      sheets.push(s);
      return s;
    },
  };
}

/**
 * @param {object} [opts]
 * @param {object} [opts.props] Script Properties
 * @param {function} [opts.fetch] UrlFetchApp.fetch(url, params) のモック
 */
function loadGas(opts = {}) {
  let nowMs = Date.now();
  const clock = { now: () => nowMs, advance: (ms) => (nowMs += ms) };
  const props = Object.assign({}, opts.props || {});
  const logs = [];
  const fetchCalls = [];
  const cache = createCache(clock);
  const spreadsheet = createSpreadsheet();
  const openedIds = [];
  // Sheets API（拡張サービス）の呼び出しの記録と、失敗させる指定（fail に文言を入れると、その文言で例外にする）
  const sheetsApi = { calls: [], fail: null };

  const sandbox = {
    /**
     * Sheets API の values.batchGet の最小限のモック（UNFORMATTED_VALUE と dateTimeRenderOption: FORMATTED_STRING
     * の組み合わせだけ）。公式リファレンスと本番での観察（2026-12-17）に合わせている。
     * - 値はそのまま返し、日時だけ表示の文字列にする。末尾の空のセル・空の行は返さない。
     * - 無いシートが1つでもあると、呼び出し全体が例外になる（本番の文言を真似る）。
     */
    Sheets: {
      Spreadsheets: {
        Values: {
          batchGet: (id, o) => {
            sheetsApi.calls.push({ id, options: JSON.parse(JSON.stringify(o)) });
            const prefix = '次のエラーが発生し、sheets.spreadsheets.values.batchGet の呼び出しに失敗しました: ';
            if (sheetsApi.fail) throw new Error(prefix + sheetsApi.fail);
            if (o.valueRenderOption !== 'UNFORMATTED_VALUE' || o.dateTimeRenderOption !== 'FORMATTED_STRING') {
              throw new Error('batchGet mock supports only UNFORMATTED_VALUE with FORMATTED_STRING');
            }
            return {
              spreadsheetId: id,
              valueRanges: o.ranges.map((name) => {
                const sheet = spreadsheet.getSheetByName(name);
                if (!sheet) throw new Error(prefix + 'Unable to parse range: ' + name);
                const range = sheet.getDataRange();
                const shown = range.getDisplayValues();
                const values = range.getValues().map((row, r) => {
                  const out = row.map((v, c) => (v instanceof Date ? shown[r][c] : v));
                  while (out.length && out[out.length - 1] === '') out.pop();
                  return out;
                });
                while (values.length && values[values.length - 1].length === 0) values.pop();
                return values.length ? { range: name, majorDimension: 'ROWS', values } : { range: name, majorDimension: 'ROWS' };
              }),
            };
          },
        },
      },
    },
    SpreadsheetApp: {
      openById: (id) => {
        openedIds.push(id);
        return spreadsheet;
      },
      flush: () => spreadsheet.flush(),
    },
    console: {
      log: (...a) => logs.push(['log', a.join(' ')]),
      info: (...a) => logs.push(['info', a.join(' ')]),
      warn: (...a) => logs.push(['warn', a.join(' ')]),
      error: (...a) => logs.push(['error', a.join(' ')]),
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      Charset: { US_ASCII: 'US_ASCII', UTF_8: 'UTF_8' },
      getUuid: () => crypto.randomUUID(),
      computeDigest: (alg, value, charset) => {
        if (alg !== 'SHA_256') throw new Error('unsupported digest in mock');
        const input = typeof value === 'string' ? Buffer.from(value, charset === 'US_ASCII' ? 'ascii' : 'utf8') : toBuffer(value);
        return toSigned(crypto.createHash('sha256').update(input).digest());
      },
      // GAS の web-safe base64 はパディング付き
      base64EncodeWebSafe: (data) =>
        (typeof data === 'string' ? Buffer.from(data, 'utf8') : toBuffer(data))
          .toString('base64')
          .replace(/\+/g, '-')
          .replace(/\//g, '_'),
      base64DecodeWebSafe: (s) => toSigned(Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64')),
      newBlob: (bytes) => ({ getDataAsString: () => toBuffer(bytes).toString('utf8') }),
    },
    CacheService: { getScriptCache: () => cache },
    LockService: {
      getScriptLock: () => ({ tryLock: () => true, waitLock: () => {}, releaseLock: () => {} }),
    },
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null) }),
    },
    UrlFetchApp: {
      fetch: (url, params) => {
        fetchCalls.push({ url, params });
        if (!opts.fetch) throw new Error('UrlFetchApp.fetch not mocked');
        return opts.fetch(url, params);
      },
    },
    HtmlService: {
      createHtmlOutputFromFile: (name) => ({ getContent: () => '<!-- ' + name + ' -->' }),
      createTemplateFromFile: (name) => {
        const tpl = {
          name,
          evaluate: () => {
            const out = {
              template: tpl,
              title: null,
              meta: {},
              setTitle(t) { out.title = t; return out; },
              addMetaTag(k, v) { out.meta[k] = v; return out; },
            };
            return out;
          },
        };
        return tpl;
      },
    },
  };

  const sandboxKeys = Object.fromEntries(Object.keys(sandbox).concat(['__clock']).map((k) => [k, true]));
  const context = vm.createContext(sandbox);
  // GAS の Date.now をテストから進められるようにする
  vm.runInContext('Date.now = function () { return __clock.now(); };', Object.assign(context, { __clock: clock }));

  const files = fs.readdirSync(SRC_DIR).filter((f) => f.endsWith('.js')).sort();
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(SRC_DIR, f), 'utf8'), context, { filename: f });
  }

  /** トップレベルの関数名（GAS の組み込み・モックを除く）。google.script.run の候補になる。 */
  const builtins = new Set(vm.runInContext('Object.getOwnPropertyNames(globalThis)', vm.createContext({})));
  const globalFunctionNames = () =>
    Array.from(
      vm.runInContext('Object.getOwnPropertyNames(globalThis).filter(function (k) { return typeof globalThis[k] === "function"; })', context)
    ).filter((k) => !builtins.has(k) && !(k in sandboxKeys));

  return {
    context,
    globalFunctionNames,
    run: (code) => vm.runInContext(code, context),
    call: (name, ...args) => context[name](...args),
    cache,
    clock,
    props,
    logs,
    fetchCalls,
    spreadsheet,
    openedIds,
    sheetsApi,
    mockNames: new Set(Object.keys(sandbox)),
  };
}

/** テスト用の IDトークン（署名部はダミー。本実装は署名を検証しない設計のため）。 */
function makeIdToken(claims) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return enc({ alg: 'RS256', typ: 'JWT' }) + '.' + enc(claims) + '.' + 'c2lnbmF0dXJl';
}

function jsonResponse(status, body) {
  return { getResponseCode: () => status, getContentText: () => JSON.stringify(body) };
}

module.exports = { loadGas, makeIdToken, jsonResponse };
