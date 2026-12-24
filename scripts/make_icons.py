"""Generate Lull's app and tray icons with Pillow (no external assets needed)."""

from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
ASSETS = ROOT / "assets"
ASSETS.mkdir(exist_ok=True)

SIZE = 1024


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def vertical_gradient(top, bottom, size=SIZE):
    image = Image.new("RGB", (size, size))
    draw = ImageDraw.Draw(image)
    for y in range(size):
        draw.line([(0, y), (size, y)], fill=lerp(top, bottom, y / (size - 1)))
    return image


def star_points(cx, cy, outer, inner):
    points = []
    for i in range(8):
        angle = -90 + i * 45
        radius = outer if i % 2 == 0 else inner
        from math import cos, sin, radians

        points.append((cx + cos(radians(angle)) * radius, cy + sin(radians(angle)) * radius))
    return points


def build_master():
    # Deep night-sky rounded square.
    mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, SIZE - 1, SIZE - 1], radius=232, fill=255)

    background = vertical_gradient((20, 27, 45), (8, 11, 19))
    icon = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    icon.paste(background, (0, 0), mask)

    # Soft warm glow behind the moon.
    glow_mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(glow_mask).ellipse([130, 190, 790, 850], fill=70)
    glow_mask = glow_mask.filter(ImageFilter.GaussianBlur(140))
    glow_mask = ImageChops.multiply(glow_mask, mask)
    glow = Image.new("RGBA", (SIZE, SIZE), (255, 158, 78, 0))
    glow.putalpha(glow_mask)
    icon = Image.alpha_composite(icon, glow)

    # Crescent: a warm disc with an offset circular cut-out.
    moon_mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(moon_mask).ellipse([470 - 268, 548 - 268, 470 + 268, 548 + 268], fill=255)
    cut_mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(cut_mask).ellipse([614 - 244, 424 - 244, 614 + 244, 424 + 244], fill=255)
    moon_mask = ImageChops.subtract(moon_mask, cut_mask)

    # Halo around the crescent.
    halo_alpha = moon_mask.filter(ImageFilter.GaussianBlur(26)).point(lambda value: int(value * 0.45))
    halo = Image.new("RGBA", (SIZE, SIZE), (255, 160, 82, 0))
    halo.putalpha(ImageChops.multiply(halo_alpha, mask))
    icon = Image.alpha_composite(icon, halo)

    # Golden gradient for the moon and sparkle.
    gold = vertical_gradient((255, 222, 165), (255, 150, 72)).convert("RGBA")
    moon = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    moon.paste(gold, (0, 0), moon_mask)
    icon = Image.alpha_composite(icon, moon)

    # Sparkle floating in the crescent's opening.
    star_mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(star_mask).polygon(star_points(736, 340, 62, 15), fill=255)
    star_mask = ImageChops.multiply(star_mask, mask)
    star = Image.new("RGBA", (SIZE, SIZE), (255, 231, 193, 0))
    star.putalpha(star_mask)
    icon = Image.alpha_composite(icon, star)

    # Hairline inner highlight for a polished edge.
    border = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    ImageDraw.Draw(border).rounded_rectangle(
        [5, 5, SIZE - 6, SIZE - 6], radius=227, outline=(255, 255, 255, 28), width=9
    )
    icon = Image.alpha_composite(icon, border)
    return icon


def main():
    master = build_master()

    master.resize((512, 512), Image.LANCZOS).save(ASSETS / "icon.png")
    master.resize((256, 256), Image.LANCZOS).save(
        ASSETS / "icon.ico",
        format="ICO",
        sizes=[(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (24, 24), (16, 16)],
    )

    # Dedicated, multi-resolution tray icon.
    tray_master = master.resize((64, 64), Image.LANCZOS)
    tray_master.save(
        ASSETS / "tray.ico",
        format="ICO",
        sizes=[(16, 16), (20, 20), (24, 24), (32, 32), (40, 40), (48, 48), (64, 64)],
    )
    tray_master.resize((32, 32), Image.LANCZOS).save(ASSETS / "tray.png")

    print("Wrote icon.png, icon.ico, tray.ico, tray.png to", ASSETS)


if __name__ == "__main__":
    main()
