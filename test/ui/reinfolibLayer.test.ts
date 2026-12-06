/**
 * 不動産情報ライブラリ関連ロジックのテスト。
 *
 * 検証対象:
 * - オーバーレイレイヤー生成（プロキシURL未設定時は空、設定時は6レイヤー、ズーム制限）
 * - 緯度経度→XYZタイル座標変換
 * - 点と多角形（穴・MultiPolygon含む）の包含判定
 * - `_index` からのデータ基準時点の抽出
 * - クリック地点情報からのポップアップHTML組み立て（日本語ラベル・指定無し・XSS対策）
 * - 印刷用グリッドHTML組み立て（3列グリッド用のセル構造）
 * - 取得に失敗したレイヤーと「指定無し」の表示の区別（fetch を差し替えて確認）
 *
 * 検証限界（手動確認対象）:
 * - 実際の地図クリックからポップアップ表示までの一連の動作
 * - 実際の印刷プレビューでの2ページ目のレイアウト・ページ区切り
 * - プロキシ（Cloudflare Workers）との実通信
 * このテストはネットワークアクセスを一切行わない。
 */
import L from 'leaflet';
import { waitFor } from '@testing-library/dom';
import {
  getReinfolibOverlays,
  createReinfolibInfoHandler,
  PRINT_INFO_CONTAINER_ID,
  REINFOLIB_LAYER_DEFINITIONS,
  latLngToTileCoords,
  isPointInGeometry,
  extractAsOfFromIndex,
  buildCombinedPopupHtml,
  buildPrintGridHtml,
  getReinfolibFeatureStyle,
  buildReinfolibLegendHtml,
  extractBoundaryLineStrings,
  getTileBounds,
  TILE_CLIP_BUFFER,
  splitClippedFeatures,
  getReinfolibRenderStyle,
  ensureReinfolibPatternDefs,
  REINFOLIB_PATTERN_IDS,
  LayerPointInfo,
} from '../../src/js/reinfolibLayer.js';

describe('getReinfolibOverlays', () => {
  it('プロキシURLが未設定の場合は空のオブジェクトを返す', () => {
    expect(getReinfolibOverlays(undefined)).toEqual({});
    expect(getReinfolibOverlays('')).toEqual({});
  });

  it('プロキシURLが設定されている場合、定義された数だけレイヤーを生成する', () => {
    const overlays = getReinfolibOverlays('https://example.com/proxy');
    const keys = Object.keys(overlays);
    expect(keys).toHaveLength(REINFOLIB_LAYER_DEFINITIONS.length);
  });

  it('生成されたレイヤーはすべて L.GridLayer のインスタンスで、ズームレベル11〜15に制限されている', () => {
    const overlays = getReinfolibOverlays('https://example.com/proxy');
    for (const layer of Object.values(overlays)) {
      expect(layer).toBeInstanceOf(L.GridLayer);
      const options: L.GridLayerOptions = layer.options;
      expect(options.minZoom).toBe(11);
      expect(options.maxZoom).toBe(15);
    }
  });

  it('末尾スラッシュ付きのプロキシURLでもレイヤーを生成できる', () => {
    const overlays = getReinfolibOverlays('https://example.com/proxy/');
    expect(Object.keys(overlays)).toHaveLength(REINFOLIB_LAYER_DEFINITIONS.length);
  });
});

describe('latLngToTileCoords', () => {
  it('東京駅付近の座標を既知のタイル座標に変換する', () => {
    // 標準的なXYZタイル変換式（国土地理院地図等でも用いられる）による既知の変換結果
    const { x, y } = latLngToTileCoords(35.681236, 139.767125, 15);
    expect(x).toBe(29105);
    expect(y).toBe(12903);
  });

  it('タイル座標は 0 以上 2^z 未満の範囲に収まる', () => {
    const { x, y } = latLngToTileCoords(85, 179.9, 11);
    expect(x).toBeGreaterThanOrEqual(0);
    expect(x).toBeLessThan(2 ** 11);
    expect(y).toBeGreaterThanOrEqual(0);
    expect(y).toBeLessThan(2 ** 11);
  });
});

describe('isPointInGeometry', () => {
  const square: [number, number][] = [
    [0, 0],
    [0, 10],
    [10, 10],
    [10, 0],
    [0, 0],
  ];

  it('Polygonの内側の点を判定する', () => {
    expect(isPointInGeometry([5, 5], { type: 'Polygon', coordinates: [square] })).toBe(true);
  });

  it('Polygonの外側の点を判定する', () => {
    expect(isPointInGeometry([50, 50], { type: 'Polygon', coordinates: [square] })).toBe(false);
  });

  it('穴（ドーナツ状）の内側は除外する', () => {
    const hole: [number, number][] = [
      [4, 4],
      [4, 6],
      [6, 6],
      [6, 4],
      [4, 4],
    ];
    const withHole = { type: 'Polygon', coordinates: [square, hole] };
    expect(isPointInGeometry([5, 5], withHole)).toBe(false); // 穴の中
    expect(isPointInGeometry([1, 1], withHole)).toBe(true); // 穴の外・図形の内側
  });

  it('MultiPolygonのいずれかの多角形に含まれれば true', () => {
    const other: [number, number][] = [
      [20, 20],
      [20, 30],
      [30, 30],
      [30, 20],
      [20, 20],
    ];
    const multi = { type: 'MultiPolygon', coordinates: [[square], [other]] };
    expect(isPointInGeometry([25, 25], multi)).toBe(true);
    expect(isPointInGeometry([5, 5], multi)).toBe(true);
    expect(isPointInGeometry([100, 100], multi)).toBe(false);
  });

  it('Point・LineString等は判定対象外として false を返す', () => {
    expect(isPointInGeometry([5, 5], { type: 'Point', coordinates: [5, 5] })).toBe(false);
    expect(
      isPointInGeometry([5, 5], { type: 'LineString', coordinates: [[0, 0], [10, 10]] }),
    ).toBe(false);
  });

  it('geometryが無い場合は false を返す', () => {
    expect(isPointInGeometry([5, 5], null)).toBe(false);
    expect(isPointInGeometry([5, 5], undefined)).toBe(false);
  });
});

