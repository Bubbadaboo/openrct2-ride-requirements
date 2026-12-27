"""Bundle the Ride Requirements plugin.

python3 build.py  ->  dist/ride-requirements.js

Normal builds use the checked-in tables in data/game-data.json and need nothing
but Python. To regenerate the tables for another game version, rebuild
dump/ted.json and dump/rtd.json, then run with
OPENRCT2_SRC=<checkout>/src/openrct2 set.
"""
import json
import os
import re
from pathlib import Path

ROOT = Path(__file__).parent
DATA_FILE = ROOT / 'data' / 'game-data.json'


def generate(SRC):
    """Build the plugin's data tables from game source plus the dump files."""
    ted = json.loads((ROOT / 'dump' / 'ted.json').read_text())
    rtd = json.loads((ROOT / 'dump' / 'rtd.json').read_text())


    def enum_vals(path, name):
        t = path.read_text()
        m = re.search(r'enum class ' + name + r'\b[^{]*\{(.*?)\};', t, re.S)
        body = re.sub(r'//[^\n]*', '', m.group(1))
        body = re.sub(r'/\*.*?\*/', '', body, flags=re.S)
        out, i = {}, 0
        for item in [x.strip() for x in body.split(',') if x.strip()]:
            if '=' in item:
                k, v = [y.strip() for y in item.split('=', 1)]
                i = int(v, 0)
            else:
                k = item
            out[k] = i
            i += 1
        return out


    tet = enum_vals(SRC / 'ride' / 'ted' / 'TrackElemType.h', 'TrackElemType')
    modes = enum_vals(SRC / 'ride' / 'Ride.h', 'RideMode')
    ride_flags = enum_vals(SRC / 'ride' / 'Ride.h', 'RideFlag')
    car_flags = enum_vals(SRC / 'ride' / 'CarEntry.h', 'CarEntryFlag')
    entry_flags = enum_vals(SRC / 'ride' / 'RideEntry.h', 'RideEntryFlag')

    brakes = {tet[k] for k in ('brakes', 'diagBrakes', 'down25Brakes', 'diagDown25Brakes')}
    block_brakes = {tet[k] for k in ('blockBrakes', 'diagBlockBrakes')}
    covered = set(re.findall(r'case TrackElemType::(\w+):', re.search(
        r'bool trackTypeIsCovered\(.*?\n    \}', (SRC / 'ride' / 'ted' / 'TrackElemType.cpp').read_text(), re.S).group(0)))
    covered = {tet[k] for k in covered}
    boosters = {tet[k] for k in ('booster', 'diagBooster')}

    # compact track table
    tracks = []
    for t in ted['tracks']:
        f = (t['up'] << 0) | (t['down'] << 1) | (t['tl'] << 2) | (t['tr'] << 3) | (t['tb'] << 4) | (t['ts'] << 5) \
            | (t['inv'] << 6) | (t['helix'] << 7) | (t['origin'] << 8)

        def trim(v):
            if isinstance(v, list):
                # keep only up to the last change; lookups clamp to the end
                last = len(v) - 1
                while last > 0 and v[last] == v[last - 1]:
                    last -= 1
                return v[:last + 1]
            return v
        e = {'f': f, 'v': trim(t['vert']), 'l': trim(t['lat'])}
        if t['t'] in brakes:
            e['brakes'] = 1
        if t['t'] in boosters:
            e['booster'] = 1
        if t['t'] in block_brakes:
            e['block'] = 1
        if t['t'] in covered:
            e['covered'] = 1
        tracks.append(e)

    # max mass per ride type
    maxmass = {}
    for f in (SRC / 'ride' / 'rtd').rglob('*.h'):
        text = f.read_text()
        for m in re.finditer(r'constexpr RideTypeDescriptor (k\w+RTD)\s*=\s*\{.*?\.MaxMass\s*=\s*(\d+)', text, re.S):
            maxmass[m.group(1)] = int(m.group(2))
    order = re.findall(r'/\*\s*(RIDE_TYPE_\w+)\s*,?\s*\*/\s*(k\w+RTD)', (SRC / 'ride' / 'RideData.cpp').read_text())

    rides = {}
    for r in rtd:
        if r.get('missing') or not r.get('ratings') or r['ratings']['calc'] != 'normal':
            continue
        if 'hasTrack' not in r['flags']:
            continue
        lb = r['legacyBoost'] or [0, 0]
        bs = r['boost'] or [0, 0]
        rides[r['id']] = {
            'name': r['name'],
            'cat': r['category'],
            'zOffset': r['heights'][2] if r['heights'] else 0,
            'gforces': 'hasGForces' in r['flags'],
            'airtime': 'hasAirTime' in r['flags'],
            'opMin': r['operating'][0] if r['operating'] else 0,
            'opMax': r['operating'][1] if r['operating'] else 0,
            'multiCircuit': 'allowMultipleCircuits' in r['flags'],
            'lsm': 'hasLsmBehaviourOnFlat' in r['flags'],
            'poweredLiftAcc': lb[0],
            'boosterAcc': lb[1] if len(lb) > 1 else 0,
            'boosterFactor': lb[2] if len(lb) > 2 else 2,
            'launchShift': bs[2] if len(bs) > 2 else 12,
            'maxMass': maxmass.get(order[r['id']][1], 255),
            'ratings': r['ratings'],
        }

    data = {
        'ted': tracks,
        'pitchAccel': ted['pitchAccel'],
        'pitchVecX': ted['pitchVecX'],
        'rollH': ted['rollH'],
        'trans': ted['trans'],
        'types': {k: tet[k] for k in ('flat', 'endStation', 'beginStation', 'middleStation', 'poweredLift',
                                      'brakeForDrop', 'waterSplash', 'leftVerticalLoop', 'rightVerticalLoop', 'blockBrakes',
                                      'cableLiftHill', 'leftReverser', 'rightReverser', 'flatCovered', 'rightQuarterTurn3TilesCovered',
                                      'leftQuarterTurn1Tile', 'rightQuarterTurn1Tile', 'heartLineTransferUp', 'heartLineTransferDown')},
        'modes': modes,
        'rideFlags': {'reversedTrains': ride_flags['reversedTrains'], 'tested': ride_flags['tested']},
        'carFlags': {k: car_flags[k] for k in ('isPowered', 'isLift', 'isWaterRide')},
        'entryFlags': {'isACoveredRide': entry_flags['isACoveredRide'], 'limitAirTimeBonus': entry_flags['limitAirTimeBonus'],
                       'coveredTrackIsWaterChannel': entry_flags['coveredTrackIsWaterChannel']},
        'rtd': rides,
    }
    return data


