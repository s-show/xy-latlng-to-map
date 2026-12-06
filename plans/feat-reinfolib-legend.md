# feat: 不動産情報ライブラリ オーバーレイの塗り分けと凡例追加

## 目的
不動産情報ライブラリから取得した区域情報のオーバーレイ描画色を MLIT の凡例に合わせ、
地図に凡例を表示できるようにする。

## 現状（コード調査）
- `src/js/reinfolibLayer.ts`
  - `REINFOLIB_LAYER_DEFINITIONS` はレイヤー単位で 1 色（`color` フィールド）を持ち、
    `L.geoJSON(...).addTo(this.featureGroup)` は `style: () => ({ color, weight: 1, fillColor: color, fillOpacity: 0.3 })` で
    **全図形を同じ色**で塗る。
  - 凡例 UI は無い。
- `src/js/map.ts`
  - オーバーレイは `getReinfolibOverlays()` で生成し、レイヤーコントロール（L.control.layers）に追加。
- 塗り分けはレイヤー単位のため、MLIT 凡例のように属性ごとの色は出ない。

## MLIT の凡例内容（ユーザー提供 HTML より）
- **用途地域（XKT002）**: 13 区分ごとの塗り色（#00FF994D, #00552E4D, #92D0504D, #CCFF994D, #FFFF664D, #FFCC994D, #FFCC664D, #8060004D, #FF66CC4D, #FF00664D, #9900FF4D, #CCFFFF4D, #33CCFF4D）。
  塗り色は 8 桁 HEX（#xxxxxx4D）で alpha=0x4D（約 30%）、枠線は黒系。
- **都市計画区域（XKT001, kubun_id=21）**: 塗り #C8C8C8、枠線 #646464、50% 透明感。
- **区域区分（XKT001, kubun_id=22/23）**: 市街化区域 #FFFABE（枠線 #FFA0E6）、市街化調整区域 #DCDCDC（枠線 #FFA0E6）。
- **防火・準防火地域（XKT014）**: 防火地域・準防火地域ともに #FF0066 系。
- **高度利用地区（XKT024）**: #FFA5004D（約 30% 透明感）。
- **地区計画（XKT023）**: #874B32 系。
- **土砂災害警戒区域（XKT029）**: 凡例 HTML に記載なし。

## 決定事項（未決だったものは推奨案を採用）
1. **色の粒度**: 案 A を採用。各図形ごとに属性値で色を決める。
   - XKT001: `kubun_id` で 21=#C8C8C8（線 #646464）、22=#FFFABE（線 #FFA0E6）、23=#DCDCDC（線 #FFA0E6）。
     非線引き区域（21）は外側の都市計画区域ポリゴンと重なるため、内側（22/23）を優先して重ねる描画順は既存実装の考え方に合わせる。
   - XKT002: `use_area_ja` で 13 区分ごとに色を決定。
   - XKT014/XKT023/XKT024: 単色（防火 #FF0066 / 地区計画 #874B32 / 高度利用地区 #FFA5004D）。
   - XKT029: MLIT 凡例不在のため現状の単色（#8c564b）を維持。
2. **ハッチ描画**: 案 B を採用。MLIT の PNG ハッチはスコープ外とし、
   塗り色のみで表現し凡例にも塗り色のみを表示する。
3. **凡例の出し方**: 地図上の固定 Control（`buildReinfolibLegendContent()` 生成）を追加。
   ON になっているレイヤーの分だけ、レイヤー単位の色見本（複数色のものは属性ごとの区分）を一覧表示する。
4. **透明度**: 凡例 HTML の opacity-50 は 50% 透明感（fillOpacity 0.5）を適用。
   用途地域・高度利用地区は 0x4D（約 0.3）の RGB 色 + 枠線 1〜2px で表現。
5. **非線引き区域の色**: 凡例 HTML にも記載がないため、21=#C8C8C8（都市計画区域）として対応。

## 影響範囲
- `src/js/reinfolibLayer.ts`（色定数/feature-level style 関数/凡例 HTML 生成）
- `src/js/map.ts`（凡例 Control の追加）
- `src/index.html` / スタイル
- `test/ui/reinfolibLayer.test.ts`（色決定ロジック、凡例 HTML の単体テスト）
- `test/e2e/core-workflows.spec.ts`（凡例表示の e2e）
- `docs/manual.html` / `README.md`（表示方法の記載更新）
- 画像資産は新規追加しない（ハッチはスコープ外）

## タスク
1. 既存の色・スタイル実装を feature-level のスタイル関数に置き換える。
2. MLIT 凡例の色値をコードに反映する。
3. 凡例 Control を map.ts に追加し、ON になったレイヤーの色見本を一覧表示する。
4. テスト追加（色決定ロジック、凡例 HTML）。
5. `./scripts/check.sh` 実行。
6. docs 更新。

## リスク
- ブランチは旧 `origin/main` から派生しているため、マージ済みの `feat/area_classification` 変更を含んでいない。
  マージ時に競合が出る可能性があり、マージ順はユーザー判断。