describe('extractAsOfFromIndex', () => {
  it('末尾12桁をデータ基準時点として解釈する', () => {
    expect(extractAsOfFromIndex('bs001_use_area_202607231142')).toBe('2026年7月23日 11:42');
  });

  it('形式に一致しない場合は null を返す', () => {
    expect(extractAsOfFromIndex('invalid')).toBeNull();
    expect(extractAsOfFromIndex(undefined)).toBeNull();
    expect(extractAsOfFromIndex(123)).toBeNull();
  });
});

describe('buildCombinedPopupHtml', () => {
  const [xkt001, xkt002] = REINFOLIB_LAYER_DEFINITIONS;

  it('情報が無いレイヤーは「指定無し」と表示する', () => {
    const results: LayerPointInfo[] = [{ definition: xkt001, properties: null, asOf: null }];
    const html = buildCombinedPopupHtml(results);
    expect(html).toContain(xkt001.name);
    expect(html).toContain('指定無し');
  });

  it('属性項目名を日本語ラベルで表示する', () => {
    const results: LayerPointInfo[] = [
      {
        definition: xkt002,
        properties: { use_area_ja: '準工業地域', u_floor_area_ratio_ja: '300%', _index: 'x', _id: 'y' },
        asOf: null,
      },
    ];
    const html = buildCombinedPopupHtml(results);
    expect(html).toContain('用途地域');
    expect(html).toContain('準工業地域');
    expect(html).toContain('容積率');
    expect(html).toContain('300%');
    // 内部管理項目は表示しない
    expect(html).not.toContain('_index');
    expect(html).not.toContain('_id');
  });

  it('データ基準時点があれば表示する', () => {
    const results: LayerPointInfo[] = [
      { definition: xkt002, properties: { use_area_ja: '工業地域' }, asOf: '2026年7月23日 11:42' },
    ];
    const html = buildCombinedPopupHtml(results);
    expect(html).toContain('2026年7月23日 11:42');
    expect(html).toContain('時点のデータ');
  });

  it('空文字列の属性値は表示しない', () => {
    const results: LayerPointInfo[] = [
      { definition: xkt001, properties: { decision_date: '', area_classification_ja: '都市計画区域' }, asOf: null },
    ];
    const html = buildCombinedPopupHtml(results);
    expect(html).not.toContain('決定日');
    expect(html).toContain('都市計画区域');
  });

  it('行政区域を表す共通項目（都道府県・市区町村・各種コード）は表示しない', () => {
    const results: LayerPointInfo[] = [
      {
        definition: xkt001,
        properties: {
          prefecture: '東京都',
          city_name: '江東区',
          city_code: '13108',
          group_code: '13108',
          kubun_id: 21,
          area_classification_ja: '都市計画区域',
        },
        asOf: null,
      },
      {
        definition: xkt002,
        properties: { youto_id: 12, use_area_ja: '工業地域' },
        asOf: null,
      },
    ];
    const html = buildCombinedPopupHtml(results);
    expect(html).not.toContain('東京都');
    expect(html).not.toContain('江東区');
    expect(html).not.toContain('13108');
    expect(html).not.toContain('>21<');
    expect(html).not.toContain('>12<');
    expect(html).toContain('都市計画区域');
    expect(html).toContain('工業地域');
  });

  it('XKT001 は kubun_id から市街化区域・市街化調整区域・非線引き区域を表示する', () => {
    const cases: Array<[string, string]> = [
      ['21', '非線引き区域'],
      ['22', '市街化区域'],
      ['23', '市街化調整区域'],
    ];
    for (const [kubunId, expected] of cases) {
      // area_classification_ja は内側の区域区分（市街化区域など）を返しうる
      const html = buildCombinedPopupHtml([
        { definition: xkt001, properties: { area_classification_ja: '市街化区域', kubun_id: kubunId }, asOf: null },
      ]);
      expect(html).toContain('区域区分（内訳）');
      expect(html).toContain(expected);
      // 区域区分行は内側の区域区分に関わらず「都市計画区域」を表示する
      expect(html).toContain('<td>都市計画区域</td>');
      expect(html).not.toContain('<td>' + kubunId + '</td>');
    }
  });

  it('XKT001 以外のレイヤーでは kubun_id を表示しない', () => {
    const html = buildCombinedPopupHtml([
      { definition: xkt002, properties: { kubun_id: 22, use_area_ja: '工業地域' }, asOf: null },
    ]);
    expect(html).not.toContain('市街化区域');
    expect(html).not.toContain('>22<');
    expect(html).toContain('工業地域');
  });

  it('土砂災害警戒区域のコード値は指定されたコード表に基づき日本語表記に変換する', () => {
    const xkt029 = REINFOLIB_LAYER_DEFINITIONS.find((d) => d.apiId === 'XKT029')!;
    const results: LayerPointInfo[] = [
      {
        definition: xkt029,
        properties: { A33_001: 2, A33_002: 1, A33_008: 0, A33_006: '熱海市梅園町' },
        asOf: null,
      },
    ];
    const html = buildCombinedPopupHtml(results);
    expect(html).toContain('土石流'); // A33_001 = 2
    expect(html).toContain('土砂災害警戒区域(指定済)'); // A33_002 = 1
    expect(html).toContain('特別警戒区域指定済み'); // A33_008 = 0
    expect(html).toContain('熱海市梅園町');
    // 生のコード値がそのまま出ていないこと
    expect(html).not.toContain('>2<');
    expect(html).not.toContain('>1<');
    expect(html).not.toContain('>0<');
  });

  it('A33_003（都道府県コード）は表示しない', () => {
    const xkt029 = REINFOLIB_LAYER_DEFINITIONS.find((d) => d.apiId === 'XKT029')!;
    const results: LayerPointInfo[] = [
      { definition: xkt029, properties: { A33_003: '22', A33_006: '熱海市梅園町' }, asOf: null },
    ];
    const html = buildCombinedPopupHtml(results);
    expect(html).not.toContain('>22<');
    expect(html).toContain('熱海市梅園町');
  });

  it('容積率・建蔽率は整数値のみ表示する', () => {
    const results: LayerPointInfo[] = [
      {
        definition: xkt002,
        properties: { u_floor_area_ratio_ja: '300.0%', u_building_coverage_ratio_ja: '60.0%' },
        asOf: null,
      },
    ];
    const html = buildCombinedPopupHtml(results);
    expect(html).toContain('300%');
    expect(html).toContain('60%');
    expect(html).not.toContain('300.0%');
    expect(html).not.toContain('60.0%');
  });

  it('属性のキー・値をHTMLエスケープする（XSS対策）', () => {
    const results: LayerPointInfo[] = [
      {
        definition: xkt002,
        properties: { '<script>alert(1)</script>': '"><img src=x onerror=alert(2)>' },
        asOf: null,
      },
    ];
    const html = buildCombinedPopupHtml(results);
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(2)&gt;');
  });
});

