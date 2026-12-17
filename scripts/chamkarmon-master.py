"""Local-only: the Chamkarmon Mixed Use Building material list from the "Material Master" sheet of the CHAMKARMON Material and
Joinery Tracker workbook (D-152), as a SQL seed for public.kw_mat_items, plus one WebP thumbnail per picture for public/mat/.
Never connects to a database.

Usage: python scripts/chamkarmon-master.py TRACKER.xlsx --sql out.sql --images public/mat
Requires openpyxl and Pillow (scripts/mat-import.py is reused for reading pictures and making thumbnails).

The sheet: title block in rows 1-5, headers in rows 7 (groups) and 8, then section bands (one merged cell in column A, such as
"FLOOR FINISHING") and material rows. Columns are found by header text, the way src/mat/workbookColumns.ts finds them for
"Export to workbook", so the export writes back to the columns this seed read from. Each row is stored as the sheet has it
(code and description exactly as typed, since the export finds a material's row by them); a "--" placeholder is left blank.
Quantities: Total Qty is the sheet's roll-up from "Material by Floor" (its cached value), PO and On-site Qty as typed, and the
app's formulas for the rest, as scripts/chamkarmon-materials.py seeded them.

Ids: a material the list already had (codes of the 4 Dec 2026 schedule, D-143) keeps its row id, so what people typed in the app
stays with it; the combined "CF-03 / PA-05" row takes PA-05's. New sections and materials take the next free ids. The SQL then
hides every other Chamkarmon row (the 13 old schedule sections and the Hidden Ladder, which the Master does not list); nothing
is deleted.
"""
import argparse
from datetime import date, datetime
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import zipfile

import openpyxl
from openpyxl.utils import get_column_letter

PACKAGE, SHEET = 'chamkarmon', 'Material Master'
GROUP_ROW, SUB_ROW, FIRST_ROW = 7, 8, 9
# Row ids the list had before (chamkarmon-id-NNNN), by material code. Sections and the ladder are not carried over.
LEGACY_IDS = {
    'TL-01': 2, 'TL-02': 3, 'TL-03': 4, 'TL-04': 5, 'TL-05': 6, 'FL-01': 8, 'PA-01': 10, 'PA-02': 11, 'PA-03': 12,
    'MB-01': 14, 'MB-02': 15, 'MB-03': 16, 'SS-01': 18, 'LM-01': 20, 'LM-02': 21, 'LM-03': 22, 'LM-04': 23,
    'WP-01': 25, 'WP-02': 26, 'WP-03': 27, 'GL-01': 29, 'GL-02': 30, 'M-01': 32, 'SK-01': 34, 'SK-02': 35,
    'PA-04': 36, 'CF-03 PA-05': 37, 'FT-01': 39, 'PF-01': 41, 'PF-02': 42,
}
FIRST_NEW_ID = 45  # 0044 (the Hidden Ladder) was the last id in use
# The product swatch each material had from the 4 Dec schedule (public/mat/). The Master's Image column holds a 3D render with the
# location marked instead; the render comes first, as in the workbook, and the swatch stays as the material's second photo.
SWATCHES = {
    'PA-01': '46907d170700e7a5.webp', 'PA-02': '7d02781e126af542.webp', 'PA-03': '77c7556e20770da4.webp', 'PA-04': 'dd04bda9576028c0.webp',
    'CF-03 PA-05': '25ec6b042bd5eecb.webp', 'TL-01': '0e18d0adcce4dcfe.webp', 'TL-02': '4ece228ea1c3d5b4.webp', 'TL-03': '5745069564f69c42.webp',
    'TL-04': 'a31dc49ec0c2e89b.webp', 'TL-05': 'e259b4feffd704a3.webp', 'FL-01': 'daa2f3d3d18f8e84.webp', 'MB-01': 'fde90c93bf15ce27.webp',
    'MB-02': 'a23db64926a253a9.webp', 'MB-03': '7496fda7eb74ef9e.webp', 'SS-01': 'dfe531917e01fcca.webp', 'LM-01': 'a3fc005b04c49227.webp',
    'LM-02': '5249f03096046a37.webp', 'LM-03': '1add015c7e50ebde.webp', 'LM-04': 'ff2b884bd9ed4fab.webp', 'WP-01': '2d4aac99b887a130.webp',
    'WP-02': '0aff67eda7e93826.webp', 'WP-03': 'a2b00ec30ec17707.webp', 'GL-01': '874d32bffc986a31.webp', 'GL-02': '6dd9e23c75dadeb3.webp',
    'M-01': 'acf885948ff95c14.webp', 'SK-01': '5ce9db4bcb467a73.webp', 'SK-02': '2c6a2ec2997bc0a1.webp', 'FT-01': '8f4639069531c686.webp',
    'PF-01': '9a700fc29e1146b3.webp', 'PF-02': '0d81e74f87b79e4d.webp',
}
CELLS = {'shd': {'v': 0}, 'production': {'v': 0}, 'shipping': {'v': 0},
         'remaining': {'f': 'totalMinusOnsite'}, 'notYetPo': {'f': 'notYetPo'}, 'placed': {'f': 'placedPoOverTotal'},
         'waiting': {'f': 'waiting'}, 'arrived': {'f': 'arrived'}}
