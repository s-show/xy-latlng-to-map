import L from 'leaflet';

// 不動産情報ライブラリ（国土交通省）が提供する都市計画情報・防災情報タイルAPIのうち、
// このアプリで表示対象とするもの。
// APIキーを扱うため、ブラウザから直接APIを呼ばずプロキシ（Cloudflare Workers）経由で取得する。
export type ReinfolibApiId =
  | 'XKT001'
  | 'XKT002'
  | 'XKT014'
  | 'XKT023'
  | 'XKT024'
  | 'XKT029';

// 不動産情報ライブラリのタイルAPIが対応しているズームレベルの範囲
const MIN_ZOOM = 11;
const MAX_ZOOM = 15;

const ATTRIBUTION =
  '<a target="_blank" href="mapSource.html">不動産情報ライブラリ（国土交通省）の出典情報</a>';

interface ReinfolibLayerDefinition {
  apiId: ReinfolibApiId;
  name: string;
  color: string;
}

// レイヤーごとの表示名・塗り色（色分けは地図上での視覚的な補助であり、
// 詳細な属性情報はクリック時のポップアップで確認する運用とする）。
export const REINFOLIB_LAYER_DEFINITIONS: ReinfolibLayerDefinition[] = [
  { apiId: 'XKT001', name: '都市計画区域/区域区分', color: '#c8c8c8' },
  { apiId: 'XKT002', name: '用途地域', color: '#c8c8c8' },
  { apiId: 'XKT014', name: '防火・準防火地域', color: '#ff0066' },
  { apiId: 'XKT023', name: '地区計画', color: '#874b32' },
  { apiId: 'XKT024', name: '高度利用地区', color: '#ffa500' },
  { apiId: 'XKT029', name: '土砂災害警戒区域', color: '#8c564b' },
];

// APIレスポンスの属性値は外部（MLIT）由来であり信頼できないため、
// ポップアップHTMLへ埋め込む前に必ずエスケープする。
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* ------------------------------------------------------------------------
 * 塗り分け・凡例
 * ---------------------------------------------------------------------- */

export interface ReinfolibFeatureStyle {
  color: string;
  weight: number;
  fillColor?: string;
  fillOpacity?: number;
  fill?: boolean;
  dashArray?: string;
}

// 不動産情報ライブラリの凡例画像（20px 四方のタイル）を再現した SVG パターン。
// 地図は SVG レンダラで描画しているため、ポリゴンの fill に url(#id) を指定して塗る。
export const REINFOLIB_PATTERN_IDS = {
  // 防火地域: #FF0066 の右上がり斜線（10px 間隔）
  fireProtection: 'reinfolib-pattern-fire-protection',
  // 準防火地域: 防火地域と同じ斜線を薄いピンク（#FFAAAA）で
  quasiFireProtection: 'reinfolib-pattern-quasi-fire-protection',
  // 地区計画: #864A32・半透明の斜め格子（菱形の連続）
  districtPlan: 'reinfolib-pattern-district-plan',
} as const;

const PATTERN_DEFS_ELEMENT_ID = 'reinfolib-pattern-defs';

function stripePatternMarkup(id: string, color: string): string {
  // x+y=0, 10, 20 の 3 本で 10px 四方を継ぎ目なく覆う
  return `<pattern id="${id}" patternUnits="userSpaceOnUse" width="10" height="10"><path d="M-5 5L5 -5M-5 15L15 -5M5 15L15 5" fill="none" stroke="${color}" stroke-width="3.2"/></pattern>`;
}

function crossHatchPatternMarkup(id: string, color: string, opacity: number): string {
  // x+y=10, 30 と x-y=±10 の斜線で 20px 四方に菱形の格子を作る（1 つの path にして交点の重ね塗りを防ぐ）
  return `<pattern id="${id}" patternUnits="userSpaceOnUse" width="20" height="20"><path d="M-5 15L15 -5M5 25L25 5M5 -5L25 15M-5 5L15 25" fill="none" stroke="${color}" stroke-opacity="${opacity}" stroke-width="2.8"/></pattern>`;
}

// 地図・凡例の SVG から url(#id) で参照するパターン定義を文書に 1 度だけ追加する。
// display:none の SVG 内のパターンは描画されないブラウザがあるため、大きさ 0 で配置する。
export function ensureReinfolibPatternDefs(doc: Document = document): void {
  if (doc.getElementById(PATTERN_DEFS_ELEMENT_ID)) {
    return;
  }
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('id', PATTERN_DEFS_ELEMENT_ID);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('width', '0');
  svg.setAttribute('height', '0');
  svg.style.position = 'absolute';
  svg.style.overflow = 'hidden';
  svg.innerHTML = `<defs>${[
    stripePatternMarkup(REINFOLIB_PATTERN_IDS.fireProtection, '#ff0066'),
    stripePatternMarkup(REINFOLIB_PATTERN_IDS.quasiFireProtection, '#ffaaaa'),
    crossHatchPatternMarkup(REINFOLIB_PATTERN_IDS.districtPlan, '#864a32', 0.5),
  ].join('')}</defs>`;
  doc.body.appendChild(svg);
}

const patternFill = (id: string) => `url(#${id})`;

// MLIT 凡例に合わせた色指定。XKT002 は区分ごとの色、XKT001 は kubun_id ごとの色を持つ。
const FALLBACK_STYLES: Record<ReinfolibApiId, ReinfolibFeatureStyle> = {
  XKT001: { color: '#646464', weight: 1, fillColor: '#c8c8c8', fillOpacity: 0.5 },
  XKT002: { color: '#000000', weight: 1, fillColor: '#c8c8c8', fillOpacity: 0.3 },
  XKT014: { color: '#ff0066', weight: 1, fillColor: '#ff0066', fillOpacity: 0.3 },
  XKT023: { color: '#874b32', weight: 1, fillColor: patternFill(REINFOLIB_PATTERN_IDS.districtPlan), fillOpacity: 1 },
  XKT024: { color: '#000000', weight: 1, fillColor: '#ffa500', fillOpacity: 0.3 },
  XKT029: { color: '#8c564b', weight: 1, fillColor: '#8c564b', fillOpacity: 0.3 },
};

