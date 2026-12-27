// ---------------------------------------------------------------------------
// Ride Requirements: reading the ride from the running game
// ---------------------------------------------------------------------------

const PX = {
    WATER_OVER: 0, WATER_TOUCH: 1, WATER_LOW: 2, WATER_HIGH: 3, SURFACE_TOUCH: 4,
    QUEUE_PATH_OVER: 5, QUEUE_PATH_TOUCH_ABOVE: 6, QUEUE_PATH_TOUCH_UNDER: 7,
    PATH_TOUCH_ABOVE: 8, PATH_TOUCH_UNDER: 9, OWN_TRACK_TOUCH_ABOVE: 10, OWN_TRACK_CLOSE_ABOVE: 11,
    FOREIGN_TRACK_ABOVE_OR_BELOW: 12, FOREIGN_TRACK_TOUCH_ABOVE: 13, FOREIGN_TRACK_CLOSE_ABOVE: 14,
    SCENERY_SIDE_BELOW: 15, SCENERY_SIDE_ABOVE: 16, OWN_STATION_TOUCH_ABOVE: 17, OWN_STATION_CLOSE_ABOVE: 18,
    TRACK_THROUGH_VERTICAL_LOOP: 19, PATH_THROUGH_VERTICAL_LOOP: 20, INTERSECTING_VERTICAL_LOOP: 21,
    THROUGH_VERTICAL_LOOP: 22, PATH_SIDE_CLOSE: 23, FOREIGN_TRACK_SIDE_CLOSE: 24, SURFACE_SIDE_CLOSE: 25,
};
const DIR_DELTA = [[-32, 0], [0, 32], [32, 0], [0, -32]];
const isStationPiece = (t) => t === DATA.types.endStation || t === DATA.types.beginStation || t === DATA.types.middleStation;
// Reading these on other pieces makes the game log a warning every time
const elStation = (e) => (isStationPiece(e.trackType) ? e.station : null);
const bit = (v, k) => Math.floor(Number(v) / Math.pow(2, k)) % 2 === 1;

function tileAt(x, y) {
    if (x < 0 || y < 0 || x >= map.size.x * 32 || y >= map.size.y * 32) return null;
    return map.getTile(Math.floor(x / 32), Math.floor(y / 32));
}

// The track element at a segment origin
function originElement(ride, pos, segType) {
    const tile = tileAt(pos.x, pos.y);
    if (!tile) return null;
    let best = null, bestIdx = -1, bestDz = 1e9;
    const els = tile.elements;
    for (let i = 0; i < els.length; i++) {
        const e = els[i];
        if (e.type !== 'track' || e.isGhost || e.ride !== ride.id || e.trackType !== segType) continue;
        const dz = Math.abs(e.baseZ - pos.z);
        if (e.sequence === 0 && dz < bestDz) { best = e; bestIdx = i; bestDz = dz; }
    }
    return best ? { el: best, index: bestIdx } : null;
}

// Piece shapes never change, so each type and direction is only read from the game once
const subCache = {};
function subpositions(seg, dir) {
    const k = seg.type * 4 + dir;
    if (!subCache[k]) subCache[k] = seg.getSubpositions(0, dir).map((s) => ({ x: s.x, y: s.y, z: s.z, pitch: s.pitch, roll: s.roll }));
    return subCache[k];
}

const canRunBackwards = (mode) => ['reverseInclineLaunchedShuttle', 'shuttle', 'poweredLaunch', 'poweredLaunchPassthrough',
    'limPoweredLaunch', 'upwardLaunch'].some((k) => DATA.modes[k] === mode);

// Find the station's endStation piece and walk the track around from it
function readTrack(ride, rtd) { return runAll(readTrackSteps(ride, rtd)); }

