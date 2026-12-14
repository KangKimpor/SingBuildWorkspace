"""Local-only: the Chamkarmon Mixed Use Building material list (sheets ML01 and ML02 of the 14 Nov 2026 tender drawing set) as
a SQL seed for public.kw_mat_items, plus one WebP swatch per material for public/mat/. Never connects to a database.

Usage: python scripts/chamkarmon-materials.py DRAWINGS.pdf --sql out.sql --images public/mat
Requires PyMuPDF and Pillow.

The schedule is a 6-column grid of cells: a code label (TL-01) over a swatch over the text block that starts with
"Material Name". The text below is typed from those cells (the PDF's own text layer is out of reading order). Each swatch is
rendered from the cell's area between its code label and its "Material Name" line, so painted swatches with no embedded
picture (PA-01..03, LM-03, LM-04) are kept too, then trimmed to the non-white area and saved like scripts/mat-import.py does.
The seed upserts the same way as mat-import.py: re-running it never touches what people typed in the app.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path

import pymupdf
from PIL import Image, ImageChops

PACKAGE = 'chamkarmon'
THUMB_SIDE, THUMB_QUALITY = 480, 70
GRID_LEFT, COLUMN = 64, 155  # the grid's left edge and column width, in PDF points

# (section name, [(code, description, size, brand, location)]), in the schedule's order.
SECTIONS = [
    ('Tile', [
        ('TL-01', 'Floor Tile Light Gray (Matte)', '600MM x 600MM', '', 'Parking area, Balcony area, Terrace area'),
        ('TL-02', 'Floor Tile Off-White color (Semi-Glossy)', '750MM x 1500MM', '', 'GF, 1F, 2F, 3F, 4F'),
        ('TL-03', 'Floor Tile Dark Gray Color (Semi-Glossy)', '750x1500mm', '', '5F and 6F'),
        ('TL-04', 'Floor Tile Light Gray (Matte)', '600 x 1200MM', '', 'Bathroom area and 4F Bathroom'),
        ('TL-05', 'Floor Tile Black Terrazzo (Matte)', '600 x 1200MM', '', 'Powder room area'),
    ]),
    ('Vinyl Flooring', [
        ('FL-01', 'Vinyl Flooring', '1288x192x8mm', '', 'Bedroom area'),
    ]),
    ('Paint', [
        ('PA-01', 'Pearly White Color (Paint)', '', '', 'Exterior wall'),
        ('PA-02', 'Dark Gray Color (Paint)', '', '', 'Exterior wall'),
        ('PA-03', 'White Color (Paint)', '', '', 'Interior wall'),
    ]),
    ('Marble', [
        ('MB-01', 'Marble', 'Cut to size', '', 'Main entrance stair'),
        ('MB-02', 'Marble', 'Cut to size', '', 'Altar area'),
        ('MB-03', 'Marble', 'Cut to size', '', '4F Kitchen cabinet'),
    ]),
    ('Sintered Stone', [
        ('SS-01', 'Sintered Stone', 'Cut to size', 'China', 'TV wall'),
    ]),
    ('Laminate', [
        ('LM-01', 'Laminate', '', '', 'Cabinet'),
        ('LM-02', 'Laminate', '', '', 'Cabinet'),
        ('LM-03', 'Laminate (To be confirmed from client)', '', '', 'Cabinet'),
        ('LM-04', 'Laminate (To be confirmed from client)', '', '', 'Cabinet'),
    ]),
    ('Wall Panel', [
        ('WP-01', 'Wall Panel', '', '', 'Parent bedroom wall, 4F wall'),
        ('WP-02', 'Wall Panel', '', '', '4F and 5F wall'),
        ('WP-03', 'Wall Panel', '', '', '6F bedroom'),
    ]),
    ('Glass', [
        ('GL-01', 'Clear Tempered Glass', '10mm', '', 'Altar Cabinet Area'),
        ('GL-02', 'Clear Tempered Glass', '8mm', '', 'Cabinet Door'),
    ]),
    ('Mirror', [
        ('M-01', 'Mirror', '', '', ''),
    ]),
    ('Skirting', [
        ('SK-01', 'Wall Skirting Stainless Steel', 'H100mm', '', ''),
        ('SK-02', 'Wall Skirting Tile', '', '', ''),
    ]),
]
CELLS = {'total': {'v': None}, 'po': {'v': 0}, 'shd': {'v': 0}, 'onsite': {'v': 0}, 'production': {'v': 0}, 'shipping': {'v': 0},
         'remaining': {'f': 'totalMinusOnsite'}, 'notYetPo': {'f': 'notYetPo'}, 'placed': {'f': 'placedPoOverTotal'},
         'waiting': {'f': 'waiting'}, 'arrived': {'f': 'arrived'}}
WANTED = {code for _, items in SECTIONS for code, *_ in items}


def swatches(pdf):
    """code -> WebP bytes, one per schedule cell."""
    out = {}
    doc = pymupdf.open(pdf)
    for page in doc:
        words = page.get_text('words')
        # Only the schedule sheets: the drawings tag finishes with the same codes.
        if not any(a[4] == 'Material' and b[4].startswith('Name:') for a, b in zip(words, words[1:])):
            continue
        labels = [w for w in words if w[4] in WANTED and w[4] not in out]
        names = [w for w in words if w[4] == 'Material']
        for x0, y0, x1, y1, code, *_ in labels:
            column = int(((x0 + x1) / 2 - GRID_LEFT) // COLUMN)
            left, right = GRID_LEFT + column * COLUMN, GRID_LEFT + (column + 1) * COLUMN
            below = [n for n in names if left <= n[0] < right and n[1] > y1]
            if not below:
                raise SystemExit(f'{code}: no "Material Name" line under the label')
            bottom = min(n[1] for n in below)
            clip = pymupdf.Rect(left + 4, y1 + 6, right - 6, bottom - 4)
            pix = page.get_pixmap(clip=clip, dpi=200)
            image = Image.open(io.BytesIO(pix.tobytes('png'))).convert('RGB')
            # Trim the white margin round the swatch; a white swatch keeps its frame line, so it is never empty.
            box = ImageChops.difference(image, Image.new('RGB', image.size, 'white')).point(lambda v: 255 if v > 12 else 0).getbbox()
            if box:
                image = image.crop(box)
            if max(image.size) > THUMB_SIDE:
                scale = THUMB_SIDE / max(image.size)
                image = image.resize((max(1, round(image.width * scale)), max(1, round(image.height * scale))), Image.LANCZOS)
            buffer = io.BytesIO()
            image.save(buffer, 'WEBP', quality=THUMB_QUALITY, method=6)
            out[code] = buffer.getvalue()
    return out


def rows(images):
    out, pos = [], 0
    for number, (name, items) in enumerate(SECTIONS, 1):
        pos += 1
        section = {'id': f'{PACKAGE}-id-{pos:04d}', 'pos': pos, 'kind': 'section',
                   'data': {'cols': {'no': str(number), 'code': name}, 'cells': {}, 'level': 0}}
        out.append(section)
        for index, (code, description, size, brand, location) in enumerate(items, 1):
            pos += 1
            cols = {'no': f'{number}.{index}', 'code': code, 'description': description, 'spec': size, 'brand': brand,
                    'location': location, 'msStatus': 'Not Yet Submit'}
            data = {'cols': {k: v for k, v in cols.items() if v}, 'cells': CELLS}
            if code in images:
                data['images'] = {'image': [images[code]]}
            out.append({'id': f'{PACKAGE}-id-{pos:04d}', 'pos': pos, 'kind': 'item', 'data': data})
        section['data']['end'] = pos
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('pdf')
    parser.add_argument('--sql', required=True)
    parser.add_argument('--images', required=True)
    args = parser.parse_args()
    folder = Path(args.images)
    folder.mkdir(parents=True, exist_ok=True)
    names = {}
    for code, webp in swatches(args.pdf).items():
        name = hashlib.sha256(webp).hexdigest()[:16] + '.webp'
        (folder / name).write_bytes(webp)
        names[code] = name
    if WANTED - names.keys():
        raise SystemExit(f'no swatch for {sorted(WANTED - names.keys())}')
    values = [f"('{r['id']}', '{PACKAGE}', 'id', {r['pos']}, '{r['kind']}', $mat${json.dumps(r['data'], ensure_ascii=False)}$mat$::jsonb)"
              for r in rows(names)]
    sql = ('insert into public.kw_mat_items (id, package, sheet, pos, kind, data) values\n' + ',\n'.join(values) +
           '\non conflict (id) do update set package = excluded.package, sheet = excluded.sheet, pos = excluded.pos, '
           'kind = excluded.kind, data = excluded.data, hidden = false, updated_at = now()\n'
           'where (kw_mat_items.package, kw_mat_items.sheet, kw_mat_items.pos, kw_mat_items.kind, kw_mat_items.data)\n'
           '  is distinct from (excluded.package, excluded.sheet, excluded.pos, excluded.kind, excluded.data);\n')
    Path(args.sql).write_text(sql, encoding='utf-8')
    print(f'{len(values)} rows, {len(names)} swatches')


if __name__ == '__main__':
    main()