const XKT001_STYLES: Record<string, ReinfolibFeatureStyle> = {
  // 都市計画区域（非線引き区域）は塗り潰しではなく一点鎖線の枠線で囲む表現とする。
  '21': { color: '#646464', weight: 2, fill: false, dashArray: '10 3 2 3' },
  '22': { color: '#ffa0e6', weight: 1, fillColor: '#fffbae', fillOpacity: 0.5 },
  '23': { color: '#ffa0e6', weight: 1, fillColor: '#dcdcdc', fillOpacity: 0.5 },
};

// XKT014 は fire_prevention_ja で防火地域・準防火地域を区別する。
const XKT014_STYLES: Record<string, ReinfolibFeatureStyle> = {
  防火地域: {
    color: '#ff0066',
    weight: 1,
    fillColor: patternFill(REINFOLIB_PATTERN_IDS.fireProtection),
    fillOpacity: 1,
  },
  準防火地域: {
    color: '#ff0066',
    weight: 1,
    fillColor: patternFill(REINFOLIB_PATTERN_IDS.quasiFireProtection),
    fillOpacity: 1,
  },
};

const XKT002_STYLES: Record<string, ReinfolibFeatureStyle> = Object.fromEntries(
  [
    ['第１種低層住居専用地域', '#00ff99'],
    ['第２種低層住居専用地域', '#00552e'],
    ['第１種中高層住居専用地域', '#92d050'],
    ['第２種中高層住居専用地域', '#ccff99'],
    ['第１種住居地域', '#ffff66'],
    ['第２種住居地域', '#ffcc99'],
    ['準住居地域', '#ffcc66'],
    ['田園住居地域', '#806000'],
    ['近隣商業地域', '#ff66cc'],
    ['商業地域', '#ff0066'],
    ['準工業地域', '#9900ff'],
    ['工業地域', '#ccffff'],
    ['工業専用地域', '#33ccff'],
  ].map(([label, fill]) => [
    label,
    { color: '#000000', weight: 1, fillColor: fill, fillOpacity: 0.3 },
  ]),
);

// XKT029（土砂災害警戒区域）は現象の種類（A33_001）× 警戒区域/特別警戒区域（A33_002）で塗り分ける。
// A33_002 は 1・3 が警戒区域、2・4 が特別警戒区域（指定済/指定前の違い）。
const XKT029_COLORS: Record<string, { special: string; warning: string }> = {
  '1': { special: '#fb684c', warning: '#ffed4c' }, // 急傾斜地の崩壊
  '2': { special: '#c04c63', warning: '#edd86f' }, // 土石流
  '3': { special: '#ca4c95', warning: '#ffb74c' }, // 地すべり
};

const XKT029_FILL_OPACITY = 0.5;

export function isSedimentSpecialWarningArea(properties: Record<string, unknown> | null | undefined): boolean {
  const zone = String(properties?.A33_002 ?? '');
  return zone === '2' || zone === '4';
}

function getXkt029Style(props: Record<string, unknown>): ReinfolibFeatureStyle | undefined {
  const colors = XKT029_COLORS[String(props.A33_001 ?? '')];
  const zone = String(props.A33_002 ?? '');
  if (!colors || !['1', '2', '3', '4'].includes(zone)) {
    return undefined;
  }
  const color = isSedimentSpecialWarningArea(props) ? colors.special : colors.warning;
  return { color, weight: 1, fillColor: color, fillOpacity: XKT029_FILL_OPACITY };
}

// MLIT 凡例に合わせた属性ごとのスタイルを返す。未知の区分はレイヤー基準色にフォールバックする。
export function getReinfolibFeatureStyle(
  apiId: ReinfolibApiId,
  properties: Record<string, unknown> | null | undefined,
): ReinfolibFeatureStyle {
  const props = properties ?? {};
  if (apiId === 'XKT001') {
    const style = XKT001_STYLES[String(props.kubun_id ?? '')];
    if (style) {
      return style;
    }
  } else if (apiId === 'XKT002') {
    const style = XKT002_STYLES[String(props.use_area_ja ?? '')];
    if (style) {
      return style;
    }
  } else if (apiId === 'XKT014') {
    const style = XKT014_STYLES[String(props.fire_prevention_ja ?? '')];
    if (style) {
      return style;
    }
  } else if (apiId === 'XKT029') {
    const style = getXkt029Style(props);
    if (style) {
      return style;
    }
  }
  return FALLBACK_STYLES[apiId];
}

export interface ReinfolibLegendEntry {
  label: string;
  color: string;
  borderColor: string;
  fillOpacity: number;
  // true の場合は塗り潰しではなく一点鎖線の枠で表示する。
  outline?: boolean;
  // 指定した場合は REINFOLIB_PATTERN_IDS のパターンで塗る。
  pattern?: string;
}