// Tile elements move in memory whenever anything is built, so nothing here keeps one across a yield.
function* readTrackSteps(ride, rtd) {
    const stations = ride.stations || [];
    let startIt = null;
    for (const st of stations) {
        if (!st || !st.start) continue;
        const tile = tileAt(st.start.x, st.start.y);
        if (!tile) continue;
        const els = tile.elements;
        for (let i = 0; i < els.length; i++) {
            const e = els[i];
            if (e.type === 'track' && !e.isGhost && e.ride === ride.id && isStationPiece(e.trackType)) {
                const it = map.getTrackIterator({ x: st.start.x, y: st.start.y }, i);
                if (it) { startIt = it; break; }
            }
        }
        if (startIt) break;
    }
    if (!startIt) return { error: 'This ride has no station yet.' };

    // move to the endStation piece of this station (the train stops there)
    for (let k = 0; k < 20 && startIt.segment && startIt.segment.type !== DATA.types.endStation; k++) {
        if (!startIt.next()) break;
    }
    if (!startIt.segment || startIt.segment.type !== DATA.types.endStation) {
        return { error: 'Could not find the end of the station platform.' };
    }

    const key = (p, t) => p.x + ',' + p.y + ',' + p.z + ',' + t;
    const startPos = startIt.position;
    const startKey = key(startPos, startIt.segment.type);

    const mkPiece = (it) => {
        const pos = it.position, seg = it.segment;
        const found = originElement(ride, pos, seg.type);
        if (!found) return null;            // the preview piece, or gone
        const el = found.el;
        // The iterator's z is offset for some pieces (steep and diagonal drops, loops).
        // The placed element has the height the train really runs at.
        const pz = el.baseZ;
        const t = ted(seg.type);
        return {
            type: seg.type, x: pos.x, y: pos.y, z: pz, dz: pz + rtd.zOffset, dir: pos.direction,
            chain: !!el.hasChainLift,
            cable: !!el.hasCableLift,
            speed: t.brakes || t.booster || t.block ? el.brakeBoosterSpeed || 0 : 0,
            station: elStation(el),
            subs: subpositions(seg, pos.direction & 3),
        };
    };

    const start = originElement(ride, startPos, startIt.segment.type);
    if (!start) return { error: 'Could not find the end of the station platform.' };
    const startIndex = start.index;
    const fwd = map.getTrackIterator({ x: startPos.x, y: startPos.y }, startIndex);
    const back = map.getTrackIterator({ x: startPos.x, y: startPos.y }, startIndex);
    const ahead = [mkPiece(startIt)];
    let complete = false;
    for (let guard = 0; guard < 4000; guard++) {
        if (!fwd.next()) break;
        // for a closed circuit, the station is added again so the train can arrive
        complete = key(fwd.position, fwd.segment.type) === startKey;
        const p = mkPiece(fwd);
        if (!p) { complete = false; break; }
        ahead.push(p);
        if ((guard & 3) === 3) yield;
        if (complete) break;
    }

    // Pieces behind the stop point. A closed circuit only needs enough for the rest of the train;
    // a shuttle runs backwards out of the station, so an open track needs all of it.
    const behind = [];
    for (let k = 0; k < (complete ? 40 : 4000) && back && back.previous(); k++) {
        if (key(back.position, back.segment.type) === startKey) break;
        const p = mkPiece(back);
        if (!p) break;
        behind.push(p);
        if ((k & 3) === 3) yield;
    }
    let startPiece = behind.length;
    const pieces = behind.reverse().concat(ahead);
    // On an open track with several stations, start from the earliest so nothing built is missed
    if (!complete && !canRunBackwards(ride.mode)) {
        const first = pieces.findIndex((p) => p.type === DATA.types.endStation);
        if (first >= 0) startPiece = first;
    }
    return { pieces, startPiece, complete, circuitPieces: complete ? pieces.length - 1 - startPiece : pieces.length - startPiece };
}

