"""Local-only: the Chamkarmon Mixed Use Building material list (the Singbuild "Material List_Chankarmon building" schedule of
4 Dec 2026, which replaces sheets ML01 and ML02 of the 14 Nov 2026 tender drawing set) as a SQL seed for public.kw_mat_items,
plus one WebP swatch per material for public/mat/. Never connects to a database.

Usage: python scripts/chamkarmon-materials.py MATERIAL_LIST.pdf --sql out.sql --images public/mat
Requires PyMuPDF and Pillow.

The schedule is a table, one row per material: a yellow code cell, the name block, a 3D render, the product swatch and the size.
The text below is typed from those rows. Each swatch is the "Product Type" cell of its row, rendered from the PDF (so painted
swatches with no embedded picture are kept too), then trimmed to the non-white area and saved like scripts/mat-import.py does.
The rows keep the ids the 14 Nov seed gave them (LEGACY_IDS), so a re-seed updates them in place and never moves what people typed
in the app; materials new in the 4 Dec schedule take the next ids. The seed upserts the same way as mat-import.py.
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

# (section name, [(key, code, description, size, brand, location)]), in the schedule's order. The key names the swatch: it is the
# code, except for the Hidden Ladder, whose row has no code (its code cell is red in the schedule).
SECTIONS = [
    ('Paint', [
        ('PA-01', 'PA-01', 'Pearly White Color (Painting)', 'size by drawing', 'Nippon', 'Exterior wall'),
        ('PA-02', 'PA-02', 'Dark Gray Color (Painting)', 'size by drawing', 'Nippon', 'Exterior wall'),
        ('PA-03', 'PA-03', 'White Color (Painting)', 'size by drawing', 'Nippon', 'Interior wall'),
        ('PA-04', 'PA-04', 'White Color (Painting)', 'size by drawing', 'Nippon', 'Ceiling area'),
        ('PA-05', 'PA-05', 'Black Color (Painting)', 'size by drawing', 'Nippon', 'Ceiling area'),
    ]),
    ('Tile', [
        ('TL-01', 'TL-01', 'Floor Tile Light Gray (Matte)', '600 x 600mm', 'Sink hak hout', 'Parking area, Balcony area, Terrace area'),
        ('TL-02', 'TL-02', 'Floor Tile Off-White Color (Semi-Glossy)', '750 x 1500mm', 'Sink hak hout', 'GF, 1F, 2F, 3F, 4F and staircase'),
        ('TL-03', 'TL-03', 'Floor Tile Dark Gray Color (Semi-Glossy)', '750 x 1500mm', 'Sink hak hout', '5F, 6F'),
        ('TL-04', 'TL-04', 'Floor and Wall Tile Light Gray Color (Matte)', '600 x 1200mm', 'Sink hak hout', 'Bathroom area and 4F bathroom'),
        ('TL-05', 'TL-05', 'Floor Tile Black Terrazzo (Matte)', '600 x 600mm', 'Sink hak hout', 'Powder room area'),
    ]),
    ('Vinyl Flooring', [
        ('FL-01', 'FL-01', 'Vinyl Flooring', '1220x180x4mm', 'Regent floorings', 'Bedroom area'),
    ]),
    ('Marble', [
        ('MB-01', 'MB-01', 'Marble', 'Cut to size', '', '3F bathroom counter, 5F kitchen cabinet and shoe cabinet'),
        ('MB-02', 'MB-02', 'Marble', 'Cut to size', '', '6F bathroom counter'),
        ('MB-03', 'MB-03', 'Marble', 'Cut to size', '', '4F kitchen cabinet'),
    ]),
    ('Sintered Stone', [
        ('SS-01', 'SS-01', 'Sintered Stone', 'Cut to size', 'China', '5F TV wall, bathroom 3F and 6F'),
    ]),
    ('Laminate', [
        ('LM-01', 'LM-01', 'Wood Laminated', 'size by drawing', 'Local', '3F, 4F cabinet'),
        ('LM-02', 'LM-02', 'Wood Laminated', 'size by drawing', 'Local', '6F cabinet'),
        ('LM-03', 'LM-03', 'Gray Laminated', 'size by drawing', 'Local', 'Cabinet and 6F bathroom counter'),
        ('LM-04', 'LM-04', 'Beige Laminated', 'size by drawing', 'Local', 'Cabinet and 6F bathroom counter'),
    ]),
    ('Wall Panel', [
        ('WP-01', 'WP-01', 'Wall Panel (STG26 经典胡桃01)', 'size by drawing', 'China', '3F bedroom'),
        ('WP-02', 'WP-02', 'Wall Panel (STG 高端布艺)', 'size by drawing', 'China', '5F living room'),
        ('WP-03', 'WP-03', 'Wall Panel (STG28 经典胡桃03)', 'size by drawing', 'China', '6F bedroom'),
    ]),
    ('Glass', [
        ('GL-01', 'GL-01', 'Clear Tempered Glass', 'Thk 10mm', 'Local', 'Altar cabinet and shower screen'),
        ('GL-02', 'GL-02', 'Clear Tempered Glass', 'Thk 8mm', 'Local', 'Cabinet door'),
    ]),
    ('Mirror', [
        ('M-01', 'M-01', 'Mirror', 'size by drawing', 'Local', 'Bathroom, Powder room, and Walk-in closet'),
    ]),
    # The schedule prints "H: 1000mm" for both skirtings; SK-01's swatch reads H100mm and a skirting is not a metre high, so SK-01
    # keeps H100mm (as the 14 Nov seed had it). SK-02 is typed as printed, for the team to confirm.
    ('Skirting', [
        ('SK-01', 'SK-01', 'Stainless Steel Skirting', 'H100mm', 'Local', 'Wall'),
        ('SK-02', 'SK-02', 'Tile Skirting', 'H: 1000mm', 'Sink hak hout', 'Balcony area'),
    ]),
    ('Floor Terminate', [
        ('FT-01', 'FT-01', 'Floor Terminate Stainless Steel', 'size by drawing', '', 'Floor'),
    ]),
    ('Profile', [
        ('PF-01', 'PF-01', 'Profile for Wall Panel (工字线)', 'size by drawing', 'China', 'Wall panel'),
        ('PF-02', 'PF-02', 'Profile for Wall Panel (收口线)', 'size by drawing', 'China', 'Wall panel'),
    ]),
    ('Hidden Ladder', [
        ('LADDER', '', 'Hidden Ladder Electric Loft', 'W800xL1000mm', 'China', 'Terrace'),
    ]),
]
# The row ids the 14 Nov seed gave (chamkarmon-id-NNNN): sections by name, items by code.
LEGACY_IDS = {
    'Tile': 1, 'TL-01': 2, 'TL-02': 3, 'TL-03': 4, 'TL-04': 5, 'TL-05': 6, 'Vinyl Flooring': 7, 'FL-01': 8, 'Paint': 9,
    'PA-01': 10, 'PA-02': 11, 'PA-03': 12, 'Marble': 13, 'MB-01': 14, 'MB-02': 15, 'MB-03': 16, 'Sintered Stone': 17, 'SS-01': 18,
    'Laminate': 19, 'LM-01': 20, 'LM-02': 21, 'LM-03': 22, 'LM-04': 23, 'Wall Panel': 24, 'WP-01': 25, 'WP-02': 26, 'WP-03': 27,
    'Glass': 28, 'GL-01': 29, 'GL-02': 30, 'Mirror': 31, 'M-01': 32, 'Skirting': 33, 'SK-01': 34, 'SK-02': 35,
}
CELLS = {'total': {'v': None}, 'po': {'v': 0}, 'shd': {'v': 0}, 'onsite': {'v': 0}, 'production': {'v': 0}, 'shipping': {'v': 0},
         'remaining': {'f': 'totalMinusOnsite'}, 'notYetPo': {'f': 'notYetPo'}, 'placed': {'f': 'placedPoOverTotal'},
         'waiting': {'f': 'waiting'}, 'arrived': {'f': 'arrived'}}
KEYS = [key for _, items in SECTIONS for key, *_ in items]
SWATCH_X = (497, 722)  # the "Product Type" column, in PDF points


def swatches(pdf):
    """key -> WebP bytes, one per schedule row."""
    out, keys = {}, iter(KEYS)
    doc = pymupdf.open(pdf)
    for page in doc:
        # The yellow (or red, for the code-less ladder) code cells are the rows, top to bottom; a page ends with empty ones.
        cells = sorted((r['rect'] for r in page.get_drawings()
                        if r.get('fill') in ((1, 1, 0), (1, 0, 0)) and 70 < r['rect'].width < 80 and r['rect'].height > 100),
                       key=lambda r: r.y0)
        for cell in cells:
            key = next(keys, None)
            if key is None:
                break
            clip = pymupdf.Rect(SWATCH_X[0], cell.y0 + 3, SWATCH_X[1], cell.y1 - 3)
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
            out[key] = buffer.getvalue()
    return out


def rows(images):
    out, pos, spare = [], 0, max(LEGACY_IDS.values())

    def row_id(key):
        nonlocal spare
        if key not in LEGACY_IDS:
            spare += 1
            LEGACY_IDS[key] = spare
        return f'{PACKAGE}-id-{LEGACY_IDS[key]:04d}'

    for number, (name, items) in enumerate(SECTIONS, 1):
        pos += 1
        section = {'id': row_id(name), 'pos': pos, 'kind': 'section',
                   'data': {'cols': {'no': str(number), 'code': name}, 'cells': {}, 'level': 0}}
        out.append(section)
        for index, (key, code, description, size, brand, location) in enumerate(items, 1):
            pos += 1
            cols = {'no': f'{number}.{index}', 'code': code, 'description': description, 'spec': size, 'brand': brand,
                    'location': location, 'msStatus': 'Not Yet Submit'}
            data = {'cols': {k: v for k, v in cols.items() if v}, 'cells': CELLS}
            if key in images:
                data['images'] = {'image': [images[key]]}
            out.append({'id': row_id(key), 'pos': pos, 'kind': 'item', 'data': data})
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
    for key, webp in swatches(args.pdf).items():
        name = hashlib.sha256(webp).hexdigest()[:16] + '.webp'
        (folder / name).write_bytes(webp)
        names[key] = name
    if set(KEYS) - names.keys():
        raise SystemExit(f'no swatch for {sorted(set(KEYS) - names.keys())}')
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