// MLIT 凡例に合わせた凡例エントリ。
export const REINFOLIB_LEGEND_ENTRIES: Record<ReinfolibApiId, ReinfolibLegendEntry[]> = {
  XKT001: [
    { label: '都市計画区域', color: '#c8c8c8', borderColor: '#646464', fillOpacity: 0.5, outline: true },
    { label: '市街化区域', color: '#fffbae', borderColor: '#ffa0e6', fillOpacity: 0.5 },
    { label: '市街化調整区域', color: '#dcdcdc', borderColor: '#ffa0e6', fillOpacity: 0.5 },
  ],
  XKT002: [
    ['第１種低層住居専用地域', '#00ff99'],
    ['第２種低層住居専用地域', '#00552e'],
    ['第１種中高層住居専用地域', '#92d050'],
    ['第２種中高層住居専用地域', '#ccff99'],
    ['第１種住居地域', '#ffff66'],
    ['第２種住居地域', '#ffcc99'],
    ['準住居地域', '#ffcc66'],
    ['田園住居地域', '#806000'],
    ['近隣商業地域', '#ff66cc'],
    ['商業地域', '#ff0066'],
    ['準工業地域', '#9900ff'],
    ['工業地域', '#ccffff'],
    ['工業専用地域', '#33ccff'],
  ].map(([label, color]) => ({ label, color, borderColor: '#000000', fillOpacity: 0.3 })),
  XKT014: [
    {
      label: '防火地域',
      color: '#ff0066',
      borderColor: '#ff0066',
      fillOpacity: 1,
      pattern: REINFOLIB_PATTERN_IDS.fireProtection,
    },
    {
      label: '準防火地域',
      color: '#ffaaaa',
      borderColor: '#ff0066',
      fillOpacity: 1,
      pattern: REINFOLIB_PATTERN_IDS.quasiFireProtection,
    },
  ],
  XKT023: [
    {
      label: '地区計画',
      color: '#874b32',
      borderColor: '#874b32',
      fillOpacity: 1,
      pattern: REINFOLIB_PATTERN_IDS.districtPlan,
    },
  ],
  XKT024: [{ label: '高度利用地区', color: '#ffa500', borderColor: '#000000', fillOpacity: 0.3 }],
  XKT029: (
    [
      ['急傾斜地の崩壊', '1'],
      ['土石流', '2'],
      ['地すべり', '3'],
    ] as const
  ).flatMap(([label, code]) => [
    {
      label: `${label}（特別警戒区域）`,
      color: XKT029_COLORS[code].special,
      borderColor: XKT029_COLORS[code].special,
      fillOpacity: XKT029_FILL_OPACITY,
    },
    {
      label: `${label}（警戒区域）`,
      color: XKT029_COLORS[code].warning,
      borderColor: XKT029_COLORS[code].warning,
      fillOpacity: XKT029_FILL_OPACITY,
    },
  ]),
};

// ON になっている不動産情報ライブラリレイヤーの凡例 HTML を組み立てる。
export function buildReinfolibLegendHtml(apiIds: ReinfolibApiId[]): string {
  const sections = apiIds
    .map((apiId) => {
      const definition = REINFOLIB_LAYER_DEFINITIONS.find((d) => d.apiId === apiId);
      if (!definition) {
        return null;
      }
      const items = REINFOLIB_LEGEND_ENTRIES[apiId]
        .map((entry) => {
          const swatch = entry.outline
            ? `<svg class="reinfolib-legend__swatch reinfolib-legend__swatch--outline" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="1.5" y="1.5" width="13" height="13" fill="none" stroke="${escapeHtml(entry.borderColor)}" stroke-width="2" stroke-dasharray="5 2 1.5 2"/></svg>`
            : entry.pattern
            ? `<svg class="reinfolib-legend__swatch reinfolib-legend__swatch--outline" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><rect x="1" y="1" width="14" height="14" fill="url(#${escapeHtml(entry.pattern)})" stroke="${escapeHtml(entry.borderColor)}" stroke-width="2"/></svg>`
            : `<span class="reinfolib-legend__swatch" style="background-color: ${escapeHtml(entry.color)}; border-color: ${escapeHtml(entry.borderColor)}; opacity: ${entry.fillOpacity};"></span>`;
          return `<li class="reinfolib-legend__item">${swatch}<span class="reinfolib-legend__label">${escapeHtml(entry.label)}</span></li>`;
        })
        .join('');
      return `<section class="reinfolib-legend__layer"><p class="reinfolib-legend__layer-name">${escapeHtml(definition.name)}</p><ul class="reinfolib-legend__list">${items}</ul></section>`;
    })
    .filter((section): section is string => section !== null);
  return `<div class="reinfolib-legend"><p class="reinfolib-legend__title">凡例</p>${sections.join('')}</div>`;
}

/* ------------------------------------------------------------------------
 * 座標のタイル変換・点と多角形の包含判定
 * ---------------------------------------------------------------------- */

export interface TileCoords {
  x: number;
  y: number;
}

// 標準的なXYZタイル方式（Web Mercator）での緯度経度→タイル座標変換。
// 不動産情報ライブラリのタイルAPIも同方式を採用している。
export function latLngToTileCoords(lat: number, lng: number, z: number): TileCoords {
  const tileCount = 2 ** z;
  const latRad = (lat * Math.PI) / 180;
  const x = Math.floor(((lng + 180) / 360) * tileCount);
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * tileCount,
  );
  const clamp = (n: number) => Math.min(Math.max(n, 0), tileCount - 1);
  return { x: clamp(x), y: clamp(y) };
}

type Position = number[];

function isPointInRing(point: Position, ring: Position[]): boolean {
  // 標準的なray castingアルゴリズム。point = [lng, lat]
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersect =
      yi > point[1] !== yj > point[1] &&
      point[0] < ((xj - xi) * (point[1] - yi)) / (yj - yi) + xi;
    if (intersect) {
      inside = !inside;
    }
  }
  return inside;
}

// polygonCoords[0] は外側の輪、polygonCoords[1]以降は穴（ドーナツ状の除外区域）。
function isPointInPolygonCoords(point: Position, polygonCoords: Position[][]): boolean {
  if (polygonCoords.length === 0 || !isPointInRing(point, polygonCoords[0])) {
    return false;
  }
  for (let i = 1; i < polygonCoords.length; i++) {
    if (isPointInRing(point, polygonCoords[i])) {
      return false; // 穴の内側にある場合はポリゴンの外側とみなす
    }
  }
  return true;
}

interface GeoJsonGeometryLike {
  type: string;
  coordinates: unknown;
}

/* ------------------------------------------------------------------------
 * XKT001 都市計画区域（kubun_id=21）の一点鎖線フレーム
 * ---------------------------------------------------------------------- */