describe('buildPrintGridHtml', () => {
  const [xkt001, xkt002] = REINFOLIB_LAYER_DEFINITIONS;

  it('レイヤーごとに reinfolib-print-grid__cell で囲んだセルを生成する', () => {
    const results: LayerPointInfo[] = REINFOLIB_LAYER_DEFINITIONS.map((definition) => ({
      definition,
      properties: null,
      asOf: null,
    }));
    const html = buildPrintGridHtml(results);
    // ラッパー要素（#reinfolib-print-info）と同じクラス名を使うと、印刷用CSSの
    // 「内容が入った時だけ表示する」判定が壊れるため、テーブル自体は
    // reinfolib-print-grid__table という別名にしている。
    expect(html).toContain('class="reinfolib-print-grid__table"');
    // 回帰防止: #reinfolib-print-info（ラッパー要素）と同じクラス名を
    // そのまま使ってしまうと、印刷用CSSの表示切り替えが効かなくなる。
    expect(html).not.toContain('class="reinfolib-print-grid"');
    const cellCount = html.split('reinfolib-print-grid__cell').length - 1;
    expect(cellCount).toBe(REINFOLIB_LAYER_DEFINITIONS.length);
  });

  it('table/tr/td による3列×2行の構成になっている（CSS Grid等は印刷での分割に弱いため使わない）', () => {
    const results: LayerPointInfo[] = REINFOLIB_LAYER_DEFINITIONS.map((definition) => ({
      definition,
      properties: null,
      asOf: null,
    }));
    const html = buildPrintGridHtml(results);
    expect(html).toMatch(/^<table class="reinfolib-print-grid__table">.*<\/table>$/);
    const rowCount = html.split('<tr>').length - 1;
    expect(rowCount).toBe(2);
    const firstRow = html.match(/<tr>(.*?)<\/tr>/)?.[1] ?? '';
    const firstRowCellCount = firstRow.split('reinfolib-print-grid__cell').length - 1;
    expect(firstRowCellCount).toBe(3);
  });

  it('ポップアップと同じく日本語ラベル・指定無し・XSS対策が適用される', () => {
    const results: LayerPointInfo[] = [
      { definition: xkt001, properties: null, asOf: null },
      {
        definition: xkt002,
        properties: { use_area_ja: '工業地域', '<script>alert(1)</script>': 'x' },
        asOf: '2026年7月23日 11:42',
      },
    ];
    const html = buildPrintGridHtml(results);
    expect(html).toContain('指定無し');
    expect(html).toContain('用途地域');
    expect(html).toContain('工業地域');
    expect(html).toContain('2026年7月23日 11:42');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });
});

