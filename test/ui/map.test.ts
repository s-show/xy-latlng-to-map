/**
 * 地図の右クリックメニューのテスト。
 *
 * 検証対象:
 * - 「ここを中心に表示」がメニュー最末尾に追加されている
 * - メニューを実行するとクリック地点を中心に移動する
 *
 * 検証限界（手動確認対象）:
 * - 実際の Leaflet アニメーションやタイルの見た目はこのテストでは確認しない
 */
import L from 'leaflet';
import { createMapContext } from '../../src/js/map.js';
import type { MapContext } from '../../src/js/map.js';
import type { ContextMenuEvent } from '../../src/js/interface.js';

type MenuItem = { text: string; callback: (e: ContextMenuEvent) => void };

function getMenuItems(ctx: MapContext): MenuItem[] {
  return (ctx.map.options as unknown as { contextmenuItems?: MenuItem[] }).contextmenuItems ?? [];
}

describe('map right-click context menu', () => {
  let container: HTMLDivElement;
  let ctx: MapContext;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    ctx = createMapContext(container, {
      doc: document,
      reinfolibProxyUrl: '',
      googleMapsApiKey: '',
      notify: () => {},
    });
  });

  afterEach(() => {
    ctx.dispose();
    container.remove();
  });

  test('メニュー最末尾に「ここを中心に表示」がある', () => {
    const items = getMenuItems(ctx);
    expect(items[items.length - 1]?.text).toBe('ここを中心に表示');
    expect(items.map((item) => item.text)).toEqual([
      '円を追加',
      'アイコンを追加',
      'この地点からの距離を計測',
      'この地点までの距離を計測',
      '不動産情報ライブラリの情報を表示',
      'ここを中心に表示',
    ]);
  });

  test('「ここを中心に表示」を選ぶと、クリック地点を現在のズームで中心に表示する', () => {
    const items = getMenuItems(ctx);
    const item = items.find((candidate) => candidate.text === 'ここを中心に表示');
    expect(item).toBeDefined();

    const target = L.latLng(35.7, 139.8);
    const before = ctx.map.getCenter();
    item!.callback({
      latlng: target,
      layerPoint: L.point(0, 0),
      containerPoint: L.point(0, 0),
    });

    const after = ctx.map.getCenter();
    expect(after.lat).not.toBeCloseTo(before.lat, 6);
    expect(after.lat).toBeCloseTo(target.lat, 6);
    expect(after.lng).toBeCloseTo(target.lng, 6);
    expect(ctx.map.getZoom()).toBe(15);
  });
});