// API はベクトルタイルと同じく 4096 分割の座標系で 5 単位分のバッファを付けて
// 図形をクリップして返す（実測で z11〜z15 とも外側に 5/4096 タイルはみ出す）。
// そのためクリップ線分はタイル境界ちょうどではなく、このバッファ分外側に現れる。
export const TILE_CLIP_BUFFER = 5 / 4096;

// クリップ線分と判定する許容誤差（タイル幅に対する割合）。座標は 1/4096 タイル単位に
// 量子化されているため、その半分以内のずれだけを同一辺とみなす。
const TILE_EDGE_TOLERANCE_RATIO = 0.5 / 4096;

// 連続する点の同一判定に用いる許容誤差（度）。
const SAME_POINT_TOLERANCE = 1e-9;

interface TileBounds {
  minLng: number;
  maxLng: number;
  minLat: number;
  maxLat: number;
}

function mercatorLat(yTile: number, tileCount: number): number {
  const rad = Math.atan(Math.sinh(Math.PI * (1 - (2 * yTile) / tileCount)));
  return (rad * 180) / Math.PI;
}

// ワールド系 XYZ タイルの有界矩形（緯度経度）。y は増えるほど緯度が下がる。
// buffer はタイル幅に対する割合で、指定するとその分だけ外側に広げた矩形を返す。
export function getTileBounds(tile: TileCoords, zoom: number, buffer = 0): TileBounds {
  const n = 2 ** zoom;
  return {
    minLng: ((tile.x - buffer) / n) * 360 - 180,
    maxLng: ((tile.x + 1 + buffer) / n) * 360 - 180,
    maxLat: mercatorLat(tile.y - buffer, n),
    minLat: mercatorLat(tile.y + 1 + buffer, n),
  };
}

interface EdgeTolerance {
  lng: number;
  lat: number;
}

function isOnSameTileEdge(a: Position, b: Position, bounds: TileBounds, tol: EdgeTolerance): boolean {
  const on = (v: number, edge: number, t: number) => Math.abs(v - edge) <= t;
  const onMinLng = on(a[0], bounds.minLng, tol.lng) && on(b[0], bounds.minLng, tol.lng);
  const onMaxLng = on(a[0], bounds.maxLng, tol.lng) && on(b[0], bounds.maxLng, tol.lng);
  const onMinLat = on(a[1], bounds.minLat, tol.lat) && on(b[1], bounds.minLat, tol.lat);
  const onMaxLat = on(a[1], bounds.maxLat, tol.lat) && on(b[1], bounds.maxLat, tol.lat);
  return onMinLng || onMaxLng || onMinLat || onMaxLat;
}

function samePoint(a: Position, b: Position): boolean {
  return Math.abs(a[0] - b[0]) <= SAME_POINT_TOLERANCE && Math.abs(a[1] - b[1]) <= SAME_POINT_TOLERANCE;
}

// リングの区域外（タイル境界）を沿う線分を除き、真の境界部分を LineString の配列に返す。
function trueBoundaryLineStrings(ring: Position[], bounds: TileBounds, tol: EdgeTolerance): Position[][] {
  if (ring.length < 2) {
    return [];
  }
  const closed = ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1];
  const points = closed ? ring.slice(0, -1) : ring;
  const segmentCount = closed ? points.length : points.length - 1;
  const polylines: Position[][] = [];
  let current: Position[] = [];
  let currentEnd: Position | null = null;
  const flush = () => {
    if (current.length >= 2) {
      polylines.push(current);
    }
    current = [];
    currentEnd = null;
  };
  for (let i = 0; i < segmentCount; i += 1) {
    const a = points[i];
    const b = points[i + 1 < points.length ? i + 1 : 0];
    if (isOnSameTileEdge(a, b, bounds, tol)) {
      flush();
      continue;
    }
    if (currentEnd === null || !samePoint(currentEnd, a)) {
      flush();
      current = [a, b];
    } else {
      current.push(b);
    }
    currentEnd = b;
  }
  flush();
  return polylines;
}

// タイルにクリップされた作図用ポリゴンを、真の境界の LineString/MultiLineString に変換する。
// buffer はクリップ矩形がタイルより外側にはみ出す量（タイル幅に対する割合）。
export function extractBoundaryLineStrings(
  geometry: GeoJsonGeometryLike | null | undefined,
  tile: TileCoords,
  zoom: number,
  buffer: number = TILE_CLIP_BUFFER,
): Position[][] {
  if (!geometry) {
    return [];
  }
  // クリップ線分はバッファ分外側の矩形上にあるため、その矩形で判定する。
  const bounds = getTileBounds(tile, zoom, buffer);
  const tileBounds = getTileBounds(tile, zoom);
  const tol: EdgeTolerance = {
    lng: (tileBounds.maxLng - tileBounds.minLng) * TILE_EDGE_TOLERANCE_RATIO,
    lat: (tileBounds.maxLat - tileBounds.minLat) * TILE_EDGE_TOLERANCE_RATIO,
  };
  const polygons =
    geometry.type === 'Polygon'
      ? [geometry.coordinates as Position[][]]
      : geometry.type === 'MultiPolygon'
        ? (geometry.coordinates as Position[][][])
        : [];
  const polylines: Position[][] = [];
  for (const polygon of polygons) {
    for (const ring of polygon) {
      polylines.push(...trueBoundaryLineStrings(ring, bounds, tol));
    }
  }
  return polylines;
}

// PolygonとMultiPolygon以外の形状（Point・LineString等）は判定対象外とする。
export function isPointInGeometry(point: Position, geometry: GeoJsonGeometryLike | null | undefined): boolean {
  if (!geometry) {
    return false;
  }
  if (geometry.type === 'Polygon') {
    return isPointInPolygonCoords(point, geometry.coordinates as Position[][]);
  }
  if (geometry.type === 'MultiPolygon') {
    return (geometry.coordinates as Position[][][]).some((polygonCoords) =>
      isPointInPolygonCoords(point, polygonCoords),
    );
  }
  return false;
}