// Train make-up: from the real train if one exists, otherwise from the ride object
function readTrain(ride, numCarsOverride) {
    const obj = ride.object;
    const cars = [];
    const objCar = (idx) => {
        const v = obj.vehicles[idx];
        if (!v) return null;
        return {
            mass: v.carMass, spacing: v.spacing,
            powered: bit(v.flags, DATA.carFlags.isPowered),
            lift: bit(v.flags, DATA.carFlags.isLift), water: bit(v.flags, DATA.carFlags.isWaterRide),
            unrestricted: bit(v.flags, 0),
            poweredAcc: v.poweredAcceleration, poweredMax: v.poweredMaxSpeed,
        };
    };
    // real train
    if (!numCarsOverride && ride.vehicles && ride.vehicles.length > 0) {
        let id = ride.vehicles[0];
        for (let guard = 0; guard < 64 && id !== null && id !== undefined; guard++) {
            const car = map.getEntity(id);
            if (!car || car.type !== 'car') break;
            const base = objCar(car.vehicleObject) || objCar(obj.defaultVehicle);
            // keep the empty mass from the object: car.mass includes any guests on board,
            // and the game's own figures come from a test run without them
            if (base) cars.push(base);
            id = car.nextCarOnTrain;
        }
        if (cars.length > 0) return { cars, numTrains: ride.vehicles.length, fromTrain: true };
    }
    // from the object
    const n = Math.max(1, numCarsOverride || defaultCars(ride));
    for (let p = 0; p < n; p++) {
        let idx = obj.defaultVehicle;
        if (p === 0 && obj.frontVehicle !== 255) idx = obj.frontVehicle;
        else if (p === 1 && obj.secondVehicle !== 255) idx = obj.secondVehicle;
        else if (p === 2 && obj.thirdVehicle !== 255) idx = obj.thirdVehicle;
        else if (p === n - 1 && obj.rearVehicle !== 255) idx = obj.rearVehicle;
        const c = objCar(idx) || objCar(0);
        if (c) cars.push(c);
    }
    return { cars, numTrains: 1, fromTrain: false };
}

function defaultCars(ride) {
    const obj = ride.object;
    let stationTiles = 0;
    for (const st of ride.stations || []) if (st && st.start) { stationTiles = st.length || 0; break; }
    const stationLength = stationTiles * 0x44180;
    const maxMass = (DATA.rtd[ride.type] ? DATA.rtd[ride.type].maxMass : 255) << 8;
    for (let n = obj.maxCarsInTrain; n > 0; n--) {
        let len = 0, mass = 0;
        for (let p = 0; p < n; p++) {
            const v = obj.vehicles[p === 0 && obj.frontVehicle !== 255 ? obj.frontVehicle : obj.defaultVehicle] || obj.vehicles[0];
            len += v.spacing; mass += v.carMass;
        }
        if (len <= stationLength && mass <= maxMass) return Math.max(n, obj.minCarsInTrain);
    }
    return Math.max(1, obj.minCarsInTrain);
}

// TrackGetIsSheltered, cached per tile and height
function makeShelterCheck() {
    const cache = {};
    return function (x, y, z) {
        const k = (x >> 5) + ',' + (y >> 5) + ',' + (z >> 3);
        if (cache[k] !== undefined) return cache[k];
        const tile = tileAt(x, y);
        let res = false;
        if (tile) {
            let surfaceZ = 0;
            for (const e of tile.elements) if (e.type === 'surface') { surfaceZ = e.baseZ; break; }
            if (surfaceZ > z) {
                res = true;                       // underground
            } else {
                for (const e of tile.elements) {
                    if (e.baseZ <= z) continue;
                    if (e.type === 'large_scenery' || e.type === 'footpath') { res = true; break; }
                    if (e.type === 'small_scenery') {
                        const o = objectManager.getObject('small_scenery', e.object);
                        if (o && bit(o.flags, 0)) { res = true; break; }
                    }
                }
            }
        }
        cache[k] = res;
        return res;
    };
}

// ride_ratings_get_scenery_score
function sceneryScore(ride) {
    let st = null;
    for (const s of ride.stations || []) if (s && s.start) { st = s; break; }
    if (!st) return 0;
    const tile = tileAt(st.start.x, st.start.y);
    if (!tile) return 0;
    let surfaceZ = 0;
    for (const e of tile.elements) if (e.type === 'surface') { surfaceZ = e.baseZ; break; }
    if (surfaceZ > st.start.z) return 40;
    const tx = st.start.x >> 5, ty = st.start.y >> 5;
    let n = 0;
    for (let yy = Math.max(ty - 5, 0); yy <= Math.min(ty + 5, map.size.y - 1); yy++) {
        for (let xx = Math.max(tx - 5, 0); xx <= Math.min(tx + 5, map.size.x - 1); xx++) {
            for (const e of map.getTile(xx, yy).elements) {
                if (e.isGhost) continue;
                if (e.type === 'small_scenery' || e.type === 'large_scenery') n++;
            }
        }
    }
    return Math.min(n, 47) * 5;
}

