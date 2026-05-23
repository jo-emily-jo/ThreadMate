"""ThreadMate placeholder icons.

검정 배경 + 노란 옐로카드 위에 흰 체크 마크.
"먹튀 잡아드릴게요" 컨셉을 한 마크에 압축.
크기: 16 / 32 / 48 / 128 PNG.
"""

from pathlib import Path
from PIL import Image, ImageDraw

OUT_DIR = Path(__file__).parent
SIZES = [16, 32, 48, 128]

BG = (10, 10, 10, 255)        # #0a0a0a
ACCENT = (245, 215, 110, 255) # #f5d76e
WHITE = (245, 245, 245, 255)  # #f5f5f5


def make_icon(size: int, path: Path) -> None:
    # supersample 4x for smoother rounded corners
    s = size * 4
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # ── dark rounded square background ─────────────────
    bg_pad = max(2, s // 32)
    bg_radius = max(4, s // 6)
    draw.rounded_rectangle(
        (bg_pad, bg_pad, s - bg_pad, s - bg_pad),
        radius=bg_radius,
        fill=BG,
    )

    # ── yellow card (slightly tilted feel via offsets) ─
    card_pad_x = s // 4
    card_pad_y = int(s * 0.22)
    card_radius = max(3, s // 14)
    draw.rounded_rectangle(
        (card_pad_x, card_pad_y, s - card_pad_x, s - card_pad_y),
        radius=card_radius,
        fill=ACCENT,
    )

    # ── checkmark on the card (only on larger sizes) ───
    if size >= 32:
        cx = s // 2
        cy = s // 2
        arm = s // 8
        # check path: (cx - arm*1.1, cy) → (cx - arm*0.2, cy + arm*0.8) → (cx + arm*1.3, cy - arm*0.9)
        pts = [
            (int(cx - arm * 1.1), int(cy + arm * 0.1)),
            (int(cx - arm * 0.2), int(cy + arm * 0.9)),
            (int(cx + arm * 1.3), int(cy - arm * 0.8)),
        ]
        line_width = max(2, s // 28)
        draw.line(pts, fill=BG, width=line_width, joint="curve")

    # downsample to target size
    img = img.resize((size, size), Image.LANCZOS)
    img.save(path, "PNG", optimize=True)
    print(f"wrote {path.name}  ({size}x{size})")


def main() -> None:
    for sz in SIZES:
        make_icon(sz, OUT_DIR / f"icon{sz}.png")


if __name__ == "__main__":
    main()
