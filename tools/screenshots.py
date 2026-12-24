"""Run the two example projects and draw the real output as PNG files.

pip install pillow==13.0.0
python tools/screenshots.py            # macOS: uses the Menlo font that comes with the system

Needs `typesgone` on the PATH and `npm ci` done in both examples. Nothing in a picture is edited.
"""

import os
import pty
import re
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
IMAGES = ROOT / "docs" / "images"
FONT = "/System/Library/Fonts/Menlo.ttc"
THEMES = {
    "dark": {"back": "#0d1117", "text": "#e6edf3", "31": "#ff7b72", "33": "#e3b341", "soft": "#9198a1"},
    "light": {"back": "#ffffff", "text": "#1f2328", "31": "#cf222e", "33": "#7d4e00", "soft": "#59636e"},
}


def capture(command):
    """Run one shell command in a pseudo-terminal, so it prints in colour, and return its output."""
    chunks = []

    def read(fd):
        chunks.append(os.read(fd, 65536))
        return chunks[-1]

    pty.spawn(["sh", "-c", command], read)
    output = b"".join(chunks).decode().replace("\r\n", "\n").replace("^D\b\b", "").rstrip("\n")
    return [f"$ {command}", *(output.split("\n") if output else [])]


def draw(lines, target, theme, scale=2, size=None):
    """Draw at double size. With `size`, put a title and the text on a canvas of exactly that size."""
    colors = THEMES[theme]
    regular, bold = (ImageFont.truetype(FONT, round(14 * scale), index=i) for i in (0, 1))
    advance, line_height, margin = regular.getlength("M"), 21 * scale, 20 * scale
    longest = max(len(re.sub(r"\x1b\[[\d;]*m", "", line)) for line in lines)
    image = Image.new(
        "RGB", size or (int(longest * advance + 2 * margin), int(len(lines) * line_height + 2 * margin)), colors["back"]
    )
    pen = ImageDraw.Draw(image)
    left, y = margin, margin
    if size:
        pen.text((60, 56), "typesgone", font=ImageFont.truetype(FONT, 84, index=1), fill=colors["text"])
        pen.text((62, 166), "Which package types became any?", font=ImageFont.truetype(FONT, 36), fill=colors["soft"])
        left, y = 62, 262
    for line in lines:
        x, color = left, colors["text"]
        for part in re.split(r"(\x1b\[[\d;]*m)", line):
            if part.startswith("\x1b"):
                color = colors.get(part[2:-1], colors["text"])
            elif part:
                pen.text((x, y), part, font=bold if line.startswith("$ ") else regular, fill=color)
                x += len(part) * advance
        assert not size or (x <= size[0] - 30 and y + line_height <= size[1]), line
        y += line_height
    image.save(target, optimize=True)


def main():
    os.environ["npm_config_progress"] = "false"  # npx would draw a spinner
    IMAGES.mkdir(parents=True, exist_ok=True)
    for name in ("package-fault", "setup-fault"):
        os.chdir(ROOT / "examples" / name)
        report = capture("typesgone")
        lines = [*capture("tail -n 2 app.ts"), "", *capture('npx tsc && echo "tsc: no errors"'), "", *report]
        text = "\n".join(lines)
        assert "\ntsc: no errors" in text and "lost type checking" in text and str(Path.home()) not in text, text
        for theme in THEMES:
            draw(lines, IMAGES / f"{name}-{theme}.png", theme)
        if name == "package-fault":
            draw(report[:9], IMAGES / "social-preview.png", "dark", scale=1.5, size=(1280, 640))


if __name__ == "__main__":
    main()
