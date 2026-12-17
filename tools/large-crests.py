"""Makes the sharp crests for the full-time animation: public/crests-large/{teamId}.webp, one for every
crest in public/crests (run tools/fetch-crests.mjs first). Skips any that are already there.
  pip install pillow
  python tools/large-crests.py
"""
import io
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from PIL import Image

PUBLIC = Path(__file__).resolve().parent.parent / "public"
OUT = PUBLIC / "crests-large"


def fetch(team_id: str) -> bool:
    """Downloads one 500px crest and saves it as a 400px WebP. False if ESPN has none."""
    url = f"https://a.espncdn.com/i/teamlogos/soccer/500/{team_id}.png"
    try:
        with urllib.request.urlopen(url, timeout=30) as res:
            image = Image.open(io.BytesIO(res.read())).convert("RGBA")
    except OSError as err:
        print(f"{team_id}: {err}")
        return False
    image.thumbnail((400, 400), Image.Resampling.LANCZOS)
    image.save(OUT / f"{team_id}.webp", quality=85, method=6)
    return True


OUT.mkdir(exist_ok=True)
todo = [p.stem for p in (PUBLIC / "crests").glob("*.png") if not (OUT / f"{p.stem}.webp").exists()]
with ThreadPoolExecutor(8) as pool:
    saved = sum(pool.map(fetch, todo))
files = list(OUT.glob("*.webp"))
print(f"{saved} of {len(todo)} downloaded; {len(files)} large crests, {sum(f.stat().st_size for f in files) // 1024} KB")
