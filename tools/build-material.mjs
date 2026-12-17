// Material Web の部品を1つの script にまとめ、src/MaterialWeb.html に書き出す。
// 実行：npm run build:material
//
// 外部の配信元（CDN）から実行時に読み込まないのは、次の理由による（docs/decisions.md ADR-007）。
// - 配信元が止まっても画面が動くようにする（入力欄・選択欄が部品なので、読み込めないと編集できない）
// - 版を固定し、利用者に届くコードを手元で確かめられるようにする
// - ES モジュールと importmap を Apps Script の画面で使えるかは公式に書かれていない。通常の script ならその心配がない
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outFile = path.join(root, 'src', 'MaterialWeb.html');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

const result = await build({
  entryPoints: [path.join(root, 'tools', 'material-web.entry.js')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020'],
  minify: true,
  legalComments: 'none', // ライセンスは下で各パッケージの LICENSE を全文で付ける
  metafile: true,
  write: false,
});
const js = result.outputFiles[0].text;

// まとめた中に入ったパッケージと、その LICENSE の全文
const packages = new Map();
for (const input of Object.keys(result.metafile.inputs)) {
  const m = input.match(/node_modules\/((?:@[^/]+\/)?[^/]+)\//);
  if (!m || packages.has(m[1])) continue;
  const dir = path.join(root, 'node_modules', m[1]);
  const pkg = readJson(path.join(dir, 'package.json'));
  const licenseFile = fs.readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
  if (!licenseFile) throw new Error(m[1] + ' に LICENSE ファイルが無い');
  packages.set(m[1], { version: pkg.version, license: pkg.license, text: fs.readFileSync(path.join(dir, licenseFile), 'utf8').trim() });
}
const names = [...packages.keys()].sort();
const licenseComment = '/*\n' + names.map((n) => {
  const p = packages.get(n);
  return '----- ' + n + ' ' + p.version + ' (' + p.license + ') -----\n' + p.text;
}).join('\n\n') + '\n*/';

// HTML の script 要素の中に置けない並びが無いことを確かめる
const body = js + '\n' + licenseComment;
for (const bad of ['</script', '<!--', '<script']) {
  if (body.toLowerCase().includes(bad)) throw new Error('script の中に置けない並びがある: ' + bad);
}
if (licenseComment.slice(2, -2).includes('*/')) throw new Error('ライセンス文に */ が含まれる');

const header = '<!-- 生成ファイル：手で編集しない。tools/material-web.entry.js から npm run build:material で作る。\n' +
  '     含むもの：' + names.map((n) => n + ' ' + packages.get(n).version).join('、') + '（各ライセンスの全文は末尾） -->\n';
fs.writeFileSync(outFile, header + '<script>\n' + body + '\n</script>\n');
console.log('wrote', path.relative(root, outFile), Math.round(fs.statSync(outFile).size / 1024) + 'KB', names.join(', '));