describe('createReinfolibInfoHandler', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    document.body.innerHTML = '';
  });

  it('取得に失敗したレイヤーは「指定無し」ではなく取得失敗と表示する', async () => {
    document.body.innerHTML = `<div id="map"></div><div id="${PRINT_INFO_CONTAINER_ID}"></div>`;
    const map = L.map('map', {
      center: [35.68, 139.76],
      zoom: 14,
      zoomAnimation: false,
      fadeAnimation: false,
      contextmenu: false,
      contextmenuItems: [],
    });
    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      if (url.includes('/XKT001/')) throw new TypeError('Failed to fetch');
      if (url.includes('/XKT002/')) return { ok: false, status: 502, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ features: [] }) };
    }) as unknown as typeof fetch;

    createReinfolibInfoHandler(map, 'https://proxy.invalid')(L.latLng(35.68, 139.76));

    const sectionTexts = await waitFor(() => {
      const sections = [...document.querySelectorAll('.reinfolib-popup__section')];
      expect(sections).toHaveLength(REINFOLIB_LAYER_DEFINITIONS.length);
      return sections.map((section) => section.textContent ?? '');
    });
    const [networkError, httpError, ...succeeded] = sectionTexts;
    for (const failed of [networkError, httpError]) {
      expect(failed).toContain('情報を取得できませんでした');
      expect(failed).not.toContain('指定無し');
    }
    for (const empty of succeeded) {
      expect(empty).toContain('指定無し');
      expect(empty).not.toContain('情報を取得できませんでした');
    }

    const printCells = [...document.querySelectorAll('.reinfolib-print-grid__cell')].map(
      (cell) => cell.textContent ?? '',
    );
    expect(printCells[0]).toContain('情報を取得できませんでした');
    expect(printCells[0]).not.toContain('指定無し');
    expect(printCells[2]).toContain('指定無し');
  });

  it('外側の「都市計画区域」ポリゴンと内側の「市街化区域」ポリゴンが重なる場合は内側の区域区分を優先する', async () => {
    document.body.innerHTML = `<div id="map"></div><div id="${PRINT_INFO_CONTAINER_ID}"></div>`;
    const map = L.map('map', {
      center: [35.68, 139.76],
      zoom: 14,
      zoomAnimation: false,
      fadeAnimation: false,
      contextmenu: false,
      contextmenuItems: [],
    });
    const outer21 = {
      type: 'Polygon',
      coordinates: [[[139.0, 35.0], [139.0, 36.0], [140.0, 36.0], [140.0, 35.0], [139.0, 35.0]]],
    };
    const inner22 = {
      type: 'Polygon',
      coordinates: [[[139.6, 35.6], [139.6, 35.8], [139.8, 35.8], [139.8, 35.6], [139.6, 35.6]]],
    };
    globalThis.fetch = (async (input: unknown) => {
      const url = String(input);
      if (url.includes('/XKT001/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            features: [
              { geometry: outer21, properties: { _index: 'bs001_city_planning_202609010900', kubun_id: 21, area_classification_ja: '都市計画区域' } },
              { geometry: inner22, properties: { _index: 'bs001_city_planning_202609010900', kubun_id: 22, area_classification_ja: '市街化区域' } },
            ],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ features: [] }) };
    }) as unknown as typeof fetch;

    createReinfolibInfoHandler(map, 'https://proxy.invalid')(L.latLng(35.68, 139.76));

    const sectionTexts = await waitFor(() => {
      const sections = [...document.querySelectorAll('.reinfolib-popup__section')];
      expect(sections).toHaveLength(REINFOLIB_LAYER_DEFINITIONS.length);
      return sections.map((section) => section.textContent ?? '');
    });
    const [xkt001Section] = sectionTexts;
    expect(xkt001Section).toContain('市街化区域');
    expect(xkt001Section).not.toContain('非線引き区域');
  });
});

