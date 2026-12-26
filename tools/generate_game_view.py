"""Build the optional Game View layer from verified terrain and archived placements."""
import argparse
import base64
from collections import defaultdict
import gzip
from io import BytesIO
from pathlib import Path
import struct

import numpy as np
from PIL import Image

from render_map_candidate import DEFAULT_EXTRACTED_DIR, LIVE_MAP_PATH, load_map_arrays, load_tile_rgb_palette, read_json


def sheet(path):
    image = Image.open(BytesIO(base64.b64decode(read_json(path)["Data"]))).convert("RGBA")
    if image.width != 512 or image.height % 16:
        raise ValueError(f"Unexpected sheet dimensions in {path}")
    return np.asarray(image).reshape(-1, 16, 32, 16, 4).transpose(0, 2, 1, 3, 4).reshape(-1, 16, 16, 4)


def build(source, graphics, archive):
    _, grid, chunks = load_map_arrays(source / "map.json")
    used, lookup = np.unique(grid[:, :256].T, return_inverse=True)
    grid = lookup.reshape(256, 512).astype("<u2")
    if chunks[1, used].any():
        raise ValueError("New second-layer tiles need review before rendering.")
    bank = chunks[0, used].transpose(0, 2, 1)
    ids, indices = np.unique(bank, return_inverse=True)
    indices = indices.astype("<u2").reshape(bank.shape)
    definitions = {row["id"]: row for row in read_json(source / "tiles.json")["tiles"]}
    if any(any(definitions[i][key].values()) for i in ids for key in ("base_override_frame", "overlay_frame")):
        raise ValueError("New frame overrides need review before rendering.")

    # Compare the entire reconstruction to the Classic image without expanding an RGB world atlas.
    palette = load_tile_rgb_palette(source / "tiles.json")
    classic = np.asarray(Image.open(LIVE_MAP_PATH).convert("RGB"))
    for y, row in enumerate(grid):
        line = bank[row].transpose(1, 0, 2).reshape(16, 8192)
        if not np.array_equal(palette[line], classic[16*y:16*y+16]):
            raise ValueError(f"Terrain differs from Classic at chunk row {y}")

    art = sheet(graphics / "tiles.json")[ids]
    key = np.array([255, 0, 255], dtype=np.uint8)
    if np.any(art[:, :, :, 3] != 255) or np.all(art[:, :, :, :3] == key, axis=3).any():
        raise ValueError("Unexpected transparency on ground tiles")
    frames = list(art[:, :, :, :3])
    objects = sheet(graphics / "objects.json")
    types = {o["id"]: o for o in read_json(source / "objecttypes.json")["objecttypes"]}
    placements = defaultdict(list)
    for obj in read_json(archive):
        x, y = obj["x"], obj["y"]
        if not (0 <= x < 8192 and 0 <= y < 4096):
            raise ValueError("Object outside the map")
        placements[x, y].append(obj)

    # Deduplicate composite sprites. Only the sparse list of changed cells needs toggling at runtime.
    composites = {}
    changes = bytearray()
    for (x, y), group in sorted(placements.items()):
        chunk = grid[y // 16, x // 16]
        ground = indices[chunk, y % 16, x % 16]
        if any(t["tile"] != ids[ground] for t in group):
            raise ValueError(f"Archived terrain changed at {x}, {y}. Review object placement.")
        if not ids[ground] or any(t["id"] is None for t in group):
            continue
        if len(group) > 1 and len({t["id"] for t in group}) > 1 and any(t["name"] != "Fence" for t in group):
            continue
        slots = []
        for t in group:
            obj = types[t["id"]]
            f = obj["frames"][0]
            if obj["name"] != t["name"] or f["w"] != 16 or f["h"] != 16 or f["x"] % 16 or f["y"] % 16:
                raise ValueError(f"Review object {t['id']}")
            slot = f["y"] // 16 * 32 + f["x"] // 16
            if slot not in slots:
                slots.append(slot)
        signature = (ground, *slots)
        if signature not in composites:
            tile = frames[ground].copy()
            for slot in slots:
                sprite = objects[slot]
                ink = np.any(sprite[:, :, :3] != key, axis=2) & (sprite[:, :, 3] != 0)
                if not ink.any() or np.any(sprite[:, :, 3][ink] != 255):
                    raise ValueError(f"Unexpected object frame {slot}")
                tile[ink] = sprite[:, :, :3][ink]
            composites[signature] = len(frames)
            frames.append(tile)
        changes.extend(struct.pack("<IH", y * 8192 + x, composites[signature]))

    # Gzip keeps repeated floor pixels compact, and decoded frames are ready for direct canvas copies.
    header = struct.pack("<4sIII", b"PRG1", len(used), len(frames), len(changes) // 6)
    payload = header + grid.tobytes() + indices.tobytes() + changes + np.asarray(frames).tobytes()
    print(f"{len(used)} chunks, {len(ids)} ground sprites, {len(composites)} composites, {len(changes)//6} positions")
    return gzip.compress(payload, compresslevel=9, mtime=0)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--extracted-dir", type=Path, default=DEFAULT_EXTRACTED_DIR)
    parser.add_argument("--graphics", type=Path, required=True)
    parser.add_argument("--placements", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=Path("data/game-view.bin"))
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    packed = build(args.extracted_dir, args.graphics, args.placements)
    if args.check:
        if gzip.decompress(args.output.read_bytes()) != gzip.decompress(packed):
            raise SystemExit("Stale Game View data")
    else:
        args.output.write_bytes(packed)
    print(f"{args.output} ({len(packed):,} bytes)")
