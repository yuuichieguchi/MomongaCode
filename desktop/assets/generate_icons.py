#!/usr/bin/env python3
"""Generate self-contained momonga.png, momonga.ico, and momonga.icns icons without external dependencies."""
import math
import struct
import sys
import zlib
from pathlib import Path


def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def render_momonga_png(size: int) -> bytes:
    rows = bytearray()
    bg_r, bg_g, bg_b = 0x16, 0x1B, 0x22
    mem_r, mem_g, mem_b = 0x7F, 0xB2, 0xC9
    fur_r, fur_g, fur_b = 0xB9, 0x85, 0x5F
    face_r, face_g, face_b = 0xF1, 0xDF, 0xC4
    eye_r, eye_g, eye_b = 0x1B, 0x1F, 0x24
    radius = size * 0.22

    for y in range(size):
        rows.append(0)  # filter type 0
        ny = (y + 0.5) / size * 64.0
        for x in range(size):
            nx = (x + 0.5) / size * 64.0
            # Rounded square mask
            cx = max(radius, min(size - radius, x + 0.5))
            cy = max(radius, min(size - radius, y + 0.5))
            dx = (x + 0.5) - cx
            dy = (y + 0.5) - cy
            if dx * dx + dy * dy > radius * radius:
                rows.extend((0, 0, 0, 0))
                continue

            r, g, b = bg_r, bg_g, bg_b

            # Membrane body silhouette
            bx = (nx - 32.0) / 21.0
            by = (ny - 30.0) / 18.0
            if bx * bx + by * by <= 1.0:
                r = int(bg_r * 0.62 + mem_r * 0.38)
                g = int(bg_g * 0.62 + mem_g * 0.38)
                b = int(bg_b * 0.62 + mem_b * 0.38)

            # Ears
            for ex in (23.0, 41.0):
                edx = (nx - ex) / 4.2
                edy = (ny - 18.0) / 5.5
                if edx * edx + edy * edy <= 1.0:
                    r, g, b = fur_r, fur_g, fur_b

            # Face oval
            fx = (nx - 32.0) / 14.0
            fy = (ny - 31.0) / 12.0
            if fx * fx + fy * fy <= 1.0:
                r, g, b = face_r, face_g, face_b

            # Eyes
            for ex in (27.0, 37.0):
                if (nx - ex) ** 2 + (ny - 30.0) ** 2 <= 2.4 ** 2:
                    r, g, b = eye_r, eye_g, eye_b

            # Smile arc
            sx = nx - 32.0
            sy = ny - 34.0
            if abs(sx) <= 3.0 and abs(sy - (0.14 * (9.0 - sx * sx))) <= 1.0:
                r, g, b = fur_r, fur_g, fur_b

            # Membrane hood rim
            d = math.hypot((nx - 32.0) / 22.0, (ny - 28.0) / 12.5)
            if ny <= 29.0 and 0.90 <= d <= 1.06:
                r, g, b = mem_r, mem_g, mem_b

            # Tail curve
            if 31.0 <= nx <= 42.0 and 42.0 <= ny <= 53.0:
                tx = nx - 32.0
                target_y = 43.0 + (tx / 9.0) * 7.5
                if abs(ny - target_y) <= 1.7:
                    r, g, b = fur_r, fur_g, fur_b

            rows.extend((r, g, b, 255))

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(rows), 9)
    return b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IDAT", idat) + _png_chunk(b"IEND", b"")


def write_ico(out_path: Path, sizes: list[int]) -> None:
    images = [(s, render_momonga_png(s)) for s in sizes]
    header = struct.pack("<HHH", 0, 1, len(images))
    offset = 6 + 16 * len(images)
    entries = bytearray()
    payload = bytearray()
    for s, data in images:
        dim = 0 if s >= 256 else s
        entries.extend(struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(data), offset))
        payload.extend(data)
        offset += len(data)
    out_path.write_bytes(header + bytes(entries) + bytes(payload))


def write_icns(out_path: Path) -> None:
    chunks = bytearray()
    specs = [
        (b"icp4", 16),
        (b"icp5", 32),
        (b"icp6", 64),
        (b"ic07", 128),
        (b"ic08", 256),
        (b"ic09", 512),
    ]
    for ostype, size in specs:
        png = render_momonga_png(size)
        chunks.extend(ostype + struct.pack(">I", len(png) + 8) + png)
    total_len = len(chunks) + 8
    out_path.write_bytes(b"icns" + struct.pack(">I", total_len) + bytes(chunks))


def main() -> int:
    out_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("desktop/assets")
    out_dir.mkdir(parents=True, exist_ok=True)
    svg = Path("webui/src/favicon.svg")
    if svg.exists():
        (out_dir / "momonga.svg").write_text(svg.read_text(encoding="utf-8"), encoding="utf-8")
    (out_dir / "momonga.png").write_bytes(render_momonga_png(512))
    write_ico(out_dir / "momonga.ico", [16, 32, 48, 256])
    write_icns(out_dir / "momonga.icns")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