// Pieces in the order the game scores them: from the start of the first station, forwards
// round the circuit; on an open track, forwards to the end and then backwards from the start.
// Pieces after a station with no entrance are skipped until the next station that has one.
// Each piece is scored as it is reached, through score(x, y, element).
// countAll ignores missing entrances (see predictSteps).
function* proximityWalk(ride, countAll, score) {
    let st = null, any = false;
    for (const s of ride.stations || []) {
        if (!s || !s.start) continue;
        if (!st) st = s;
        if (s.entrance) any = true;
    }
    if (!st) return { noEntrance: true };
    const tile = tileAt(st.start.x, st.start.y);
    let idx = -1;
    if (tile) tile.elements.forEach((e, i) => {
        if (idx < 0 && e.type === 'track' && e.ride === ride.id && !e.isGhost && e.baseZ === st.start.z) idx = i;
    });
    if (idx < 0) return { noEntrance: !any };
    const hasEntrance = (i) => { const s = ride.stations[i]; return countAll || !!(s && s.entrance); };
    const startType = tile.elements[idx].trackType, startZ = tile.elements[idx].baseZ;
    let on = countAll || !!st.entrance;
    const visit = (it, first) => {
        const pos = it.position, type = it.segment.type;
        const f = originElement(ride, pos, type);
        if (!f) return;
        if (!first && type === DATA.types.endStation) on = hasEntrance(f.el.station);
        if (on) score(pos.x, pos.y, f.el);
    };
    const at = (it) => it.position.x === st.start.x && it.position.y === st.start.y
        && it.segment.type === startType && it.position.z === startZ;
    let it = map.getTrackIterator({ x: st.start.x, y: st.start.y }, idx);
    if (!it) return { noEntrance: !any };
    const backIt = map.getTrackIterator({ x: st.start.x, y: st.start.y }, idx);
    visit(it, true);
    let closed = false;
    for (let g = 0; g < 4000 && it.next(); g++) {
        if (at(it)) { closed = true; break; }
        visit(it, false);
        yield;
    }
    if (!closed) {
        on = countAll || !!st.entrance;
        it = backIt;
        visit(it, true);
        for (let g = 0; g < 4000 && it.previous(); g++) {
            if (at(it)) break;
            visit(it, false);
            yield;
        }
    }
    return { noEntrance: !any };
}

// ride_ratings_score_close_proximity for each piece origin
function proximityScore(ride, countAll) { return runAll(proximitySteps(ride, countAll)); }

