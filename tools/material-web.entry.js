// 画面（src/Index.html）で使う Material Web の部品だけを読み込む。
// tools/build-material.mjs がこれを1つの script にまとめ、src/MaterialWeb.html に書き出す。
// 部品を増やしたら、ここに足してから npm run build:material を実行する。
import '@material/web/button/filled-button.js';
import '@material/web/button/outlined-button.js';
import '@material/web/button/text-button.js';
import '@material/web/chips/chip-set.js';
import '@material/web/chips/assist-chip.js';
import '@material/web/chips/filter-chip.js';
import '@material/web/chips/input-chip.js';
import '@material/web/chips/suggestion-chip.js';
import '@material/web/dialog/dialog.js';
import '@material/web/divider/divider.js';
import '@material/web/elevation/elevation.js';
import '@material/web/icon/icon.js';
import '@material/web/iconbutton/icon-button.js';
import '@material/web/list/list.js';
import '@material/web/list/list-item.js';
import '@material/web/select/outlined-select.js';
import '@material/web/select/select-option.js';
import '@material/web/switch/switch.js';
import '@material/web/tabs/tabs.js';
import '@material/web/tabs/primary-tab.js';
import '@material/web/textfield/outlined-text-field.js';
// 表示の切り替え（M3 の segmented button）。Material Web では試験段階の labs にある。
// labs は「not recommended for production」とされているので、版を上げたら動作を確かめ直す（docs/decisions.md ADR-008）
import '@material/web/labs/segmentedbuttonset/outlined-segmented-button-set.js';
import '@material/web/labs/segmentedbutton/outlined-segmented-button.js';
import { styles as typescaleStyles } from '@material/web/typography/md-typescale-styles.js';

// 文字の大きさのクラス（md-typescale-body-large 等）を、ページ全体で使えるようにする
if (typescaleStyles.styleSheet) {
  document.adoptedStyleSheets = document.adoptedStyleSheets.concat([typescaleStyles.styleSheet]);
} else {
  // 構築可能なスタイルシートに対応していないブラウザ向け
  const style = document.createElement('style');
  style.textContent = typescaleStyles.cssText;
  document.head.appendChild(style);
}
