"""Extract per-ride-type data from OpenRCT2 rtd headers into JSON.

Usage: python3 parse_rtd.py <openrct2 src/openrct2 dir> > rtd.json
"""
import json
import re
import sys
from pathlib import Path

SRC = Path(sys.argv[1])
RTD_DIR = SRC / 'ride' / 'rtd'

# table order -> ride type index
table = (SRC / 'ride' / 'RideData.cpp').read_text()
# some comments in the source have a stray comma: /* RIDE_TYPE_HYPERCOASTER, */
order = re.findall(r'/\*\s*(RIDE_TYPE_\w+)\s*,?\s*\*/\s*(k\w+RTD)', table)
RIDE_TYPES = {}
_next = 0
for _name, _val in re.findall(r'\b(RIDE_TYPE_\w+)(?:\s*=\s*(\d+))?\s*(?:,|\})', (SRC / 'ride' / 'Ride.h').read_text()):
    _next = int(_val) if _val else _next
    RIDE_TYPES[_name] = _next
    _next += 1
for _i, (_name, _) in enumerate(order):
    if RIDE_TYPES.get(_name) != _i:
        sys.exit(f'ride type table out of step at {_i}: {_name} should be {RIDE_TYPES.get(_name)}')
if len(order) != RIDE_TYPES['RIDE_TYPE_COUNT']:
    sys.exit(f"found {len(order)} ride types, the game has {RIDE_TYPES['RIDE_TYPE_COUNT']}")

# RtdFlags macro groups
data_h = (SRC / 'ride' / 'RideData.h').read_text()
groups = {}
for m in re.finditer(r'constexpr RtdFlags (k\w+)\s*=\s*\{(.*?)\};', data_h, re.S):
    groups[m.group(1)] = re.findall(r'RtdFlag::(\w+)', m.group(2))

defs = {}
for f in RTD_DIR.rglob('*.h'):
    text = f.read_text()
    for m in re.finditer(r'constexpr RideTypeDescriptor (k\w+RTD)\s*=\s*\{', text):
        start = m.end()
        depth, i = 1, start
        while depth:
            c = text[i]
            depth += c == '{'
            depth -= c == '}'
            i += 1
        defs[m.group(1)] = (text[start:i - 1], f.name)


def field(body, name):
    """Return the raw text of `.name = ...` up to the next top-level comma."""
    m = re.search(r'\n\s*\.' + name + r'\s*=\s*', body)
    if not m:
        return None
    i, depth, out = m.end(), 0, []
    while i < len(body):
        c = body[i]
        if c in '({':
            depth += 1
        elif c in ')}':
            if depth == 0:
                break
            depth -= 1
        elif c == ',' and depth == 0:
            break
        out.append(c)
        i += 1
    return ''.join(out).strip()


def ints(s):
    return [int(x) for x in re.findall(r'-?\d+', s)]


def rating(s):
    # RideRating::make(3, 00) -> 300
    m = re.match(r'RideRating::make\((-?\d+),\s*(\d+)\)', s.strip())
    if m:
        w, f = int(m.group(1)), int(m.group(2))
        return w * 100 + (f if w >= 0 else -f)
    return None


def value(s):
    s = s.strip()
    r = rating(s)
    if r is not None:
        return r
    m = re.match(r'MakeFixed16_2dp\((-?\d+),\s*(\d+)\)', s)
    if m:
        return int(m.group(1)) * 100 + int(m.group(2))
    m = re.match(r'-\s*RideRating::make\((\d+),\s*(\d+)\)', s)
    if m:
        return -(int(m.group(1)) * 100 + int(m.group(2)))
    return int(s, 0)


def split_top(s):
    parts, depth, cur = [], 0, []
    for c in s:
        if c in '({':
            depth += 1
        elif c in ')}':
            depth -= 1
        if c == ',' and depth == 0:
            parts.append(''.join(cur))
            cur = []
        else:
            cur.append(c)
    if ''.join(cur).strip():
        parts.append(''.join(cur))
    return [p.strip() for p in parts]


out = []
for idx, (enum, rtd_name) in enumerate(order):
    body, fname = defs.get(rtd_name, (None, None))
    if body is None:
        out.append({'id': idx, 'enum': enum, 'missing': True})
        continue
    flags_raw = field(body, 'flags') or ''
    flags = set(re.findall(r'RtdFlag::(\w+)', flags_raw))
    for g in re.findall(r'\b(kRtdFlags\w+)', flags_raw):
        flags.update(groups.get(g, []))

    rd_raw = field(body, 'RatingsData')
    ratings = None
    if rd_raw:
        inner = rd_raw.strip()[1:-1]
        parts = split_top(inner)
        base = [rating(x) for x in split_top(parts[1].strip()[1:-1])]
        mods = []
        for mm in re.finditer(r'\{\s*RatingsModifierType::(\w+)\s*,(.*?)\}\s*,?\s*\n', parts[5] if len(parts) > 5 else ''):
            vals = [value(v) for v in split_top(mm.group(2))]
            mods.append([mm.group(1)] + vals)
        ratings = {
            'calc': parts[0].split('::')[-1],
            'base': base,
            'unreliability': int(parts[2]),
            'shelter': None if 'kDynamic' in parts[3] else int(parts[3]),
            'relax': parts[4].strip() == 'true',
            'mods': mods,
        }

    def nums(name):
        raw = field(body, name)
        return ints(raw) if raw else None

    cat = field(body, 'Category') or ''
    name = field(body, 'Name') or ''
    out.append({
        'id': idx,
        'enum': enum,
        'name': name.strip('"'),
        'file': fname,
        'category': cat.split('::')[-1],
        'flags': sorted(flags),
        'boost': nums('BoosterSettings'),
        'legacyBoost': nums('LegacyBoosterSettings'),
        'heights': nums('Heights'),
        'operating': nums('OperatingSettings'),
        'lift': (ints(field(body, 'LiftData').split(',', 1)[1]) if field(body, 'LiftData') else None),
        'ratings': ratings,
    })

json.dump(out, sys.stdout, indent=1)