// クリップ方式を実測で確認したレイヤーと、そのクリップ矩形のはみ出し量。
// XKT001/002/014 は 5/4096 のバッファ付き、XKT029 はタイル境界ちょうど（バッファ無し）でクリップされる。
// ここに無いレイヤーは受け取った図形をそのまま描画する。
const CLIP_BUFFER_BY_API_ID: Partial<Record<ReinfolibApiId, number>> = {
  XKT001: TILE_CLIP_BUFFER,
  XKT002: TILE_CLIP_BUFFER,
  XKT014: TILE_CLIP_BUFFER,
  XKT029: 0,
};

// 特別警戒区域は警戒区域の内側に重なって指定されるため、後から描いて上に重ねる（同順位は元の順序を保つ）。
function orderFeaturesForDrawing(features: GeoJsonFeatureLike[], apiId: ReinfolibApiId): GeoJsonFeatureLike[] {
  if (apiId !== 'XKT029') {
    return features;
  }
  const rank = (feature: GeoJsonFeatureLike) => (isSedimentSpecialWarningArea(feature?.properties) ? 1 : 0);
  return [...features].sort((a, b) => rank(a) - rank(b));
}

// 描画時の役割。fill は枠線無しの塗り、outline はクリップ線分を除いた真の境界線のみ。
export type ReinfolibRenderRole = 'fill' | 'outline';

export interface ReinfolibRenderFeature extends GeoJsonFeatureLike {
  renderRole?: ReinfolibRenderRole;
}

// ポリゴンの枠線をそのまま描くとタイル境界（クリップ線分）まで描画されてしまうため、
// 対象レイヤーのポリゴンは「枠線無しの塗り」と「真の境界だけの線」に分けて描画する。
// 塗り無しのスタイル（XKT001 の kubun_id=21 の一点鎖線など）は線だけを出力する。
export function splitClippedFeatures(
  data: GeoJsonFeatureCollectionLike,
  apiId: ReinfolibApiId,
  coords: { x: number; y: number; z: number },
): ReinfolibRenderFeature[] {
  const features = orderFeaturesForDrawing(Array.isArray(data.features) ? data.features : [], apiId);
  const buffer = CLIP_BUFFER_BY_API_ID[apiId];
  if (buffer === undefined) {
    return features;
  }
  const transformed: ReinfolibRenderFeature[] = [];
  for (const feature of features) {
    const type = feature?.geometry?.type;
    if (!feature?.geometry || (type !== 'Polygon' && type !== 'MultiPolygon')) {
      transformed.push(feature);
      continue;
    }
    const style = getReinfolibFeatureStyle(apiId, feature.properties);
    if (style.fill !== false) {
      transformed.push({ ...feature, renderRole: 'fill' });
    }
    const polylines = extractBoundaryLineStrings(feature.geometry, { x: coords.x, y: coords.y }, coords.z, buffer);
    if (polylines.length === 0) {
      continue;
    }
    const geometry: GeoJsonGeometryLike =
      polylines.length === 1
        ? { type: 'LineString', coordinates: polylines[0] }
        : { type: 'MultiLineString', coordinates: polylines };
    transformed.push({ ...feature, geometry, renderRole: 'outline' });
  }
  return transformed;
}

// 描画上の役割に応じて、塗りだけ・線だけのスタイルに絞り込む。
export function getReinfolibRenderStyle(
  apiId: ReinfolibApiId,
  feature: ReinfolibRenderFeature | undefined,
): L.PathOptions {
  const style: L.PathOptions = getReinfolibFeatureStyle(apiId, feature?.properties);
  if (feature?.renderRole === 'fill') {
    return { ...style, stroke: false };
  }
  if (feature?.renderRole === 'outline') {
    return { ...style, fill: false };
  }
  return style;
}

/* ------------------------------------------------------------------------
 * 属性項目名の日本語ラベル
 * ---------------------------------------------------------------------- */

// 不動産情報ライブラリの都市計画決定GISデータ系（XKT001/002/014/023/024）で
// 共通して現れる属性項目。
const COMMON_FIELD_LABELS: Record<string, string> = {
  notice_number: '告示番号',
  notice_number_s: '告示番号（枝番）',
  decision_date: '決定日',
  first_decision_date: '当初決定日',
  decision_classification: '決定区分',
  decision_maker: '決定権者',
  decision_type_ja: '決定種別',
  plan_name: '計画名称',
  plan_type_ja: '計画種別',
};

// レイヤー固有の属性項目。実際のAPIレスポンスで確認できたものだけを記載する
// （XKT024は該当データが未確認のため、共通項目とフォールバック表示に委ねる）。
const LAYER_FIELD_LABELS: Partial<Record<ReinfolibApiId, Record<string, string>>> = {
  XKT001: {
    area_classification_ja: '区域区分',
    kubun_id: '区域区分（内訳）',
  },
  XKT002: {
    use_area_ja: '用途地域',
    u_floor_area_ratio_ja: '容積率',
    u_building_coverage_ratio_ja: '建蔽率',
  },
  XKT014: {
    fire_prevention_ja: '防火指定',
  },
  XKT029: {
    A33_001: '現象の種類',
    A33_002: '区域区分',
    A33_004: '区域番号',
    A33_005: '区域名',
    A33_006: '所在地',
    A33_007: '公示日',
    A33_008: '特別警戒区域の指定状況',
  },
};

// 出典・所在地の重複表示を避けるため非表示にする項目（地図上の位置で自明なため）と、
// APIの内部管理用項目。
const EXCLUDED_KEYS = new Set([
  '_id',
  '_index',
  'prefecture',
  'city_name',
  'city_code',
  'group_code',
  'kubun_id',
  'youto_id',
  'A33_003',
]);