# Header text -> role, as src/mat/workbookColumns.ts reads the Material Master.
TOP = [(r'^no$', 'no'), (r'^material code$', 'code'), (r'^description$', 'description'), (r'^size$', 'spec'), (r'^brand$', 'brand'),
       (r'^location( \(.*\))?$', 'location'), (r'^image$', 'image'), (r'^approved sample$', 'sample'),
       (r'^supplier ?/ ?source$', 'source'), (r'^remarks$', 'procRemarks'), (r'^last updated$', 'lastUpdated')]
GROUPS = [
    (r'^material submi?ss?ion.*$', [(r'^plan submit( date)?$', 'msPlan'), (r'^actual submit( date)?$', 'msActual'),
                                    (r'^approved date$', 'msApproved'), (r'^status$', 'msStatus')]),
    (r'^sample submi?ss?ion$', [(r'^plan submit( date)?$', 'ssPlan'), (r'^actual submit( date)?$', 'ssActual'), (r'^approved date$', 'ssApproved')]),
    (r'^procu?re?ment$', [(r'^plan (place order|po)$', 'poPlan'), (r'^actual (place order( date)?|po)$', 'poActual'),
                          (r'^plan arrived? site$', 'arrPlan'), (r'^act(ua|au)l arrived? site$', 'arrActual')]),
    (r'^(total )?quantity$', [(r'^unit$', 'unit'), (r'^total (quantity ?\(by qs\)|qty\b.*)$', 'total'), (r'^po (quantity ?\(by purchase\)|qty)$', 'po'),
                              (r'^on[- ]?site (quantity|qty)$', 'onsite')]),
]
TEXT_COLS = ('no', 'code', 'description', 'spec', 'brand', 'location', 'source', 'msPlan', 'msActual', 'msApproved', 'msStatus',
             'ssPlan', 'ssActual', 'ssApproved', 'poPlan', 'poActual', 'arrPlan', 'arrActual', 'unit', 'procRemarks', 'lastUpdated')


