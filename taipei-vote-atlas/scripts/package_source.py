#!/usr/bin/env python3
"""Package a portable GitHub-ready checkout without hosting identity or nested ZIPs."""

from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

root = Path(__file__).resolve().parents[1]
archive = root / "dist/taipei-vote-atlas.zip"
templates = [root / "README.md", root / ".gitignore"]
for folder in ("dist", "scripts", ".github"):
    templates.extend(path for path in (root / folder).rglob("*")
                     if path.is_file() and path != archive and "__pycache__" not in path.parts)
with ZipFile(archive, "w", compression=ZIP_DEFLATED, compresslevel=9) as result:
    for path in sorted(templates):
        result.write(path, Path("taipei-vote-atlas") / path.relative_to(root))
print(archive.relative_to(root))