function* proximitySteps(ride, countAll) {
    const sc = new Array(26).fill(0);
    const inc = (i) => { sc[i]++; };
    const isLoop = (t) => t === DATA.types.leftVerticalLoop || t === DATA.types.rightVerticalLoop;
    let reversers = 0;

    const walk = yield* proximityWalk(ride, countAll, (px, py, input) => {
        if (input.trackType === DATA.types.leftReverser || input.trackType === DATA.types.rightReverser) reversers++;
        const pz = input.baseZ;
        const tile = tileAt(px, py);
        if (!tile) return;
        let proxBase = 0;
        for (const e of tile.elements) {
            if (e.isGhost) continue;
            if (e.type === 'surface') {
                proxBase = e.baseHeight;
                if (e.baseZ === pz) inc(PX.SURFACE_TOUCH);
                let w = e.waterHeight || 0;
                if (w !== 0 && w <= pz) {
                    inc(PX.WATER_OVER);
                    if (w === pz) inc(PX.WATER_TOUCH);
                    w += 16;
                    if (w === pz) inc(PX.WATER_LOW);
                    w += 112;
                    if (w <= pz) inc(PX.WATER_HIGH);
                }
            } else if (e.type === 'footpath') {
                if (!e.isQueue) {
                    if (e.clearanceZ === input.baseZ) inc(PX.PATH_TOUCH_ABOVE);
                    if (e.baseZ === input.clearanceZ) inc(PX.PATH_TOUCH_UNDER);
                } else {
                    if (e.clearanceZ <= input.baseZ) inc(PX.QUEUE_PATH_OVER);
                    if (e.clearanceZ === input.baseZ) inc(PX.QUEUE_PATH_TOUCH_ABOVE);
                    if (e.baseZ === input.clearanceZ) inc(PX.QUEUE_PATH_TOUCH_UNDER);
                }
            } else if (e.type === 'track') {
                if (isLoop(e.trackType) && (e.sequence === 3 || e.sequence === 6)) {
                    if (e.baseHeight - input.clearanceHeight <= 10) inc(PX.THROUGH_VERTICAL_LOOP);
                }
                if (e.ride !== input.ride) {
                    inc(PX.FOREIGN_TRACK_ABOVE_OR_BELOW);
                    if (e.clearanceZ === input.baseZ) inc(PX.FOREIGN_TRACK_TOUCH_ABOVE);
                    if (e.clearanceHeight + 2 <= input.baseHeight && e.clearanceHeight + 10 >= input.baseHeight) inc(PX.FOREIGN_TRACK_CLOSE_ABOVE);
                    if (input.clearanceHeight === e.baseHeight) inc(PX.FOREIGN_TRACK_TOUCH_ABOVE);
                    if (input.clearanceHeight + 2 === e.baseHeight && ((input.clearanceHeight + 10) & 0xFF) >= e.baseHeight) inc(PX.FOREIGN_TRACK_CLOSE_ABOVE);
                } else {
                    const isStation = isStationPiece(e.trackType);
                    if (e.clearanceHeight === input.baseHeight) { inc(PX.OWN_TRACK_TOUCH_ABOVE); if (isStation) inc(PX.OWN_STATION_TOUCH_ABOVE); }
                    if (e.clearanceHeight + 2 <= input.baseHeight && e.clearanceHeight + 10 >= input.baseHeight) {
                        inc(PX.OWN_TRACK_CLOSE_ABOVE); if (isStation) inc(PX.OWN_STATION_CLOSE_ABOVE);
                    }
                    if (input.clearanceZ === e.baseZ) { inc(PX.OWN_TRACK_TOUCH_ABOVE); if (isStation) inc(PX.OWN_STATION_TOUCH_ABOVE); }
                    if (input.clearanceHeight + 2 <= e.baseHeight && input.clearanceHeight + 10 >= e.baseHeight) {
                        inc(PX.OWN_TRACK_CLOSE_ABOVE); if (isStation) inc(PX.OWN_STATION_CLOSE_ABOVE);
                    }
                }
            }
        }
        // sideways neighbours
        const dir = input.direction & 3;
        for (const d of [(dir + 1) & 3, (dir + 3) & 3]) {
            const nt = tileAt(px + DIR_DELTA[d][0], py + DIR_DELTA[d][1]);
            if (!nt) continue;
            for (const e of nt.elements) {
                if (e.isGhost) continue;
                if (e.type === 'surface') {
                    if (proxBase <= input.baseHeight && input.clearanceHeight <= e.baseHeight) inc(PX.SURFACE_SIDE_CLOSE);
                } else if (e.type === 'footpath') {
                    if (Math.abs(input.baseZ - e.baseZ) <= 16) inc(PX.PATH_SIDE_CLOSE);
                } else if (e.type === 'track') {
                    if (input.ride !== e.ride && Math.abs(input.baseZ - e.baseZ) <= 16) inc(PX.FOREIGN_TRACK_SIDE_CLOSE);
                } else if (e.type === 'small_scenery' || e.type === 'large_scenery') {
                    if (e.baseZ < input.clearanceZ) {
                        if (input.baseZ > e.clearanceZ) inc(PX.SCENERY_SIDE_ABOVE); else inc(PX.SCENERY_SIDE_BELOW);
                    }
                }
            }
        }
        // vertical loops
        if (isLoop(input.trackType)) {
            const loopHelper = (x, y) => {
                const t = tileAt(x, y);
                if (!t) return;
                for (const e of t.elements) {
                    if (e.isGhost) continue;
                    const zd = e.baseHeight - input.baseHeight;
                    if (e.type === 'footpath') {
                        if (zd >= 0 && zd <= 16) inc(PX.PATH_THROUGH_VERTICAL_LOOP);
                    } else if (e.type === 'track') {
                        if (((e.direction ^ input.direction) & 1) !== 0 && zd >= 0 && zd <= 16) {
                            inc(PX.TRACK_THROUGH_VERTICAL_LOOP);
                            if (isLoop(e.trackType)) inc(PX.INTERSECTING_VERTICAL_LOOP);
                        }
                    }
                }
            };
            loopHelper(px, py);
            loopHelper(px + DIR_DELTA[dir][0], py + DIR_DELTA[dir][1]);
        }
    });
    const h1 = (x, max, mul) => (Math.min(x, max) * mul) >> 16;
    const h2 = (x, add, max, mul) => { let r = x; if (r !== 0) r += add; return (Math.min(r, max) * mul) >> 16; };
    const h3 = (x, v) => (x === 0 ? 0 : v);
    let r = 0;
    r += h1(sc[PX.WATER_OVER], 60, 0x00AAAA);
    r += h1(sc[PX.WATER_TOUCH], 22, 0x0245D1);
    r += h1(sc[PX.WATER_LOW], 10, 0x020000);
    r += h1(sc[PX.WATER_HIGH], 40, 0x00A000);
    r += h1(sc[PX.SURFACE_TOUCH], 70, 0x01B6DB);
    r += h1(sc[PX.QUEUE_PATH_OVER] + 8, 12, 0x064000);
    r += h3(sc[PX.QUEUE_PATH_TOUCH_ABOVE], 40);
    r += h3(sc[PX.QUEUE_PATH_TOUCH_UNDER], 45);
    r += h2(sc[PX.PATH_TOUCH_ABOVE], 10, 20, 0x03C000);
    r += h2(sc[PX.PATH_TOUCH_UNDER], 10, 20, 0x044000);
    r += h2(sc[PX.OWN_TRACK_TOUCH_ABOVE], 10, 15, 0x035555);
    r += h1(sc[PX.OWN_TRACK_CLOSE_ABOVE], 5, 0x060000);
    r += h2(sc[PX.FOREIGN_TRACK_ABOVE_OR_BELOW], 10, 15, 0x02AAAA);
    r += h2(sc[PX.FOREIGN_TRACK_TOUCH_ABOVE], 10, 15, 0x04AAAA);
    r += h1(sc[PX.FOREIGN_TRACK_CLOSE_ABOVE], 5, 0x090000);
    r += h1(sc[PX.SCENERY_SIDE_BELOW], 35, 0x016DB6);
    r += h1(sc[PX.SCENERY_SIDE_ABOVE], 35, 0x00DB6D);
    r += h3(sc[PX.OWN_STATION_TOUCH_ABOVE], 55);
    r += h3(sc[PX.OWN_STATION_CLOSE_ABOVE], 25);
    r += h2(sc[PX.TRACK_THROUGH_VERTICAL_LOOP], 4, 6, 0x140000);
    r += h2(sc[PX.PATH_THROUGH_VERTICAL_LOOP], 4, 6, 0x0F0000);
    r += h3(sc[PX.INTERSECTING_VERTICAL_LOOP], 100);
    r += h2(sc[PX.THROUGH_VERTICAL_LOOP], 4, 6, 0x0A0000);
    r += h2(sc[PX.PATH_SIDE_CLOSE], 10, 20, 0x01C000);
    r += h2(sc[PX.FOREIGN_TRACK_SIDE_CLOSE], 10, 20, 0x024000);
    r += h2(sc[PX.SURFACE_SIDE_CLOSE], 10, 20, 0x028000);
    return { score: r, noEntrance: walk.noEntrance, scores: sc, reversers };
}

