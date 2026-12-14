"""Estimate a planned progress curve from a Microsoft Project schedule PDF (D-138).

    uv run --no-project --with pymupdf python -I scripts/nbc-schedule-curve.py <schedule.pdf>

Prints the `commencement`, `completion` and weekly (Sunday) `points` for src/nbc/plan.ts.
The schedules carry no S-curve and no BOQ weights, so every task row is weighted by its duration and spread
evenly over its Start to Finish dates. Summary rows (bold) and 0-day milestones are left out.
"""
import datetime as dt
import re
import sys

import pymupdf

DATE = re.compile(r"^[A-Za-z]{1,3} (\d{1,2})/(\d{1,2})/(\d{2})$")
DAYS = re.compile(r"^([\d.]+) days?\??$")


def tasks(pdf):
    found = {}
    for page in pymupdf.open(pdf):
        spans = [s for b in page.get_text("dict")["blocks"] for line in b.get("lines", []) for s in line["spans"] if s["text"].strip()]
        for head in (s for s in spans if s["origin"][0] < 50 and s["text"].strip().isdigit()):
            y = head["origin"][1]
            # A two-line task name centres the ID between its lines, so take the nearest line that carries dates.
            near = [s for s in spans if abs(s["origin"][1] - y) <= 8]
            dated = [s["origin"][1] for s in near if DATE.match(s["text"].strip())]
            if not dated:
                continue
            baseline_of_row = min(dated, key=lambda v: abs(v - y))
            row = sorted((s for s in near if abs(s["origin"][1] - baseline_of_row) < 2.5), key=lambda s: s["origin"][0])
            dates = [(s, m) for s in row if (m := DATE.match(s["text"].strip()))]
            duration = next((float(m[1]) for s in row if (m := DAYS.match(s["text"].strip()))), None)
            if len(dates) < 2 or duration is None:
                continue
            # Start and Finish are the last two dates; an export with baseline columns lists those first.
            start, finish = (dt.date(2000 + int(m[3]), int(m[1]), int(m[2])) for _, m in dates[-2:])
            bold = any("Bold" in s["font"] for s, _ in dates)
            found[int(head["text"])] = (bold, duration, start, finish)
    return [(duration, start, finish) for bold, duration, start, finish in found.values() if not bold and duration > 0]


def planned(rows, on):
    """Share of duration-weighted work due by the end of `on`."""
    done = sum(d * min(1.0, max(0.0, ((on - a).days + 1) / max(1, (b - a).days + 1))) for d, a, b in rows)
    return done / sum(d for d, _, _ in rows)


rows = tasks(sys.argv[1])
start, end = min(a for _, a, _ in rows), max(b for _, _, b in rows)
sunday = start + dt.timedelta(days=(6 - start.weekday()) % 7 or 7)
points = [(start, 0)]
while sunday < end:
    points.append((sunday, round(planned(rows, sunday), 3)))
    sunday += dt.timedelta(days=7)
points.append((end, 1))

print(f"tasks: {len(rows)}\ncommencement: '{start}', completion: '{end}',")
cells = [f"['{d}', {f'{v:g}'.removeprefix('0') if 0 < v < 1 else int(v)}]" for d, v in points]
for i in range(0, len(cells), 5):
    print("    " + ", ".join(cells[i:i + 5]) + ",")
