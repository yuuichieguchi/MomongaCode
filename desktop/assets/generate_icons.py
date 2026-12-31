#!/usr/bin/env python3
"""Placeholder icon generator copy target for packaging pipelines."""
import sys
from pathlib import Path

def main() -> int:
    out_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("desktop/assets")
    out_dir.mkdir(parents=True, exist_ok=True)
    svg = Path("webui/src/favicon.svg")
    if svg.exists():
        (out_dir / "momonga.svg").write_text(svg.read_text(encoding="utf-8"), encoding="utf-8")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
