import L from 'leaflet';
import {
  getZoomScale,
  setZoomScale,
  compensatedIcon,
  applyZoomScale,
} from '../../src/js/zoomScale.js';
import { createMarker } from '../../src/js/marker.js';
import { addCircle } from '../../src/js/circle.js';
import { createMeasurementState, measureLength } from '../../src/js/measurement.js';
import { createMarkerIcons } from '../../src/js/mapIcons.js';

function createTestMap(): { map: L.Map; container: HTMLDivElement } {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const map = L.map(container).setView([35.658, 139.745], 15);
  return { map, container };
}

function iconSize(icon: L.Icon | L.DivIcon): { x: number; y: number } {
  return icon.options.iconSize ? L.point(icon.options.iconSize) : { x: NaN, y: NaN };
}

function iconAnchor(icon: L.Icon | L.DivIcon): { x: number; y: number } {
  return icon.options.iconAnchor ? L.point(icon.options.iconAnchor) : { x: NaN, y: NaN };
}

describe('zoomScale', () => {
  afterEach(() => {
    setZoomScale(1);
  });

  test('compensatedIcon divides icon size and anchor by z without mutating the base icon', () => {
    const icons = createMarkerIcons((name, ext) => `/assets/${name}.${ext}`).markers;
    const base = icons.red;
    const compensated = compensatedIcon(base, 1.5);

    const size = iconSize(compensated);
    const anchor = iconAnchor(compensated);
    expect(compensated).not.toBe(base);
    expect(size.x).toBeCloseTo(25 / 1.5);
    expect(size.y).toBeCloseTo(25 / 1.5);
    expect(anchor.x).toBeCloseTo(12.5 / 1.5);
    expect(anchor.y).toBeCloseTo(12.5 / 1.5);

    expect(iconSize(base).x).toBe(25);
    expect(iconSize(base).y).toBe(25);
    expect(iconAnchor(base).x).toBe(12.5);
    expect(iconAnchor(base).y).toBe(12.5);
  });

  test('compensatedIcon returns a cached clone per (iconUrl, size, anchor, z)', () => {
    const icons = createMarkerIcons((name, ext) => `/assets/${name}.${ext}`).markers;
    const base = icons.red;

    const a = compensatedIcon(base, 2);
    const b = compensatedIcon(base, 2);
    expect(a).toBe(b);

    const c = compensatedIcon(base, 1.5);
    expect(c).not.toBe(a);
  });

  test('compensatedIcon returns the base icon unchanged at z=1', () => {
    const icons = createMarkerIcons((name, ext) => `/assets/${name}.${ext}`).markers;
    const base = icons.red;
    expect(compensatedIcon(base, 1)).toBe(base);
  });

  test('creation at zoom 1.5 renders compensated values immediately', () => {
    setZoomScale(1.5);
    const icons = createMarkerIcons((name, ext) => `/assets/${name}.${ext}`).markers;
    const centerMarkers = createMarkerIcons((name, ext) => `/assets/${name}.${ext}`).centerMarkers;
    const { map, container } = createTestMap();
    try {
      const measurementState = createMeasurementState();

      const marker = createMarker(35.658, 139.745, 'red', {
        map,
        measurementState,
        icons,
      }).addTo(map);
      expect(iconSize(marker.getIcon()).x).toBeCloseTo(25 / 1.5);
      expect(iconAnchor(marker.getIcon()).x).toBeCloseTo(12.5 / 1.5);

      const { circle, marker: centerMarker } = addCircle(
        L.latLng(35.658, 139.745),
        500,
        '#ff4500',
        'red',
        { map, measurementState, icons: centerMarkers },
      );
      circle.addTo(map);
      centerMarker.addTo(map);
      expect(circle.options.weight).toBeCloseTo(3 / 1.5);
      expect(iconSize(centerMarker.getIcon()).x).toBeCloseTo(30 / 1.5);

      const state = createMeasurementState();
      state.locations.start = L.latLng(35.65858, 139.745433);
      state.locations.end = L.latLng(35.681236, 139.767125);
      const polyline = measureLength(map, state, 'point');
      expect(polyline).not.toBe(false);
      expect((polyline as L.Polyline).options.weight).toBeCloseTo(4 / 1.5);
    } finally {
      map.remove();
      container.remove();
    }
  });

  test('applyZoomScale re-applies size/weight from stored base specs', () => {
    const icons = createMarkerIcons((name, ext) => `/assets/${name}.${ext}`).markers;
    const centerMarkers = createMarkerIcons((name, ext) => `/assets/${name}.${ext}`).centerMarkers;
    const { map, container } = createTestMap();
    try {
      const measurementState = createMeasurementState();

      const marker = createMarker(35.658, 139.745, 'red', {
        map,
        measurementState,
        icons,
      }).addTo(map);

      const { circle } = addCircle(
        L.latLng(35.658, 139.741),
        500,
        '#ff4500',
        'blue',
        { map, measurementState, icons: centerMarkers },
      );
      circle.addTo(map);

      const state = createMeasurementState();
      state.locations.start = L.latLng(35.65858, 139.745433);
      state.locations.end = L.latLng(35.681236, 139.767125);
      const polyline = measureLength(map, state, 'point') as L.Polyline;

      applyZoomScale(map, 1.5);

      expect(iconSize(marker.getIcon()).x).toBeCloseTo(25 / 1.5);
      expect(iconAnchor(marker.getIcon()).x).toBeCloseTo(12.5 / 1.5);
      expect(circle.options.weight).toBeCloseTo(3 / 1.5);
      expect(polyline.options.weight).toBeCloseTo(4 / 1.5);

      // Re-applying at a later zoom re-bases off the ORIGINAL base specs, never the compensated current value
      applyZoomScale(map, 2);
      expect(iconSize(marker.getIcon()).x).toBeCloseTo(25 / 2);
      expect(circle.options.weight).toBeCloseTo(3 / 2);
      expect(polyline.options.weight).toBeCloseTo(4 / 2);
    } finally {
      map.remove();
      container.remove();
    }
  });

  test('getZoomScale reflects setZoomScale', () => {
    expect(getZoomScale()).toBe(1);
    setZoomScale(2);
    expect(getZoomScale()).toBe(2);
    setZoomScale(1);
    expect(getZoomScale()).toBe(1);
  });
});