// XKT029（土砂災害警戒区域）のコード値は、国土数値情報のコード表に基づき
// 人間が読める文言に変換する（MLITのAPIマニュアル自体にはコードの意味の
// 詳細が記載されていないため、利用者から提供されたコード表を用いる）。
const LAYER_VALUE_LABELS: Partial<Record<ReinfolibApiId, Record<string, Record<string, string>>>> = {
  // XKT001 の kubun_id は都市計画区域内の区域区分（市街化区域 / 市街化調整区域 / 非線引き区域）を表す。
  // APIマニュアルにコード表は載っていないため、コードは利用者から提供された表で変換する。
  XKT001: {
    kubun_id: {
      '21': '非線引き区域',
      '22': '市街化区域',
      '23': '市街化調整区域',
    },
  },
  XKT029: {
    A33_001: {
      '1': '急傾斜地の崩壊',
      '2': '土石流',
      '3': '地滑り',
    },
    A33_002: {
      '1': '土砂災害警戒区域(指定済)',
      '2': '土砂災害特別警戒区域(指定済)',
      '3': '土砂災害警戒区域(指定前)',
      '4': '土砂災害特別警戒区域(指定前)',
    },
    A33_008: {
      '0': '特別警戒区域指定済み',
      '1': '特別警戒区域未指定',
    },
  },
};

function labelForKey(apiId: ReinfolibApiId, key: string, layerName: string): string {
  const layerLabel = LAYER_FIELD_LABELS[apiId]?.[key];
  if (layerLabel) {
    return layerLabel;
  }
  const commonLabel = COMMON_FIELD_LABELS[key];
  if (commonLabel) {
    return commonLabel;
  }
  // 未確認のレイヤー固有項目（主に "_ja" サフィックスの分類名）は、
  // レイヤー名そのものをラベルとして表示する（項目名を英語のまま出さないため）。
  if (key.endsWith('_ja')) {
    return layerName;
  }
  return key;
}

// APIの容積率・建蔽率は "300.0%" のように小数点付きで返ってくることがあるため、
// 整数値のみを表示する。
function formatIntegerPercent(value: unknown): string {
  const match = String(value).match(/^(-?\d+(?:\.\d+)?)\s*%$/);
  if (!match) {
    return String(value);
  }
  return `${Math.round(Number(match[1]))}%`;
}

const LAYER_VALUE_FORMATTERS: Partial<Record<ReinfolibApiId, Record<string, (value: unknown) => string>>> = {
  XKT001: {
    // area_classification_ja は市街化区域・市街化調整区域など内側の区域区分が返るため、
    // 外側の区域区分（都市計画区域）を固定で表示する（内訳は kubun_id 由来の行で別途表示）
    area_classification_ja: () => '都市計画区域',
  },
  XKT002: {
    u_floor_area_ratio_ja: formatIntegerPercent,
    u_building_coverage_ratio_ja: formatIntegerPercent,
  },
};

function displayValueForKey(apiId: ReinfolibApiId, key: string, value: unknown): string {
  const decoded = LAYER_VALUE_LABELS[apiId]?.[key]?.[String(value)];
  if (decoded) {
    return decoded;
  }
  const formatter = LAYER_VALUE_FORMATTERS[apiId]?.[key];
  if (formatter) {
    return formatter(value);
  }
  return String(value);
}

// `_index` は "bs001_use_area_202607231142" のような形式で、末尾12桁が
// このデータセットの更新日時（YYYYMMDDHHmm）を表す。データの基準時点の表示に使う。
export function extractAsOfFromIndex(index: unknown): string | null {
  if (typeof index !== 'string') {
    return null;
  }
  const match = index.match(/(\d{12})$/);
  if (!match) {
    return null;
  }
  const digits = match[1];
  const year = digits.slice(0, 4);
  const month = Number(digits.slice(4, 6));
  const day = Number(digits.slice(6, 8));
  const hour = digits.slice(8, 10);
  const minute = digits.slice(10, 12);
  return `${year}年${month}月${day}日 ${hour}:${minute}`;
}

/* ------------------------------------------------------------------------
 * クリック地点の情報取得・ポップアップ組み立て
 * ---------------------------------------------------------------------- */

/**
 * クリック地点の1レイヤー分の結果。
 * 取得できた場合、properties が null なら「その地点に指定が無い」ことを表す。
 * 取得できなかった場合は指定の有無が分からないので、properties を持たない別の形にしている。
 */
export type LayerPointInfo =
  | {
      definition: ReinfolibLayerDefinition;
      properties: Record<string, unknown> | null;
      asOf: string | null;
    }
  | {
      definition: ReinfolibLayerDefinition;
      fetchFailed: true;
    };

interface GeoJsonFeatureLike {
  geometry?: GeoJsonGeometryLike | null;
  properties?: Record<string, unknown> | null;
}

interface GeoJsonFeatureCollectionLike {
  features?: GeoJsonFeatureLike[];
}

// XKT001 は「都市計画区域」の外側ポリゴン（kubun_id 21）と、市街化区域（22）・市街化調整区域（23）の
// 内側ポリゴンが入れ子状に重なる構造。両方に点が入っていても、内側（具体的な区域区分）を優先する。
function pickMostSpecificFeature(features: GeoJsonFeatureLike[], point: Position): GeoJsonFeatureLike | undefined {
  const matched = features.filter((feature) => isPointInGeometry(point, feature.geometry));
  if (matched.length <= 1) {
    return matched[0];
  }
  return (
    matched.find((feature) => {
      const kubunId = String(feature.properties?.kubun_id);
      return kubunId === '22' || kubunId === '23';
    }) ?? matched[0]
  );
}

