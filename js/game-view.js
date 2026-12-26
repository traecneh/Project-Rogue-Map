// World coordinates are in game cells. Leaflet CRS.Simple projects the top
// edge to negative Y, so grid row zero is 4096 cells above the CRS origin.
const WIDTH = 8192, HEIGHT = 4096, CHUNK = 16, COLUMNS = WIDTH / CHUNK;
const NATIVE_ZOOM = 4;
const DETAIL_ZOOM = 1;
const TILE_SIZE = 256;

export function decodeWorld(buffer) {
  const view = new DataView(buffer);
  if (view.getUint32(0) !== 0x50524731) throw new Error('Unknown Game View format');
  const chunkCount = view.getUint32(4, true);
  const frameCount = view.getUint32(8, true);
  const count = view.getUint32(12, true);
  const gridSize = COLUMNS * (HEIGHT / CHUNK);
  const grid = new Uint16Array(buffer, 16, gridSize);
  const chunks = new Uint16Array(buffer, 16 + grid.byteLength, chunkCount * 256);
  const start = 16 + grid.byteLength + chunks.byteLength;
  const pixels = start + count * 6;
  if (pixels + frameCount * 768 !== buffer.byteLength ||
      grid.some(id => id >= chunkCount) || chunks.some(id => id >= frameCount)) {
    throw new Error('Invalid Game View data');
  }

  // Only occupied chunks have a second set of indices. The original terrain
  // stays shared between repeated chunks, even with objects enabled.
  const decorated = new Map();
  for (let i = start; i < pixels; i += 6) {
    const pos = view.getUint32(i, true), frame = view.getUint16(i + 4, true);
    if (pos >= WIDTH * HEIGHT || frame >= frameCount) throw new Error('Invalid object location');
    const x = pos % WIDTH, y = Math.floor(pos / WIDTH);
    const key = (y >> 4) * COLUMNS + (x >> 4);
    if (!decorated.has(key)) {
      const offset = grid[key] * 256;
      decorated.set(key, chunks.slice(offset, offset + 256));
    }
    decorated.get(key)[(y % CHUNK) * CHUNK + x % CHUNK] = frame;
  }

  // Reduce each already-composited frame independently. At low zoom this
  // prevents both sampling adjacent sprites and drawing thousands of source images.
  const levels = [];
  const rgb = new Uint8Array(buffer, pixels);
  const full = new Uint32Array(frameCount * 256);
  for (let i = 0, j = 0; i < full.length; i++, j += 3) {
    full[i] = 0xff000000 | rgb[j + 2] << 16 | rgb[j + 1] << 8 | rgb[j];
  }
  levels[NATIVE_ZOOM] = full;
  for (let z = NATIVE_ZOOM - 1; z >= DETAIL_ZOOM; z--) {
    const src = levels[z + 1], width = 1 << z;
    const dst = new Uint32Array(src.length / 4);
    for (let i = 0; i < dst.length; i++) {
      const p = 4 * i - 2 * (i % width);
      const a = src[p], b = src[p + 1], c = src[p + width * 2], d = src[p + width * 2 + 1];
      const rb = (a & 0xff00ff) + (b & 0xff00ff) + (c & 0xff00ff) + (d & 0xff00ff) + 0x20002;
      const green = (a & 0xff00) + (b & 0xff00) + (c & 0xff00) + (d & 0xff00) + 0x200;
      dst[i] = 0xff000000 | ((rb >> 2) & 0xff00ff) | ((green >> 2) & 0xff00);
    }
    levels[z] = dst;
  }
  return { grid, chunks, decorated, levels };
}

export function paintTile(world, { x, y, z }, showObjects, out) {
  const scale = 1 << z, frames = world.levels[z];
  const side = TILE_SIZE / scale;
  const left = x * side, top = HEIGHT + y * side;
  const across = side / CHUNK;
  for (let cy = 0; cy < across; cy++) {
    for (let cx = 0; cx < across; cx++) {
      const key = (top / CHUNK + cy) * COLUMNS + left / CHUNK + cx;
      const variant = showObjects && world.decorated.get(key);
      const cells = variant || world.chunks;
      const offset = variant ? 0 : world.grid[key] * 256;
      for (let j = 0; j < CHUNK; j++) {
        let row = ((cy * CHUNK + j) * TILE_SIZE + cx * CHUNK) * scale;
        for (let i = 0; i < CHUNK; i++) {
          let src = cells[offset + j * CHUNK + i] * scale * scale;
          let dst = row + i * scale;
          for (let dy = 0; dy < scale; dy++, dst += TILE_SIZE) {
            for (let dx = 0; dx < scale; dx++) out[dst + dx] = frames[src++];
          }
        }
      }
    }
  }
}

async function loadWorld() {
  const response = await fetch(new URL('../data/game-view.bin', import.meta.url));
  if (!response.ok) throw new Error('Game View download failed');
  const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
  return decodeWorld(await new Response(stream).arrayBuffer());
}

function createTerrain(L, world, objects) {
  const layer = L.gridLayer({
    pane: 'game-view', tileSize: TILE_SIZE, minZoom: DETAIL_ZOOM, maxNativeZoom: NATIVE_ZOOM,
    bounds: [[0, 0], [HEIGHT, WIDTH]], noWrap: true, keepBuffer: 1,
    updateWhenIdle: false, updateInterval: 40, className: 'game-terrain'
  });
  // A synchronous GridLayer tile is populated before Leaflet inserts it.
  const image = new ImageData(TILE_SIZE, TILE_SIZE);
  const pixels = new Uint32Array(image.data.buffer);
  layer.createTile = coords => {
    const tile = document.createElement('canvas');
    tile.width = tile.height = TILE_SIZE;
    paintTile(world, coords, objects.checked, pixels);
    tile.getContext('2d', { alpha: false }).putImageData(image, 0, 0);
    return tile;
  };
  return layer;
}

export function setupGameView({ L, map, revealDestination }) {
  const classic = document.querySelector('#btnClassic');
  const game = document.querySelector('#btnGameView');
  const options = document.querySelector('#gameOptions');
  const objects = document.querySelector('#gameObjects');
  const status = document.querySelector('#gameStatus');
  const native = document.querySelector('#btnNative');
  let selected = false, layer = null, pending = null;

  function refresh() {
    for (const [button, active] of [[classic, !selected], [game, selected]]) {
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    options.hidden = !selected;
    map.getContainer().classList.toggle('game-detail', selected && !!layer && map.getZoom() >= 3);
    status.textContent = !selected ? '' : !layer ? 'Loading game art…'
      : map.getZoom() < DETAIL_ZOOM ? 'Zoom in or select 1:1 to see game art.' : '';
  }

  function select(enabled) {
    selected = enabled;
    refresh();
    if (!enabled) {
      if (layer) layer.remove();
    } else if (layer) {
      layer.addTo(map);
    } else if (!pending) {
      pending = loadWorld().then(world => {
        layer = createTerrain(L, world, objects);
        if (selected) layer.addTo(map);
        refresh();
      }).catch(error => {
        console.warn('Game View unavailable', error);
        if (selected) {
          select(false);
          status.textContent = 'Couldn’t load game art. Select Game View to retry.';
        }
        layer = null;
      }).finally(() => { pending = null; });
    }
  }
  classic.addEventListener('click', () => select(false));
  game.addEventListener('click', () => select(true));
  objects.addEventListener('change', () => layer?.redraw());
  native.addEventListener('click', () => {
    map.stop();
    map.setZoom(NATIVE_ZOOM, { animate: false });
    revealDestination();
  });
  map.on('zoomend', () => { if (selected) refresh(); });
  game.disabled = false;
}