// RideHasAdjacentStation, for rides set to synchronise with adjacent stations
const DEPART_SYNC = 1 << 5;
function isSynchronised(ride) {
    if (!(ride.departFlags & DEPART_SYNC)) return false;
    const platform = (x, y, lo, hi) => {
        const t = tileAt(x, y);
        if (!t) return null;
        for (const e of t.elements) if (e.type === 'track' && isStationPiece(e.trackType) && e.baseZ >= lo && e.baseZ <= hi) return e;
        return null;
    };
    for (const st of ride.stations || []) {
        if (!st || !st.start) continue;
        const own = platform(st.start.x, st.start.y, st.start.z, st.start.z);
        if (!own) continue;
        for (const turn of [1, 3]) {
            const d = DIR_DELTA[(own.direction + turn) & 3];
            let found = false;
            for (let i = 1; i <= 6; i++) {
                const e = platform(st.start.x + d[0] * i, st.start.y + d[1] * i, st.start.z - 16, st.start.z + 16);
                const other = e ? map.getRide(e.ride) : null;
                if (other && (other.departFlags & DEPART_SYNC)) found = true;
            }
            if (found) return true;
        }
    }
    return false;
}

const LAUNCH_MODES = ['poweredLaunch', 'poweredLaunchPassthrough', 'poweredLaunchBlockSectioned', 'limPoweredLaunch', 'upwardLaunch'];
const isLaunched = (ride) => LAUNCH_MODES.some((k) => DATA.modes[k] === ride.mode);
// what the game sets on a newly built ride
const defaultLaunch = (rtd) => Math.floor((rtd.opMin * 3 + rtd.opMax) / 4);