async function fetchLayerPointInfo(
  baseUrl: string,
  definition: ReinfolibLayerDefinition,
  point: Position,
  tile: TileCoords,
  zoom: number,
): Promise<LayerPointInfo> {
  const url = `${baseUrl}/tiles/${definition.apiId}/${zoom}/${tile.x}/${tile.y}`;
  try {
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`不動産情報ライブラリAPIプロキシへのリクエストに失敗しました (status: ${response.status})`);
    }
    const data = (await response.json()) as GeoJsonFeatureCollectionLike;
    const features = Array.isArray(data.features) ? data.features : [];
    const matched = pickMostSpecificFeature(features, point);
    const asOfSource = matched ?? features[0];
    return {
      definition,
      properties: matched?.properties ?? null,
      asOf: extractAsOfFromIndex(asOfSource?.properties?._index),
    };
  } catch (error) {
    console.warn(`${definition.apiId} の取得に失敗しました:`, error);
    return { definition, fetchFailed: true };
  }
}

// ポップアップ・印刷用グリッドの両方で共通して使う、1レイヤー分の中身（見出し・
// データ基準時点・属性テーブル、「指定無し」、または取得失敗の表示）を組み立てる。
function buildLayerInfoInnerHtml(info: LayerPointInfo): string {
  const { definition } = info;
  const heading = `<h4 class="reinfolib-info__heading">${escapeHtml(definition.name)}</h4>`;
  if ('fetchFailed' in info) {
    return `${heading}<p class="reinfolib-info__error">情報を取得できませんでした</p>`;
  }
  const { properties, asOf } = info;
  const asOfHtml = asOf ? `<p class="reinfolib-info__as-of">${escapeHtml(asOf)}時点のデータ</p>` : '';
  if (!properties) {
    return `${heading}<p class="reinfolib-info__empty">指定無し</p>`;
  }
  const rows = Object.entries(properties)
    .filter(([key, value]) => {
      if (value === '' || value === null || value === undefined) {
        return false;
      }
      // XKT001 では kubun_id を区域区分の内訳として表示する
      if (key === 'kubun_id' && definition.apiId === 'XKT001') {
        return true;
      }
      return !EXCLUDED_KEYS.has(key);
    })
    .map(([key, value]) => {
      const label = labelForKey(definition.apiId, key, definition.name);
      const displayValue = displayValueForKey(definition.apiId, key, value);
      return `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(displayValue)}</td></tr>`;
    })
    .join('');
  return `${heading}${asOfHtml}<table class="reinfolib-info__table">${rows}</table>`;
}

export function buildCombinedPopupHtml(results: LayerPointInfo[]): string {
  const sections = results.map(
    (info) => `<section class="reinfolib-popup__section">${buildLayerInfoInnerHtml(info)}</section>`,
  );
  return `<div class="reinfolib-popup">${sections.join('')}</div>`;
}

// 印刷2ページ目のグリッドの列数。
const PRINT_GRID_COLUMNS = 3;

// 印刷2ページ目用: 6レイヤー分の情報を3列×2行で並べる。
// CSS Grid/Flexboxはブラウザの印刷ページ分割との相性が悪く、内容が消えてしまう
// ことがあるため、印刷での実績が長い <table> による行・列構成を用いる。
export function buildPrintGridHtml(results: LayerPointInfo[]): string {
  const rows: string[] = [];
  for (let i = 0; i < results.length; i += PRINT_GRID_COLUMNS) {
    const cells = results
      .slice(i, i + PRINT_GRID_COLUMNS)
      .map((info) => `<td class="reinfolib-print-grid__cell">${buildLayerInfoInnerHtml(info)}</td>`)
      .join('');
    rows.push(`<tr>${cells}</tr>`);
  }
  return `<table class="reinfolib-print-grid__table">${rows.join('')}</table>`;
}

// 印刷時、1ページ目に地図、2ページ目に直近クリックした地点の情報を
// 3列グリッドで表示するための、画面上は非表示の印刷専用コンテナのID。
export const PRINT_INFO_CONTAINER_ID = 'reinfolib-print-info';
// 印刷専用コンテナに内容が入ったことを示すクラス（このクラスが無い間は
// 印刷しても2ページ目を追加しない）。
const PRINT_INFO_READY_CLASS = 'reinfolib-print-grid--has-content';

/**
 * 右クリックメニューの「情報を表示」項目から呼び出す関数を生成する。
 * 呼び出されると、その地点における不動産情報ライブラリ6レイヤー分の情報を
 * まとめてポップアップ表示する。表示中（チェックボックスON）かどうかに関わらず、
 * 常に全レイヤーの情報を取得する。
 * あわせて、印刷用コンテナ（`#reinfolib-print-info`）にも同じ情報を
 * 3列グリッドで書き込み、印刷時に2ページ目として出力できるようにする。
 * `VITE_REINFOLIB_PROXY_URL` が未設定の場合は何もしない関数を返す。
 *
 * 呼び出し側でクリック地点に追加したアイコン（マーカー）を第2引数で渡すと、
 * そのポップアップが閉じられたタイミング（×ボタン・別地点での再表示等）で
 * アイコンも一緒に地図から削除する。ポップアップを開いたまま印刷する分には
 * 削除されない（印刷はポップアップを閉じる操作ではないため）。
 */
