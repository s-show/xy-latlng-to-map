import L from 'leaflet';

let currentZoomScale = 1.0;

export function getZoomScale(): number {
  return currentZoomScale;
}

export function setZoomScale(z: number): void {
  currentZoomScale = z;
}

const iconCache = new Map<string, L.Icon>();

export function compensatedIcon(icon: L.Icon, z: number): L.Icon {
  if (z === 1) {
    return icon;
  }
  const size = icon.options.iconSize !== undefined ? L.point(icon.options.iconSize) : undefined;
  const anchor = icon.options.iconAnchor !== undefined ? L.point(icon.options.iconAnchor) : undefined;
  if (size === undefined || anchor === undefined) {
    return icon;
  }
  const key = `${icon.options.iconUrl}|${size.x},${size.y}|${anchor.x},${anchor.y}|${z}`;
  const cached = iconCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const compensated = L.icon({
    ...icon.options,
    iconSize: L.point(size.x / z, size.y / z),
    iconAnchor: L.point(anchor.x / z, anchor.y / z),
  });
  iconCache.set(key, compensated);
  return compensated;
}

/** Returns the icon compensated for the current zoom factor. */
export function getScaledIcon(icon: L.Icon, z: number): L.Icon {
  return compensatedIcon(icon, z);
}

interface MeasurePolylineSpec {
  readonly weight: number;
  readonly arrowSizePx: number;
}

const markerBaseIcons = new WeakMap<L.Marker, L.Icon>();
const circleBaseWeights = new WeakMap<L.Circle, number>();
const polylineBaseSpecs = new WeakMap<L.Polyline, MeasurePolylineSpec>();

export function registerScaledMarker(marker: L.Marker, baseIcon: L.Icon): void {
  markerBaseIcons.set(marker, baseIcon);
}

export function registerScaledCircle(circle: L.Circle, baseWeight: number): void {
  circleBaseWeights.set(circle, baseWeight);
}

export function registerScaledMeasurePolyline(
  polyline: L.Polyline,
  baseWeight: number,
  baseArrowSizePx: number,
): void {
  polylineBaseSpecs.set(polyline, { weight: baseWeight, arrowSizePx: baseArrowSizePx });
}

export function applyZoomScale(map: L.Map, z: number): void {
  map.eachLayer((layer) => {
    if (layer instanceof L.Marker) {
      const baseIcon = markerBaseIcons.get(layer);
      if (baseIcon !== undefined) {
        layer.setIcon(compensatedIcon(baseIcon, z));
      }
      return;
    }
    if (layer instanceof L.Circle) {
      const baseWeight = circleBaseWeights.get(layer);
      if (baseWeight !== undefined) {
        layer.setStyle({ weight: baseWeight / z });
      }
      return;
    }
    if (layer instanceof L.Polyline) {
      const polylineSpec = polylineBaseSpecs.get(layer);
      if (polylineSpec !== undefined) {
        layer.setStyle({ weight: polylineSpec.weight / z });
        layer.arrowheads({ yawn: 45, size: `${polylineSpec.arrowSizePx / z}px` });
        layer.redraw();
      }
    }
  });
}
