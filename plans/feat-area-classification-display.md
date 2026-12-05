# feat: 市街化区域・市街化調整区域・非線引き区域の表示

## 目的
現在「不動産情報ライブラリの情報を表示」では XKT001（都市計画区域/区域区分）の
`area_classification_ja` を表示している。指示した地点が都市計画区域内である場合に、
さらに kubun_id で表される「市街化区域 / 市街化調整区域 / 非線引き区域」を表示する。

## 確定した前提
- kubun_id: 21 = 非線引き区域（都市計画区域内で市街化区域・市街化調整区域のどちらにも該当しない区域）
- kubun_id: 22 = 市街化区域
- kubun_id: 23 = 市街化調整区域
- コード表の元は利用者からの提供（APIマニュアルには記載なし）。

## 現状（コード調査）
- `src/js/reinfolibLayer.ts`
  - XKT001 の定義は `REINFOLIB_LAYER_DEFINITIONS`（`name: '都市計画区域/区域区分'`）。
  - ポップアップ組み立ては `buildLayerInfoInnerHtml` が `properties` の全項目を1テーブルにして描画。
  - `LAYER_FIELD_LABELS.XKT001` で `area_classification_ja` を「区域区分」表示。
  - `EXCLUDED_KEYS` で `kubun_id` はグローバルに非表示。
- ポップアップと印刷グリッド（`buildPrintGridHtml`）は同じ `buildLayerInfoInnerHtml` を共用。

## 実装
- `LAYER_FIELD_LABELS.XKT001` に `kubun_id` を「区域区分（内訳）」として追加。
- `LAYER_VALUE_LABELS.XKT001` に kubun_id のコード変換（21/22/23 → 非線引き/市街化/調整）を追加。
- 行フィルタ: `kubun_id` は XKT001 のときのみ表示対象にする（他レイヤーでは引き続き非表示）。

## 影響範囲
- `src/js/reinfolibLayer.ts`
- `test/ui/reinfolibLayer.test.ts`（新規ケース: 21/22/23 の表示、非 XKT001 での非表示）
- `test/e2e/helpers/offlineHarness.ts`（XKT001 fixture に kubun_id='22' 追加）
- `test/e2e/core-workflows.spec.ts`（「区域区分（内訳）」の表示確認）
- `docs/manual.html`（表示内容の記載を更新）

## 未決事項
なし。コード表は利用者確認済み。