export function createReinfolibInfoHandler(
  map: L.Map,
  baseUrl: string | undefined = import.meta.env?.VITE_REINFOLIB_PROXY_URL,
): (latlng: L.LatLng, marker?: L.Marker) => void {
  if (!baseUrl) {
    return () => {};
  }
  const trimmedBaseUrl = baseUrl.replace(/\/$/, '');

  // 現在表示中のポップアップに対応するアイコン（無ければ null）
  let currentMarker: L.Marker | null = null;

  // ポップアップが閉じられたら（×ボタン・別の地点での再表示等）印刷用
  // コンテナをクリアし、対応するアイコンも地図から削除する。
  // ポップアップを表示していない状態で印刷した場合に、直前に見ていた
  // 地点の情報・アイコンが残ってしまわないようにするため。
  map.on('popupclose', () => {
    const printContainer = document.getElementById(PRINT_INFO_CONTAINER_ID);
    if (printContainer) {
      printContainer.innerHTML = '';
      printContainer.classList.remove(PRINT_INFO_READY_CLASS);
    }
    if (currentMarker) {
      currentMarker.remove();
      currentMarker = null;
    }
  });

  return (latlng: L.LatLng, marker?: L.Marker) => {
    currentMarker = marker ?? null;
    const zoom = Math.min(Math.max(Math.round(map.getZoom()), MIN_ZOOM), MAX_ZOOM);
    const point: Position = [latlng.lng, latlng.lat];
    const tile = latLngToTileCoords(latlng.lat, latlng.lng, zoom);

    const popup = L.popup({ maxWidth: 320, minWidth: 240 })
      .setLatLng(latlng)
      .setContent('<div class="reinfolib-popup"><p>読み込み中...</p></div>')
      .openOn(map);

    Promise.all(
      REINFOLIB_LAYER_DEFINITIONS.map((definition) =>
        fetchLayerPointInfo(trimmedBaseUrl, definition, point, tile, zoom),
      ),
    ).then((results) => {
      const currentLatLng = popup.getLatLng();
      // 取得中に別の場所が選択され、このポップアップが既に閉じられている/
      // 移動している場合は反映しない（印刷用コンテナも同様に反映しない）。
      if (map.hasLayer(popup) && currentLatLng && currentLatLng.equals(latlng)) {
        popup.setContent(buildCombinedPopupHtml(results));

        const printContainer = document.getElementById(PRINT_INFO_CONTAINER_ID);
        if (printContainer) {
          printContainer.innerHTML = buildPrintGridHtml(results);
          printContainer.classList.add(PRINT_INFO_READY_CLASS);
        }
      }
    });
  };
}

class ReinfolibTileLayer extends L.GridLayer {
  private readonly featureGroup = L.featureGroup();
  private readonly loadedTiles = new Set<string>();
  private loadGeneration = 0;

  constructor(
    private readonly baseUrl: string,
    private readonly definition: ReinfolibLayerDefinition,
  ) {
    super({
      minZoom: MIN_ZOOM,
      maxZoom: MAX_ZOOM,
      minNativeZoom: MIN_ZOOM,
      maxNativeZoom: MAX_ZOOM,
      attribution: ATTRIBUTION,
    });
  }

  onAdd(map: L.Map): this {
    super.onAdd(map);
    ensureReinfolibPatternDefs(map.getContainer().ownerDocument);
    this.featureGroup.addTo(map);
    map.on('zoomstart', this.handleZoomStart, this);
    return this;
  }

  onRemove(map: L.Map): this {
    map.off('zoomstart', this.handleZoomStart, this);
    super.onRemove(map);
    this.featureGroup.remove();
    this.featureGroup.clearLayers();
    this.loadedTiles.clear();
    this.loadGeneration += 1;
    return this;
  }

  // ズームが始まるとタイル境界（タイル座標とズームレベルに依存する）が変わるため、
  // 過去ズームで抽出した図形は破棄して作り直す。
  private handleZoomStart(): void {
    this.loadGeneration += 1;
    this.loadedTiles.clear();
    this.featureGroup.clearLayers();
  }

  protected createTile(coords: L.Coords, done: L.DoneCallback): HTMLElement {
    // 実際の描画は緯度経度ベースの featureGroup に対して行うため、
    // GridLayer が管理するタイル要素自体は何も表示しないプレースホルダーでよい。
    // 色分け表示はあくまで視覚的な補助であり、詳細情報は右クリックメニューから
    // 表示するポップアップ（createReinfolibInfoHandler）で表示するため、
    // 個々の図形にはポップアップを紐付けない。
    const tile = document.createElement('div');
    const key = `${coords.z}/${coords.x}/${coords.y}`;
    const generation = this.loadGeneration;
    const url = `${this.baseUrl}/tiles/${this.definition.apiId}/${coords.z}/${coords.x}/${coords.y}`;

    fetch(url)
      .then((response) => {
        if (!response.ok) {
          throw new Error(`不動産情報ライブラリAPIプロキシへのリクエストに失敗しました (status: ${response.status})`);
        }
        return response.json();
      })
      .then((data) => {
        // フェッチ中にズームが始まった場合は生成世代が変わっているので破棄する
        if (generation !== this.loadGeneration) {
          done(undefined, tile);
          return;
        }
        if (!this.loadedTiles.has(key)) {
          this.loadedTiles.add(key);
          data.features = splitClippedFeatures(data, this.definition.apiId, coords);
          L.geoJSON(data, {
            style: (feature) =>
              getReinfolibRenderStyle(this.definition.apiId, feature as ReinfolibRenderFeature | undefined),
          }).addTo(this.featureGroup);
        }
        done(undefined, tile);
      })
      .catch((error: Error) => {
        console.warn(error.message);
        done(error, tile);
      });

    return tile;
  }
}

/**
 * 不動産情報ライブラリのオーバーレイレイヤー一覧を生成する。
 * `VITE_REINFOLIB_PROXY_URL` が未設定の場合は空を返し、レイヤーコントロールに追加しない
 * （APIキーはプロキシ側だけが保持するため、プロキシURLが無ければこの機能自体を使えない）。
 */
export function getReinfolibOverlays(
  baseUrl: string | undefined = import.meta.env?.VITE_REINFOLIB_PROXY_URL,
): Record<string, L.Layer> {
  if (!baseUrl) {
    console.info('VITE_REINFOLIB_PROXY_URL が未設定のため、不動産情報ライブラリのレイヤーは追加しません');
    return {};
  }
  const trimmedBaseUrl = baseUrl.replace(/\/$/, '');
  const overlays: Record<string, L.Layer> = {};
  for (const definition of REINFOLIB_LAYER_DEFINITIONS) {
    overlays[`不動産情報ライブラリ (${definition.name})`] = new ReinfolibTileLayer(trimmedBaseUrl, definition);
  }
  return overlays;
}