describe('getReinfolibFeatureStyle', () => {
  it('XKT001 は kubun_id ごとに塗り分けられる', () => {
    expect(getReinfolibFeatureStyle('XKT001', { kubun_id: 21 })).toEqual({
      color: '#646464',
      weight: 2,
      fill: false,
      dashArray: '10 3 2 3',
    });
    expect(getReinfolibFeatureStyle('XKT001', { kubun_id: '22' })).toEqual({
      color: '#ffa0e6',
      weight: 1,
      fillColor: '#fffbae',
      fillOpacity: 0.5,
    });
    expect(getReinfolibFeatureStyle('XKT001', { kubun_id: '23' })).toEqual({
      color: '#ffa0e6',
      weight: 1,
      fillColor: '#dcdcdc',
      fillOpacity: 0.5,
    });
  });

  it('XKT001 で kubun_id が未知の場合は基準色にフォールバックする', () => {
    const style = getReinfolibFeatureStyle('XKT001', { kubun_id: '99' });
    expect(style.fillColor).toBe('#c8c8c8');
    expect(style.fillOpacity).toBe(0.5);
  });

  it('XKT002 は用途地域区分ごとに塗り分けられる', () => {
    const style = getReinfolibFeatureStyle('XKT002', { use_area_ja: '工業地域' });
    expect(style).toEqual({ color: '#000000', weight: 1, fillColor: '#ccffff', fillOpacity: 0.3 });
  });

  it('XKT002 で用途地域が未知の場合は基準色にフォールバックする', () => {
    const style = getReinfolibFeatureStyle('XKT002', { use_area_ja: '未登録区分' });
    expect(style.fillColor).toBe('#c8c8c8');
    expect(style.fillOpacity).toBe(0.3);
  });

  it('XKT014 は防火地域・準防火地域ごとに斜線パターンで塗る', () => {
    expect(getReinfolibFeatureStyle('XKT014', { fire_prevention_ja: '防火地域' })).toEqual({
      color: '#ff0066',
      weight: 1,
      fillColor: `url(#${REINFOLIB_PATTERN_IDS.fireProtection})`,
      fillOpacity: 1,
    });
    expect(getReinfolibFeatureStyle('XKT014', { fire_prevention_ja: '準防火地域' })).toEqual({
      color: '#ff0066',
      weight: 1,
      fillColor: `url(#${REINFOLIB_PATTERN_IDS.quasiFireProtection})`,
      fillOpacity: 1,
    });
  });

  it('XKT014 で区分が未知の場合は単色にフォールバックする', () => {
    expect(getReinfolibFeatureStyle('XKT014', { fire_prevention_ja: '未登録区分' }).fillColor).toBe('#ff0066');
  });

  it('XKT023 は斜め格子パターンで塗る', () => {
    expect(getReinfolibFeatureStyle('XKT023', { plan_name: 'x' })).toMatchObject({
      color: '#874b32',
      fillColor: `url(#${REINFOLIB_PATTERN_IDS.districtPlan})`,
      fillOpacity: 1,
    });
  });

  it('XKT024 は単色で返す', () => {
    expect(getReinfolibFeatureStyle('XKT024', {}).fillColor).toBe('#ffa500');
  });

  it.each([
    // [現象の種類, 区域区分, 期待色]
    [1, 2, '#fb684c'], // 急傾斜地の崩壊・特別警戒区域(指定済)
    [1, 1, '#ffed4c'], // 急傾斜地の崩壊・警戒区域(指定済)
    [2, 4, '#c04c63'], // 土石流・特別警戒区域(指定前)
    [2, 3, '#edd86f'], // 土石流・警戒区域(指定前)
    [3, 2, '#ca4c95'], // 地すべり・特別警戒区域
    [3, 1, '#ffb74c'], // 地すべり・警戒区域
  ])('XKT029 は現象の種類 %s・区域区分 %s を %s で塗る', (kind, zone, color) => {
    expect(getReinfolibFeatureStyle('XKT029', { A33_001: kind, A33_002: zone })).toEqual({
      color,
      weight: 1,
      fillColor: color,
      fillOpacity: 0.5,
    });
  });

  it('XKT029 で区分が未知の場合は基準色にフォールバックする', () => {
    expect(getReinfolibFeatureStyle('XKT029', { A33_001: 9, A33_002: 1 }).fillColor).toBe('#8c564b');
    expect(getReinfolibFeatureStyle('XKT029', { A33_001: 1, A33_002: 9 }).fillColor).toBe('#8c564b');
  });
});

describe('ensureReinfolibPatternDefs', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('パターン定義を文書に 1 度だけ追加する', () => {
    ensureReinfolibPatternDefs(document);
    ensureReinfolibPatternDefs(document);
    expect(document.querySelectorAll('#reinfolib-pattern-defs')).toHaveLength(1);
    for (const id of Object.values(REINFOLIB_PATTERN_IDS)) {
      expect(document.getElementById(id)?.tagName.toLowerCase()).toBe('pattern');
    }
  });
});

