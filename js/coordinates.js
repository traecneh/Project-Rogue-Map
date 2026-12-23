export function mapLat(y, imageHeight, invertY) {
  return invertY ? imageHeight - y : y;
}

// Return null for a name so ordinary searches keep their existing behavior.
export function parseCoordinateSearch(text, width, height) {
  const value = text.trim();
  const match = /^(?:x\s*:?\s*)?(-?\d+)(?:\s*,\s*|\s+)(?:y\s*:?\s*)?(-?\d+)$/i.exec(value);
  if (!match) {
    if (/^(?:x\s*:?\s*)?-?\d[\d.,\s:y+-]*$/i.test(value) || /^x\s*:/i.test(value)) {
      return { error: 'Enter two whole numbers, like 1355, 3539.' };
    }
    return null;
  }
  const x = Number(match[1]), y = Number(match[2]);
  if (!width || !height) return { error: 'Map is still loading.' };
  if (x < 0 || y < 0 || x >= width || y >= height) {
    return { error: 'Use X 0–' + (width - 1) + ' and Y 0–' + (height - 1) + '.' };
  }
  return { x, y };
}

export function localeAtTile(data, { x, y }) {
  const size = data?.chunk_size;
  const row = data?.chunk_rows?.[Math.floor(y / size)];
  if (!row) return '';
  const column = Math.floor(x / size);
  // Each nonempty run is start:endExclusive:localeId in chunk coordinates.
  for (const run of row.split(' ')) {
    const [start, end, id] = run.split(':').map(Number);
    if (column < start) break;
    if (column < end) return data.locales.find(item => item.id === id)?.name || '';
  }
  return '';
}

export function gameXYFromLatLng(latlng, { imageWidth, imageHeight, invertY, clamp }) {
  const x = clamp(Math.round(latlng.lng), 0, imageWidth);
  const yTop = clamp(Math.round(latlng.lat), 0, imageHeight);
  return [x, invertY ? imageHeight - yTop : yTop];
}

export function floorConfig(floors, floor) {
  return floors[floor] || floors.overworld;
}

export function floorForX(x, floorWidth) {
  return Number.isFinite(x) && x >= floorWidth ? 'underground' : 'overworld';
}

export function floorLabelForX(x, floorWidth) {
  return floorForX(x, floorWidth) === 'underground' ? 'UG' : 'OW';
}

export function floorLocalX(x, floor, floors) {
  return x - floorConfig(floors, floor).offset;
}

export function globalFloorX(localX, floor, floors) {
  return floorConfig(floors, floor).offset + localX;
}

export function clampFloorX(x, floor, floors, clamp) {
  const cfg = floorConfig(floors, floor);
  return clamp(x, cfg.minX, cfg.maxX - 1);
}

export function floorBounds(floor, floors, imageHeight, toFloorLL, latLngBounds) {
  const cfg = floorConfig(floors, floor);
  return latLngBounds(toFloorLL(floor, cfg.minX, 0), toFloorLL(floor, cfg.maxX, imageHeight));
}

export function floorViewportBounds(
  floor,
  floors,
  imageHeight,
  toFloorLL,
  latLngBounds,
  paddingX,
  paddingY
) {
  const cfg = floorConfig(floors, floor);
  return latLngBounds(
    toFloorLL(floor, cfg.minX - paddingX, -paddingY),
    toFloorLL(floor, cfg.maxX + paddingX, imageHeight + paddingY)
  );
}
