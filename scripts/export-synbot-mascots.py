#!/usr/bin/env python3
"""Export SynBot's baked mascot bodies and eye placement into an iOS asset catalog.

The bodies are the web app's baked images (apps/web/src/components/synbot/kit/mascots/,
made by `bun run synbot-mascots:generate` in apps/web). Each is converted to PNG with macOS
`sips`; the eyes are drawn live by the app, so their placement is exported as a data asset.
"""

import argparse
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
KIT = ROOT / "apps/web/src/components/synbot/kit"
IMAGES = KIT / "mascots"
FACES = KIT / "mascotFaces.generated.ts"

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("catalog", type=Path, help="Path to SynaraIOS's Assets.xcassets")
args = parser.parse_args()

folder = args.catalog / "SynBotMascots"
folder.mkdir(parents=True, exist_ok=True)
for image in sorted(IMAGES.glob("*-256.webp")):
    name = f"synbot-mascot-{image.stem.removesuffix('-256')}"
    image_set = folder / f"{name}.imageset"
    image_set.mkdir(parents=True, exist_ok=True)
    filename = f"{name}.png"
    subprocess.run(
        ["sips", "-s", "format", "png", str(image), "--out", str(image_set / filename)],
        check=True,
        capture_output=True,
    )
    contents = {
        "images": [{"filename": filename, "idiom": "universal"}],
        "info": {"author": "xcode", "version": 1},
    }
    (image_set / "Contents.json").write_text(json.dumps(contents, indent=2) + "\n", encoding="utf-8")

# The generated module's object literal, read as JSON once its keys are quoted.
source = FACES.read_text(encoding="utf-8")
literal = source[source.index("= {", source.index("MASCOT_FACES")) + 2 :].rstrip().rstrip(";")
faces = json.loads(re.sub(r",(\s*[}\]])", r"\1", re.sub(r"(\w+):", r'"\1":', literal)))
data_set = folder / "synbot-mascot-faces.dataset"
data_set.mkdir(parents=True, exist_ok=True)
(data_set / "faces.json").write_text(json.dumps(faces, indent=2) + "\n", encoding="utf-8")
(data_set / "Contents.json").write_text(
    json.dumps(
        {
            "data": [{"filename": "faces.json", "idiom": "universal"}],
            "info": {"author": "xcode", "version": 1},
        },
        indent=2,
    )
    + "\n",
    encoding="utf-8",
)