describe('splitClippedFeatures / getReinfolibRenderStyle', () => {
  const coords = { x: 200, y: 100, z: 12 };
  const tile = { x: coords.x, y: coords.y };
  // タイル全体を覆い、左上だけ真の境界で欠けたポリゴン（クリップ線分 3 辺 + 真の境界）
  const clippedPolygon = () => {
    const c = getTileBounds(tile, coords.z, TILE_CLIP_BUFFER);
    const midLng = (c.minLng + c.maxLng) / 2;
    const midLat = (c.minLat + c.maxLat) / 2;
    return {
      type: 'Polygon',
      coordinates: [
        [
          [c.minLng, c.minLat],
          [c.maxLng, c.minLat],
          [c.maxLng, c.maxLat],
          [midLng, c.maxLat],
          [c.minLng, midLat],
          [c.minLng, c.minLat],
        ],
      ],
    };
  };

  it.each([
    ['XKT001', { kubun_id: '22' }],
    ['XKT001', { kubun_id: '23' }],
    ['XKT002', { use_area_ja: '商業地域' }],
    ['XKT014', {}],
  ] as const)('%s の塗りポリゴンは枠線無しの塗りと真の境界線に分割される', (apiId, properties) => {
    const features = splitClippedFeatures(
      { features: [{ type: 'Feature', geometry: clippedPolygon(), properties }] as never },
      apiId,
      coords,
    );
    expect(features.map((f) => f.renderRole)).toEqual(['fill', 'outline']);
    expect(features[0].geometry?.type).toBe('Polygon');
    const c = getTileBounds(tile, coords.z, TILE_CLIP_BUFFER);
    expect(features[1].geometry).toEqual({
      type: 'LineString',
      coordinates: [
        [(c.minLng + c.maxLng) / 2, c.maxLat],
        [c.minLng, (c.minLat + c.maxLat) / 2],
      ],
    });
    expect(getReinfolibRenderStyle(apiId, features[0])).toMatchObject({ stroke: false });
    expect(getReinfolibRenderStyle(apiId, features[1])).toMatchObject({ fill: false });
  });

  it('XKT001 の都市計画区域（kubun_id=21）は線だけを出力する', () => {
    const features = splitClippedFeatures(
      { features: [{ geometry: clippedPolygon(), properties: { kubun_id: '21' } }] },
      'XKT001',
      coords,
    );
    expect(features.map((f) => f.renderRole)).toEqual(['outline']);
    expect(getReinfolibRenderStyle('XKT001', features[0])).toMatchObject({ fill: false, dashArray: '10 3 2 3' });
  });

  it('真の境界がタイル内に無い塗りポリゴンは塗りだけを出力する', () => {
    const c = getTileBounds(tile, coords.z, TILE_CLIP_BUFFER);
    const polygon = {
      type: 'Polygon',
      coordinates: [
        [
          [c.minLng, c.minLat],
          [c.maxLng, c.minLat],
          [c.maxLng, c.maxLat],
          [c.minLng, c.maxLat],
          [c.minLng, c.minLat],
        ],
      ],
    };
    const features = splitClippedFeatures({ features: [{ geometry: polygon, properties: {} }] }, 'XKT014', coords);
    expect(features.map((f) => f.renderRole)).toEqual(['fill']);
  });

  it('対象外のレイヤーは図形をそのまま返し、スタイルも従来どおり', () => {
    const feature = { geometry: clippedPolygon(), properties: {} };
    const features = splitClippedFeatures({ features: [feature] }, 'XKT024', coords);
    expect(features).toEqual([feature]);
    expect(getReinfolibRenderStyle('XKT024', features[0])).toEqual(getReinfolibFeatureStyle('XKT024', {}));
  });

  it('XKT029 はタイル境界ちょうど（バッファ無し）のクリップ線分を除く', () => {
    const b = getTileBounds(tile, coords.z);
    const midLng = (b.minLng + b.maxLng) / 2;
    const midLat = (b.minLat + b.maxLat) / 2;
    const polygon = {
      type: 'Polygon',
      coordinates: [
        [
          [b.minLng, b.minLat],
          [b.maxLng, b.minLat],
          [b.maxLng, b.maxLat],
          [midLng, b.maxLat],
          [b.minLng, midLat],
          [b.minLng, b.minLat],
        ],
      ],
    };
    const features = splitClippedFeatures(
      { features: [{ geometry: polygon, properties: { A33_001: 1, A33_002: 1 } }] },
      'XKT029',
      coords,
    );
    expect(features.map((f) => f.renderRole)).toEqual(['fill', 'outline']);
    expect(features[1].geometry).toEqual({
      type: 'LineString',
      coordinates: [
        [midLng, b.maxLat],
        [b.minLng, midLat],
      ],
    });
  });

  it('XKT029 は特別警戒区域を警戒区域より後に描画する', () => {
    const inner = () => {
      const b = getTileBounds(tile, coords.z);
      const dLng = (b.maxLng - b.minLng) / 4;
      const dLat = (b.maxLat - b.minLat) / 4;
      return {
        type: 'Polygon',
        coordinates: [
          [
            [b.minLng + dLng, b.minLat + dLat],
            [b.maxLng - dLng, b.minLat + dLat],
            [b.maxLng - dLng, b.maxLat - dLat],
            [b.minLng + dLng, b.minLat + dLat],
          ],
        ],
      };
    };
    const features = splitClippedFeatures(
      {
        features: [
          { geometry: inner(), properties: { A33_005: 'a', A33_002: 2 } },
          { geometry: inner(), properties: { A33_005: 'b', A33_002: 1 } },
          { geometry: inner(), properties: { A33_005: 'c', A33_002: 4 } },
          { geometry: inner(), properties: { A33_005: 'd', A33_002: 3 } },
        ],
      },
      'XKT029',
      coords,
    );
    const fillOrder = features.filter((f) => f.renderRole === 'fill').map((f) => f.properties?.A33_005);
    expect(fillOrder).toEqual(['b', 'd', 'a', 'c']);
  });
});