// Full prediction for one ride
function predict(rideId, settings) { return runAll(predictSteps(rideId, settings)); }

function* predictSteps(rideId, settings) {
    const ride = map.getRide(rideId);
    if (!ride) return { error: 'Ride not found.' };
    const rtd = DATA.rtd[ride.type];
    if (!rtd) return { error: 'This ride type is not a coaster with ratings the plugin knows.' };
    const track = yield* readTrackSteps(ride, rtd);
    if (track.error) return { error: track.error, ride };
    const train = readTrain(ride, settings.numCars || 0);
    if (train.cars.length === 0) return { error: 'No vehicle data for this ride.', ride };

    const objFlags = Number(ride.object.flags);
    const sheltered = makeShelterCheck();
    // The game doesn't measure the stretch after a station with no entrance. Entrances are often
    // placed last, so until the circuit is closed (or while there are none) count everything.
    let numStations = 0;
    const missing = [];
    (ride.stations || []).forEach((s, i) => {
        if (!s || !s.start) return;
        numStations++;
        if (!s.entrance) missing.push(i);
    });
    // A ride that has already been tested on open track (a shuttle or lift) is finished, not half built.
    const tested = bit(ride.flags, DATA.rideFlags.tested);
    const countAll = missing.length === numStations || (!track.complete && !tested);
    const steps = yield* flattenPath(track.pieces);
    const run = (launchSpeed) => simulateSteps({
        steps,
        pieces: track.pieces, startPiece: track.startPiece, cars: train.cars, rtd,
        mode: ride.mode, liftSpeed: ride.liftHillSpeed, launchSpeed,
        complete: track.complete, numStations, sheltered,
        stationHasEntrance: (i) => countAll || missing.indexOf(i) < 0,
        waterChannel: bit(objFlags, DATA.entryFlags.coveredTrackIsWaterChannel),
    });

    // The plugin API doesn't give the launch speed. Use the one the user set, else the one that
    // best explains the top speed and length of the last real test, else the game's default.
    let launch = settings.launchSpeed || 0, launchFrom = 'set';
    let m = null;
    if (!isLaunched(ride)) {
        launch = 0;
    } else if (!launch) {
        launch = defaultLaunch(rtd);
        launchFrom = 'default';
        if (bit(ride.flags, DATA.rideFlags.tested) && ride.maxSpeed > 0) {
            let best = Infinity;
            for (let v = rtd.opMin; v <= rtd.opMax; v++) {
                const t = yield* run(v);
                if (t.error) break;
                const err = Math.abs(((t.maxSpeed * 9) >> 18) - ride.maxSpeed) + Math.abs((t.segmentLength >> 16) - ride.rideLength) / 10
                    + Math.abs(t.segmentTime - ride.rideTime) / 2;
                if (err < best) { best = err; launch = v; m = t; }
            }
            launchFrom = 'fitted';
        }
    }
    if (!m) m = yield* run(launch);
    if (m.error) return { error: m.error, ride };
    const st = finishStats(m);
    const prox = yield* proximitySteps(ride, countAll);
    st.proximityScore = prox.score;
    st.reversers = prox.reversers;
    st.sceneryScore = sceneryScore(ride);
    const covered = bit(objFlags, DATA.entryFlags.isACoveredRide);
    const ratings = calcRatings(rtd, st, {
        numCars: train.cars.length,
        reversed: bit(ride.flags, DATA.rideFlags.reversedTrains),
        mode: ride.mode,
        synchronised: isSynchronised(ride),
        entry: {
            e: ride.object.excitementMultiplier, i: ride.object.intensityMultiplier, n: ride.object.nauseaMultiplier,
            limitAir: bit(objFlags, DATA.entryFlags.limitAirTimeBonus),
            covered,
        },
    });
    return { ride, rtd, track, train, m, st, ratings, prox, launch, launchFrom, numStations, missing };
}