if os.environ.get('OPENRCT2_SRC'):
    data = generate(Path(os.environ['OPENRCT2_SRC']))
    DATA_FILE.parent.mkdir(exist_ok=True)
    DATA_FILE.write_text(json.dumps(data, separators=(',', ':')))
    print('regenerated', DATA_FILE)
else:
    data = json.loads(DATA_FILE.read_text())
rides = data['rtd']

engine = (ROOT / 'src' / 'engine.js').read_text(encoding='utf-8')
game = (ROOT / 'src' / 'game.js').read_text(encoding='utf-8')
ui = (ROOT / 'src' / 'ui.js').read_text(encoding='utf-8')
version = (ROOT / 'VERSION').read_text().strip()

out = f"""// Ride Requirements {version} for OpenRCT2 (plugin API 127, game 0.5.8)
// Predicts excitement, intensity and nausea while you build a coaster, by simulating
// the test run over the track built so far.
// Contains ports of OpenRCT2 code and data (GPL-3.0, (c) OpenRCT2 developers).
(function () {{
'use strict';
const VERSION = '{version}';
const DATA = {json.dumps(data, separators=(',', ':'))};
{engine}
{game}
{ui}
}})();
"""
(ROOT / 'dist').mkdir(exist_ok=True)
(ROOT / 'dist' / 'ride-requirements.js').write_text(out, encoding='utf-8')
print('wrote dist/ride-requirements.js', len(out), 'bytes;', len(rides), 'ride types')
print('coasters:', sum(1 for r in rides.values() if r['cat'] == 'rollerCoaster'))
