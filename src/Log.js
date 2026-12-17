/**
 * Log シート：部員がプロフィールを登録・編集・公開・非公開・再掲載したときの記録（docs/decisions.md ADR-012）。
 *
 * - 1回の保存につき1行を足す。何も変わらない保存は記録しない。
 * - アプリは書くだけで読まない（掲示板には出ない）。メールアドレスと非公開の内容も入るので、シートは公開しない。
 * - 書けなくても保存は止めない（記録は補助。失敗は実行ログに出す）。
 */

const LOG_SHEET_ = 'Log';
const LOG_COLUMNS_ = ['日時', 'メールアドレス', 'ニックネーム', '操作', '内容'];

/**
 * 保存の記録を1行足す。保存の処理の中で、ロックを持ったまま、プロフィールを書いた後に呼ぶ。
 * @param {string} email セッションのメールアドレス
 * @param {?Object} before 保存前のプロフィール（rowToProfile_）。初めての保存なら null
 * @param {Object} after 保存した内容（validateProfileInput_ の戻り値）
 * @param {boolean} wasExpired 保存前に掲載期限が切れていたか
 */
function appendProfileLog_(ss, email, before, after, wasExpired, nowMs) {
  const entry = profileLogEntry_(before, after, wasExpired);
  if (!entry) return;
  try {
    const table = ensureTable_(ss, LOG_SHEET_, LOG_COLUMNS_, LOG_COLUMNS_);
    writeCells_(table, table.sheet.getLastRow() + 1, {
      日時: formatJstDateTime_(nowMs),
      メールアドレス: email,
      ニックネーム: after.nickname,
      操作: entry.action,
      内容: entry.detail,
    });
  } catch (e) {
    console.error('Log: a row was not written: ' + (e instanceof AppError_ ? e.code : String(e)));
  }
}

/** 記録する操作と内容。記録しない保存なら null。 */
function profileLogEntry_(before, after, wasExpired) {
  if (!before) {
    return { action: '登録', detail: [after.published ? '公開' : '非公開'].concat(profileLogLines_(after)).join('\n') };
  }
  const changes = profileLogDiff_(before, after);
  const detail = changes.length ? changes.join('\n') : '（内容の変更なし）';
  if (before.published !== after.published) return { action: after.published ? '公開' : '非公開', detail };
  if (after.published && wasExpired) return { action: '再掲載', detail };
  if (changes.length) return { action: '編集', detail };
  return null;
}

function logYear_(y) {
  return y === null ? '未設定' : String(y);
}

/** 登録の行の内容：全項目。 */
function profileLogLines_(p) {
  const list = (a) => (a.length ? a.join('、') : 'なし');
  return [
    'ニックネーム：' + p.nickname,
    '入学年度：' + logYear_(p.enrollmentYear),
    '楽器：' + list(p.instruments.map((x) => x.name + ' ' + x.level)),
    'やりたい：' + list(p.wanted),
    '興味あり：' + list(p.acceptable),
  ];
}

/**
 * 変わった項目だけの差分（まとまりごとに1行）。
 * 例：「楽器：ギター 2→3 -ドラム +ベース 1」「やりたい：-Indigo la End +東京事変　興味あり：+おいしくるメロンパン」。
 * 順番だけの違いは変更とみなさない（編集画面に並べ替えの操作は無い）。
 */
function profileLogDiff_(before, after) {
  const lines = [];
  if (before.nickname !== after.nickname) lines.push('ニックネーム：' + before.nickname + '→' + after.nickname);
  if (before.enrollmentYear !== after.enrollmentYear) {
    lines.push('入学年度：' + logYear_(before.enrollmentYear) + '→' + logYear_(after.enrollmentYear));
  }

  const levelOf = (list) => new Map(list.map((x) => [x.name, x.level]));
  const was = levelOf(before.instruments);
  const now = levelOf(after.instruments);
  const inst = [];
  was.forEach((level, name) => {
    if (!now.has(name)) inst.push('-' + name);
    else if (now.get(name) !== level) inst.push(name + ' ' + level + '→' + now.get(name));
  });
  now.forEach((level, name) => {
    if (!was.has(name)) inst.push('+' + name + ' ' + level);
  });
  if (inst.length) lines.push('楽器：' + inst.join(' '));

  const artists = (label, a, b) => {
    const parts = a.filter((x) => b.indexOf(x) < 0).map((x) => '-' + x)
      .concat(b.filter((x) => a.indexOf(x) < 0).map((x) => '+' + x));
    return parts.length ? label + '：' + parts.join(' ') : null;
  };
  const art = [artists('やりたい', before.wanted, after.wanted), artists('興味あり', before.acceptable, after.acceptable)]
    .filter((x) => x !== null);
  if (art.length) lines.push(art.join('　'));
  return lines;
}