def load_mat_import():
    spec = importlib.util.spec_from_file_location('mat_import', Path(__file__).with_name('mat-import.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def norm(text):
    return re.sub(r'\s+', ' ', str(text or '')).strip().lower()


def find_columns(ws):
    """{role: column number}."""
    groups = {}
    for merged in ws.merged_cells.ranges:
        if merged.min_row <= GROUP_ROW <= merged.max_row and merged.max_col > merged.min_col:
            for c in range(merged.min_col, merged.max_col + 1):
                groups[c] = (ws.cell(merged.min_row, merged.min_col).value, c == merged.min_col)
    out = {}
    for c in range(1, ws.max_column + 1):
        group, first = groups.get(c, (ws.cell(GROUP_ROW, c).value, True))
        top, sub = norm(group), norm(ws.cell(SUB_ROW, c).value)
        role = None
        if sub:
            subs = next((s for g, s in GROUPS if re.match(g, top)), [])
            role = next((r for p, r in subs if re.match(p, sub)), None)
        elif top and first:
            role = next((r for p, r in TOP if re.match(p, top)), None)
        if role and role not in out:
            out[role] = c
    missing = {'code', 'description', 'total', 'po', 'onsite'} - out.keys()
    if missing:
        raise SystemExit(f'{SHEET}: no column for {sorted(missing)}')
    return out


def clean(value):
    """A cell as the app stores it: dates as YYYY-MM-DD, text as typed (a "--" placeholder blank), numbers as numbers."""
    if isinstance(value, datetime):
        value = value.date()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, str):
        value = value.strip()
        return None if value in ('', '--') else value
    if isinstance(value, float):  # cached sums carry binary noise (180.40000000000003)
        value = round(value, 9)
        return int(value) if value.is_integer() else value
    return value


def rows(path):
    """[(kind, sheet row, data)] in sheet order."""
    wv = openpyxl.load_workbook(path, data_only=True)[SHEET]
    cols = find_columns(wv)
    out, sections = [], 0
    for r in range(FIRST_ROW, wv.max_row + 1):
        values = {role: clean(wv.cell(r, c).value) for role, c in cols.items()}
        band = clean(wv.cell(r, 1).value)
        if values.get('code') is None and values.get('description') is None:
            if isinstance(band, str):
                sections += 1
                out.append(('section', r, {'cols': {'no': str(sections), 'code': band}, 'cells': {}, 'level': 0}))
            continue
        data_cols = {k: (str(values[k]) if k == 'no' else values[k]) for k in TEXT_COLS if values.get(k) is not None}
        cells = {'total': {'v': values.get('total') if isinstance(values.get('total'), (int, float)) else None},
                 'po': {'v': values.get('po') if isinstance(values.get('po'), (int, float)) else 0},
                 'onsite': {'v': values.get('onsite') if isinstance(values.get('onsite'), (int, float)) else 0}, **CELLS}
        out.append(('item', r, {'cols': data_cols, 'cells': cells}))
    return out, cols


def attach_pictures(mi, path, items_by_row, cols, folder):
    """Pictures anchored in the Image and Approved Sample columns, as WebP thumbnails. Returns (written, attached)."""
    roles = {cols[k]: k for k in ('image', 'sample') if k in cols}
    written = attached = 0
    folder.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path) as z:
        for row, last, col, media in mi.anchored_pictures(z).get(SHEET, []):
            role = roles.get(col)
            at = next((r for r in range(row, last + 1) if r in items_by_row), None)
            if not role or at is None:
                print(f'skipped picture at {get_column_letter(col)}{row}')
                continue
            webp = mi.thumbnail(z.read(media))
            name = hashlib.sha256(webp).hexdigest()[:16] + '.webp'
            target = folder / name
            if not target.exists():
                target.write_bytes(webp)
                written += 1
            names = items_by_row[at].setdefault('images', {}).setdefault(role, [])
            if name not in names:
                names.append(name)
                attached += 1
    for data in items_by_row.values():  # image before sample, whatever order the drawing had
        if 'images' in data:
            data['images'] = {k: data['images'][k] for k in ('image', 'sample') if k in data['images']}
    return written, attached


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('workbook')
    parser.add_argument('--sql', required=True)
    parser.add_argument('--images', required=True)
    args = parser.parse_args()
    found, cols = rows(args.workbook)
    items_by_row = {r: data for kind, r, data in found if kind == 'item'}
    written, attached = attach_pictures(load_mat_import(), args.workbook, items_by_row, cols, Path(args.images))

    spare, seeded, pos = FIRST_NEW_ID, [], 0
    for kind, _, data in found:
        key = norm(data['cols'].get('code')).upper() if kind == 'item' else None
        if key in SWATCHES:
            images = data.setdefault('images', {})
            images['image'] = [*images.get('image', []), SWATCHES.pop(key)]
            data['images'] = {k: images[k] for k in ('image', 'sample') if k in images}
        if key in LEGACY_IDS:
            number = LEGACY_IDS.pop(key)
        else:
            number, spare = spare, spare + 1
        pos += 1
        seeded.append({'id': f'{PACKAGE}-id-{number:04d}', 'pos': pos, 'kind': kind, 'data': data})
    if LEGACY_IDS or SWATCHES:
        raise SystemExit(f'not in the Master: {sorted(LEGACY_IDS.keys() | SWATCHES.keys())}')
    for i, row in enumerate(seeded):  # a section covers the rows up to the next section
        if row['kind'] == 'section':
            nxt = next((r['pos'] for r in seeded[i + 1:] if r['kind'] == 'section'), pos + 1)
            row['data']['end'] = nxt - 1

    values = [f"('{r['id']}', '{PACKAGE}', 'id', {r['pos']}, '{r['kind']}', $mat${json.dumps(r['data'], ensure_ascii=False)}$mat$::jsonb)"
              for r in seeded]
    ids = ', '.join(f"'{r['id']}'" for r in seeded)
    sql = ('insert into public.kw_mat_items (id, package, sheet, pos, kind, data) values\n' + ',\n'.join(values) +
           '\non conflict (id) do update set package = excluded.package, sheet = excluded.sheet, pos = excluded.pos, '
           'kind = excluded.kind, data = excluded.data, hidden = false, updated_at = now()\n'
           'where kw_mat_items.hidden or (kw_mat_items.package, kw_mat_items.sheet, kw_mat_items.pos, kw_mat_items.kind, kw_mat_items.data)\n'
           '  is distinct from (excluded.package, excluded.sheet, excluded.pos, excluded.kind, excluded.data);\n'
           f"update public.kw_mat_items set hidden = true, updated_at = now()\nwhere package = '{PACKAGE}' and not hidden and id not in ({ids});\n")
    Path(args.sql).write_text(sql, encoding='utf-8')
    sections = sum(r['kind'] == 'section' for r in seeded)
    print(f'{len(seeded)} rows ({sections} sections, {len(seeded) - sections} materials), {attached} pictures ({written} new files)')


if __name__ == '__main__':
    main()