describe('extractBoundaryLineStrings', () => {
  const tile = { x: 200, y: 100 };
  const zoom = 12;

  it('タイル内に収まるポリゴンは真の境界を保持する', () => {
    const b = getTileBounds(tile, zoom);
    const polygon = {
      type: 'Polygon',
      coordinates: [
        [
          [b.minLng + 0.05, b.minLat + 0.05],
          [b.maxLng - 0.05, b.minLat + 0.05],
          [b.maxLng - 0.05, b.maxLat - 0.05],
          [b.minLng + 0.05, b.maxLat - 0.05],
          [b.minLng + 0.05, b.minLat + 0.05],
        ],
      ],
    };
    const polylines = extractBoundaryLineStrings(polygon, tile, zoom);
    expect(polylines).toHaveLength(1);
    expect(polylines[0]).toHaveLength(5);
  });

  it('タイル境界上の線分は除去され、真の境界だけ残る', () => {
    // API のクリップ線分はバッファ分外側の矩形上に現れる
    const b = getTileBounds(tile, zoom, TILE_CLIP_BUFFER);
    const polygon = {
      type: 'Polygon',
      coordinates: [
        [
          [b.minLng, b.minLat], // タイル下左コーナー
          [b.maxLng, b.minLat], // 下辺（タイル境界）
          [b.maxLng, b.maxLat - 0.2], // 右辺（タイル境界）部分
          [b.minLng + 0.3, b.minLat + 0.3], // 真の境界
          [b.minLng, b.minLat + 0.4], // 左辺（タイル境界）部分
          [b.minLng, b.minLat],
        ],
      ],
    };
    const polylines = extractBoundaryLineStrings(polygon, tile, zoom);
    expect(polylines).toHaveLength(1);
    expect(polylines[0]).toEqual([
      [b.maxLng, b.maxLat - 0.2],
      [b.minLng + 0.3, b.minLat + 0.3],
      [b.minLng, b.minLat + 0.4],
    ]);
  });

  it('タイル完全に覆うポリゴン（真の境界がタイル内に無い）は空配列を返す', () => {
    const b = getTileBounds(tile, zoom, TILE_CLIP_BUFFER);
    const polygon = {
      type: 'Polygon',
      coordinates: [
        [
          [b.minLng, b.minLat],
          [b.maxLng, b.minLat],
          [b.maxLng, b.maxLat],
          [b.minLng, b.maxLat],
          [b.minLng, b.minLat],
        ],
      ],
    };
    expect(extractBoundaryLineStrings(polygon, tile, zoom)).toEqual([]);
  });

  it('MultiPolygon は全ポリゴンの真の境界を返す', () => {
    const b = getTileBounds(tile, zoom);
    const inner = [
      [b.minLng + 0.2, b.minLat + 0.2],
      [b.maxLng - 0.2, b.minLat + 0.2],
      [b.maxLng - 0.2, b.maxLat - 0.2],
      [b.minLng + 0.2, b.maxLat - 0.2],
      [b.minLng + 0.2, b.minLat + 0.2],
    ];
    const multi = {
      type: 'MultiPolygon',
      coordinates: [[inner]],
    };
    const polylines = extractBoundaryLineStrings(multi, tile, zoom);
    expect(polylines).toHaveLength(1);
    expect(polylines[0]).toHaveLength(5);
  });

  it('バッファ無しのタイル境界ちょうどに載る線分は真の境界として残す', () => {
    // API のクリップ線分はバッファ分外側に現れるため、タイル境界ちょうどの線分はクリップ由来ではない
    const b = getTileBounds(tile, zoom);
    const c = getTileBounds(tile, zoom, TILE_CLIP_BUFFER);
    const polygon = {
      type: 'Polygon',
      coordinates: [
        [
          [c.minLng, c.minLat],
          [c.maxLng, c.minLat],
          [c.maxLng, c.maxLat],
          [b.minLng, b.maxLat - 0.01],
          [b.minLng, b.minLat + 0.01],
          [c.minLng, c.minLat],
        ],
      ],
    };
    expect(extractBoundaryLineStrings(polygon, tile, zoom)).toEqual([
      [
        [c.maxLng, c.maxLat],
        [b.minLng, b.maxLat - 0.01],
        [b.minLng, b.minLat + 0.01],
        [c.minLng, c.minLat],
      ],
    ]);
  });

  it('geometry が無い場合は空配列を返す', () => {
    expect(extractBoundaryLineStrings(null, tile, zoom)).toEqual([]);
    expect(extractBoundaryLineStrings(undefined, tile, zoom)).toEqual([]);
  });
});

describe('ReinfolibTileLayer ズーム時の図形破棄', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    document.body.innerHTML = '';
  });

  type LayerInternals = {
    loadedTiles: Set<string>;
    featureGroup: { getLayers: () => unknown[] };
  };

  const internals = (layer: L.Layer): LayerInternals => layer as unknown as LayerInternals;

  const createLayer = () => {
    document.body.innerHTML = `<div id="map"></div>`;
    const map = L.map('map', {
      center: [35.68, 139.76],
      zoom: 14,
      zoomAnimation: false,
      fadeAnimation: false,
      contextmenu: false,
      contextmenuItems: [],
    });
    const overlays = getReinfolibOverlays('https://proxy.invalid');
    const layer = Object.values(overlays)[0]!;
    layer.addTo(map);
    return { map, layer };
  };

  it('ズームが始まるとfeatureGroupとloadedTilesをクリアする', async () => {
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ features: [] }),
    })) as unknown as typeof fetch;
    const { map, layer } = createLayer();
    await waitFor(() => {
      expect(internals(layer).loadedTiles.size).toBeGreaterThan(0);
    });

    map.fire('zoomstart');

    expect(internals(layer).loadedTiles.size).toBe(0);
    expect(internals(layer).featureGroup.getLayers()).toHaveLength(0);
  });

  it('フェッチ中にズームが始まったタイルの図形は追加しない', async () => {
    let startedFetch = false;
    let resolveFetch: (value: unknown) => void = () => {};
    globalThis.fetch = (async () => {
      startedFetch = true;
      return new Promise((resolve) => {
        resolveFetch = resolve;
      });
    }) as unknown as typeof fetch;
    const { map, layer } = createLayer();
    await waitFor(() => {
      expect(startedFetch).toBe(true);
    });

    map.fire('zoomstart');
    resolveFetch({ ok: true, status: 200, json: async () => ({ features: [] }) });
    await waitFor(() => {
      expect(internals(layer).featureGroup.getLayers()).toHaveLength(0);
    });

    expect(internals(layer).loadedTiles.size).toBe(0);
  });
});

describe('buildReinfolibLegendHtml', () => {
  it('XKT014/XKT023 はパターンで塗った色見本を出力する', () => {
    const container = document.createElement('div');
    container.innerHTML = buildReinfolibLegendHtml(['XKT014', 'XKT023']);
    const items = [...container.querySelectorAll('.reinfolib-legend__item')].map((item) => ({
      label: item.textContent,
      fill: item.querySelector('rect')?.getAttribute('fill'),
      stroke: item.querySelector('rect')?.getAttribute('stroke'),
    }));
    expect(items).toEqual([
      { label: '防火地域', fill: `url(#${REINFOLIB_PATTERN_IDS.fireProtection})`, stroke: '#ff0066' },
      { label: '準防火地域', fill: `url(#${REINFOLIB_PATTERN_IDS.quasiFireProtection})`, stroke: '#ff0066' },
      { label: '地区計画', fill: `url(#${REINFOLIB_PATTERN_IDS.districtPlan})`, stroke: '#874b32' },
    ]);
  });

  it('指定したレイヤー分の凡例を定義順に出力する', () => {
    const html = buildReinfolibLegendHtml(['XKT002', 'XKT029']);
    expect(html).toContain('用途地域');
    expect(html).toContain('土砂災害警戒区域');
    expect(html.indexOf('用途地域')).toBeLessThan(html.indexOf('土砂災害警戒区域'));
  });

  it('XKT002 は 12 区分の色見本を出力する', () => {
    const html = buildReinfolibLegendHtml(['XKT002']);
    const swatches = document.createElement('div');
    swatches.innerHTML = html;
    expect(swatches.querySelectorAll('.reinfolib-legend__item')).toHaveLength(13);
    expect(html).toContain('第１種低層住居専用地域');
    expect(html).toContain('工業専用地域');
  });

  it('XKT001 は都市計画区域・市街化区域・市街化調整区域の3色を出力する', () => {
    const html = buildReinfolibLegendHtml(['XKT001']);
    expect(html).toContain('都市計画区域');
    expect(html).toContain('市街化区域');
    expect(html).toContain('市街化調整区域');
  });

  it('XKT001 の都市計画区域は塗り潰しではなく一点鎖線の見本で表示する', () => {
    const html = buildReinfolibLegendHtml(['XKT001']);
    expect(html).toContain('reinfolib-legend__swatch--outline');
    expect(html).toContain('stroke-dasharray');
  });

  it('空配列を渡すと凡例は空セクションのみ', () => {
    const html = buildReinfolibLegendHtml([]);
    expect(html).toContain('凡例');
    expect(html).not.toContain('reinfolib-legend__layer');
  });

  it('XKT029 は現象の種類ごとに特別警戒区域・警戒区域の色見本を出力する', () => {
    const container = document.createElement('div');
    container.innerHTML = buildReinfolibLegendHtml(['XKT029']);
    const items = [...container.querySelectorAll('.reinfolib-legend__item')].map((item) => ({
      label: item.textContent,
      color: (item.querySelector('.reinfolib-legend__swatch') as HTMLElement).style.backgroundColor,
    }));
    expect(items).toEqual([
      { label: '急傾斜地の崩壊（特別警戒区域）', color: 'rgb(251, 104, 76)' },
      { label: '急傾斜地の崩壊（警戒区域）', color: 'rgb(255, 237, 76)' },
      { label: '土石流（特別警戒区域）', color: 'rgb(192, 76, 99)' },
      { label: '土石流（警戒区域）', color: 'rgb(237, 216, 111)' },
      { label: '地すべり（特別警戒区域）', color: 'rgb(202, 76, 149)' },
      { label: '地すべり（警戒区域）', color: 'rgb(255, 183, 76)' },
    ]);
  });

  it('属性値をエスケープする', () => {
    const html = buildReinfolibLegendHtml(['XKT029']);
    expect(html).not.toContain('<script');
    expect(html).toContain('土砂災害警戒区域');
  });
});
