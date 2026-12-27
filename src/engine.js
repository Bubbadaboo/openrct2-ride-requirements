// ---------------------------------------------------------------------------
// Ride Requirements: prediction engine
//
// Ports of OpenRCT2 0.5.8 logic (GPL-3.0, (c) OpenRCT2 developers):
//   Vehicle.TrackMotion.cpp  train physics
//   Vehicle.Station.cpp      departing / travelling / arriving behaviour
//   Vehicle.cpp              UpdateMeasurements, GetGForces
//   RideRatings.cpp          ratings modifiers, requirements, penalties
// All arithmetic follows the game's 32-bit integer math.
// ---------------------------------------------------------------------------

const SUB_MIN = 0x368A;                 // remaining_distance threshold
const MPH = 29127;                      // internal velocity per displayed mph
const LIFT_UNIT = 31079;                // liftHillSpeed unit
const CREEP_SPEED = 131940;
const CREEP_ACC = 3298;
const LIFT_ACC = 15539;

const F_UP = 1, F_DOWN = 2, F_TL = 4, F_TR = 8, F_TB = 16, F_TS = 32, F_INV = 64, F_HELIX = 128, F_ORIGIN = 256;

// --- integer helpers (C semantics) -----------------------------------------
const i32 = (v) => v | 0;
const idiv = (a, b) => (b === 0 ? 0 : Math.trunc(a / b));
const i16 = (v) => ((v & 0xFFFF) << 16) >> 16;               // store into int16_t
const mulShr = (a, b, s) => Math.floor((a * b) / Math.pow(2, s)); // (a*b)>>s without 32-bit overflow
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// --- table lookups ------------------------------------------------------------
function ted(type) {
    return DATA.ted[type] || DATA.ted[0];
}
function factor(f, progress) {
    if (typeof f === 'number') return f;
    return f[Math.min(progress, f.length - 1)] | 0;
}
function pitchAccel(p) {
    return DATA.pitchAccel[p] || 0;
}
function transDist(dx, dy, dz) {
    return DATA.trans[(dx !== 0 ? 1 : 0) | (dy !== 0 ? 2 : 0) | (dz !== 0 ? 4 : 0)];
}

// GetGForces: head car pitch/roll and the piece's curvature factors
function gForces(pitch, roll, trackType, progress, velocity) {
    const px = DATA.pitchVecX[pitch] !== undefined ? DATA.pitchVecX[pitch] : DATA.pitchVecX[0];
    let vert = Math.floor((0x280000 * px) / 4294967296);
    const rh = DATA.rollH[roll] !== undefined ? DATA.rollH[roll] : DATA.rollH[0];
    vert = Math.floor((vert * rh) / 4294967296);
    const t = ted(trackType);
    const vf = factor(t.v, progress);
    const lf = factor(t.l, progress);
    let lat = 0;
    const av = Math.abs(velocity);
    if (vf !== 0) vert += idiv(av * 98, vf);
    if (lf !== 0) lat += idiv(av * 98, lf);
    vert = (vert * 10) >> 16;
    lat = (lat * 10) >> 16;
    return { vert: i16(vert), lat: i16(lat) };
}

function accelDecrease2(velocity, mass) {
    let d = velocity >> 8;
    d = d * d;
    if (velocity < 0) d = -d;
    d = d >> 4;
    return mass !== 0 ? idiv(d, mass) : d;
}

// ---------------------------------------------------------------------------
// Path: every subposition the train will pass, in order, from the station
// ---------------------------------------------------------------------------
// pieces: [{ type, x, y, z, dz, dir, chain, cable, speed, station, subs:[{x,y,z,pitch,roll}] }]
// subs are relative to x, y, dz (dz includes the ride's vehicle z offset).
// Long jobs are generators: they yield often, so the window can spread one over many frames.
function runAll(gen) {
    for (;;) { const r = gen.next(); if (r.done) return r.value; }
}

function* flattenPath(pieces) {
    const steps = [];
    let prev = null;
    for (let pi = 0; pi < pieces.length; pi++) {
        const p = pieces[pi];
        for (let k = 0; k < p.subs.length; k++) {
            const q = p.subs[k];
            const x = p.x + q.x, y = p.y + q.y, z = p.dz + q.z;
            steps.push({ pi, prog: k, x, y, z, pitch: q.pitch, roll: q.roll, pa: pitchAccel(q.pitch),
                d: prev ? transDist(x - prev.x, y - prev.y, z - prev.z) : 0 });
            prev = steps[steps.length - 1];
        }
        if ((pi & 3) === 3) yield;
    }
    return steps;
}

// ---------------------------------------------------------------------------
// Simulation of one test run
// ---------------------------------------------------------------------------
// opts: {
//   pieces, startPiece (index of the endStation piece the train leaves from),
//   cars: [{ mass, spacing, powered, lift, water, poweredAcc, poweredMax, unrestricted }],
//   rtd, mode, liftSpeed, launchSpeed, complete (circuit closed), numStations,
//   stationHasEntrance(index), waterChannel, sheltered(x,y,z)
// }
const BLOCK_BASE = 0x20364;             // kBlockBrakeBaseSpeed
const BLOCK_OFFSET = 0x364;             // kBlockBrakeSpeedOffset
const CABLE_SPEED = 439800, CABLE_ACC = 4398;

function simulate(opts) { return runAll(simulateSteps(opts)); }

function* simulateSteps(opts) {
    const rtd = opts.rtd;
    const pieces = opts.pieces;
    const steps = opts.steps || (yield* flattenPath(pieces));
    const modes = DATA.modes;
    const T = DATA.types;
    const lsmFlat = rtd.lsm;
    const reverseIncline = opts.mode === modes.reverseInclineLaunchedShuttle;

    // Speed for a brake: open block brakes further on raise the limit of the brakes before them
    const brakeSpeedAt = (pi) => {
        const own = pieces[pi].speed || 0;
        if (!ted(pieces[pi].type).brakes) return own;
        for (let k = pi; k < pieces.length && k < pi + 256; k++) {
            const t = ted(pieces[k].type);
            if (t.block) return Math.max(own, pieces[k].speed || 0);
            if (!t.brakes) break;
        }
        return own;
    };
    for (let k = 0; k < pieces.length; k++) {
        const p = pieces[k], t = ted(p.type);
        p.t = t;
        p.limit = brakeSpeedAt(k);
        // plain pieces only add gravity, so the inner loop can skip every special case
        p.plain = !(t.brakes || t.booster || (p.type === T.flat && lsmFlat) || p.type === T.poweredLift
            || p.type === T.brakeForDrop || p.type === T.heartLineTransferUp || p.type === T.heartLineTransferDown);
    }

    // Head starts on the endStation piece at the stop point (progress 17/18)
    let headStep = -1;
    for (let i = 0; i < steps.length; i++) {
        if (steps[i].pi === opts.startPiece && steps[i].prog >= 18) { headStep = i; break; }
    }
    if (headStep < 0) return { error: 'no station' };

    // Cars are placed behind the head by half spacing each side
    const cars = [];
    let back = 0;
    for (let c = 0; c < opts.cars.length; c++) {
        const ce = opts.cars[c];
        const half = ce.spacing >> 1;
        back += c === 0 ? 0 : half;
        // walk backwards along the path by `back` distance
        let idx = headStep, left = back;
        while (left > 0 && idx > 0) { left -= steps[idx].d; idx--; }
        cars.push({
            step: idx, rem: 0, acc: 0, moved: 1,
            pitch: steps[idx].pitch, roll: steps[idx].roll,
            mass: ce.mass, onLift: !!pieces[steps[idx].pi].chain,
        });
        back += half;
    }
    const totalMass = cars.reduce((a, c) => a + c.mass, 0);
    const head = cars[0];
    const tail = cars[cars.length - 1];
    const ce0 = opts.cars[0];

    // Ride measurement state (Ride fields used by UpdateMeasurements)
    const m = {
        maxSpeed: 0, averageSpeed: 0, avgTimeout: 0, segmentTime: 0, segmentLength: 0, firstLength: 0,
        prevVertG: 100, prevLatG: 0, maxPosG: 100, maxNegG: 100, maxLatG: 0, airTime: 0,
        curPiece: -1, flags: 0, turnDefault: 0, turnBanked: 0, turnSloped: 0,
        numDrops: 0, highestDrop: 0, startDrop: 0, numInversions: 0, numHelices: 0,
        shelteredLength: 0, numSheltered: 0, shelteredBits: 0, sheltered: false,
        poweredLifts: 0, poweredLiftFlag: false, stall: null, endReason: null,
        splash: false,
    };
    // testing flags
    const TF_TL = 1, TF_TR = 2, TF_TB = 4, TF_TS = 8, TF_DD = 16, TF_DU = 32;

    let velocity = 0, acceleration = 0;
    let state = 'departing', sub = 1;
    let vRem = 0, holding = false, holdTicks = 0;       // brakeForDrop holds the train for 90 ticks
    let station = pieces[opts.startPiece].station, measured = true, segment = 0;
    let completedLap = false;
    const maxTicks = 40 * 60 * 10; // 10 game minutes

    const isLaunchMode = [modes.poweredLaunch, modes.poweredLaunchPassthrough, modes.poweredLaunchBlockSectioned,
        modes.limPoweredLaunch, modes.upwardLaunch].indexOf(opts.mode) >= 0;

    function turnInc(kind, elems) {
        // IncrementTurnCount{1,2,3,4Plus}Elements
        const key = kind === 0 ? 'turnDefault' : kind === 1 ? 'turnBanked' : 'turnSloped';
        const masks = [[0x1F, 1], [0xE0, 0x20], [0x700, 0x100], [0xF800, 0x800]];
        let e = elems;
        if (e === 3 && kind !== 2) e = 2;
        const [mask, inc] = masks[e];
        let v = (m[key] & mask) + inc;
        if (v > mask) v = mask;
        m[key] = (m[key] & ~mask) | v;
    }

    function measure() {
        const st = steps[head.step];
        if (!measured) { m.curPiece = st.pi; return; }  // segment left from a station with no entrance
        const absV = Math.abs(velocity);
        m.avgTimeout++;
        if (m.avgTimeout >= 32) m.avgTimeout = 0;
        if (absV > m.maxSpeed) m.maxSpeed = absV;
        if (m.avgTimeout === 0 && absV > 0) {
            m.averageSpeed = Math.min(m.averageSpeed + absV, 0x7FFFFFFF);
            m.segmentTime++;
        }
        const dist = Math.abs(((velocity + acceleration) >> 10) * 42);
        m.segmentLength = Math.min(m.segmentLength + dist, 0x7FFFFFFF);

        if (rtd.gforces) {
            const g = gForces(head.pitch, head.roll, pieces[st.pi].type, st.prog, velocity);
            let vg = idiv(g.vert + m.prevVertG, 2);
            let lg = idiv(g.lat + m.prevLatG, 2);
            vg = i16(vg); lg = i16(lg);
            m.prevVertG = vg; m.prevLatG = lg;
            if (vg <= 0) m.airTime++;
            if (vg > m.maxPosG) m.maxPosG = vg;
            if (vg < m.maxNegG) m.maxNegG = vg;
            lg = Math.abs(lg);
            if (lg > m.maxLatG) m.maxLatG = lg;
        }

        // per piece logic, once per new track piece
        if (st.pi !== m.curPiece) {
            m.curPiece = st.pi;
            const piece = pieces[st.pi];
            const t = ted(piece.type);
            if (piece.type === DATA.types.poweredLift || head.onLift) {
                if (!m.poweredLiftFlag) { m.poweredLiftFlag = true; m.poweredLifts++; }
            } else {
                m.poweredLiftFlag = false;
            }
            if (t.f & F_INV && m.numInversions < 255) m.numInversions++;
            if (rtd.name === 'water_coaster') {
                if (piece.type >= T.flatCovered && piece.type <= T.rightQuarterTurn3TilesCovered) m.splash = true;
            } else if (piece.type === T.waterSplash && velocity >= 11 * MPH) {
                m.splash = true;
            }

            const tf = m.flags;
            if ((tf & TF_TL) && (t.f & F_TL)) {
                m.turnDefault += 0x800;
            } else if ((tf & TF_TR) && (t.f & F_TR)) {
                m.turnDefault += 0x800;
            } else if ((tf & TF_TR) || (tf & TF_TL)) {
                m.flags &= ~(TF_TL | TF_TR | TF_TB | TF_TS);
                let kind = 1;
                if (!(tf & TF_TB)) {
                    kind = 2;
                    if (!(tf & TF_TS)) kind = 0;
                }
                const n = (m.turnDefault & 0xFFFF) >> 11;
                turnInc(kind, n >= 3 ? 3 : n);
            } else {
                if (t.f & F_TL) {
                    m.flags |= TF_TL;
                    m.turnDefault &= ~0xF800;
                    if (t.f & F_TB) m.flags |= TF_TB;
                    if (t.f & F_TS) m.flags |= TF_TS;
                }
                if (t.f & F_TR) {
                    m.flags |= TF_TR;
                    m.turnDefault &= ~0xF800;
                    if (t.f & F_TB) m.flags |= TF_TB;
                    if (t.f & F_TS) m.flags |= TF_TS;
                }
            }
            m.turnDefault &= 0xFFFF;

            // drops (note: game uses a local copy of the flags here)
            let local = m.flags;
            const zUnits = Math.floor(st.z / 8);
            if (local & TF_DD) {
                if (velocity < 0 || !(t.f & F_DOWN)) {
                    m.flags &= ~TF_DD;
                    let cz = i16(zUnits - m.startDrop);
                    if (cz < 0) { cz = -cz; if (cz > m.highestDrop) m.highestDrop = cz & 0xFF; }
                }
            } else if ((t.f & F_DOWN) && velocity >= 0) {
                m.flags &= ~TF_DU;
                m.flags |= TF_DD;
                if (m.numDrops < 63) m.numDrops++;
                m.startDrop = zUnits;
                local &= ~TF_DU;
            }
            if (local & TF_DU) {
                if (velocity > 0 || !(t.f & F_UP)) {
                    m.flags &= ~TF_DU;
                    let cz = i16(zUnits - m.startDrop);
                    if (cz < 0) { cz = -cz; if (cz > m.highestDrop) m.highestDrop = cz & 0xFF; }
                }
            } else if ((t.f & F_UP) && velocity <= 0) {
                m.flags &= ~TF_DD;
                m.flags |= TF_DU;
                if (m.numDrops < 63) m.numDrops++;
                m.startDrop = zUnits;
            }
            if ((t.f & F_HELIX) && m.numHelices < 31) m.numHelices++;
        }

        // sheltered sections
        if (opts.sheltered) {
            const sh = opts.sheltered(st.x, st.y, st.z);
            if (!sh) {
                m.sheltered = false;
            } else {
                if (!m.sheltered) {
                    m.sheltered = true;
                    if ((m.numSheltered & 0x1F) !== 0x1F) m.numSheltered++;
                    if (head.pitch !== 0) m.shelteredBits |= 0x40;   // rotating while sheltered
                    if (head.roll !== 0) m.shelteredBits |= 0x80;    // banking while sheltered
                }
                const d = ((velocity + acceleration) >> 10) * 42;
                if (d >= 0) m.shelteredLength = Math.min(m.shelteredLength + d, 0x7FFFFFFF);
            }
        }
    }

    // updateTrackMotionCar. Returns true if the car hit the end of the built track.
    function moveCar(car, isHead, isTail, out) {
        let hitEnd = false;
        car.acc = steps[car.step].pa;
        car.moved = 1;
        car.rem += vRem;
        for (let guard = 0; guard < 2000; guard++) {
            if (car.rem < 0) {
                // trackMotionBackwards
                let blocked = false;
                for (;;) {
                    const pi = steps[car.step].pi, piece = pieces[pi];
                    if (piece.type === T.flat && lsmFlat && velocity < -524288) car.acc = Math.abs(velocity) * 2;
                    if (piece.t.brakes && -(piece.limit * 65536) > velocity) car.acc = velocity * -16;
                    if (car.step === 0) { blocked = true; break; }
                    const d = steps[car.step].d;
                    car.step--;
                    const ns = steps[car.step];
                    if (ns.pi !== pi) {
                        const np = pieces[ns.pi];
                        if (np.chain) {
                            if (velocity < 0) {
                                if (isTail && !(ted(np.type).f & F_DOWN)) out.liftBack = true;
                                car.onLift = true;
                            }
                        } else if (car.onLift) {
                            car.onLift = false;
                            if (isTail && velocity < 0) out.liftBack = out.leftLiftBack = true;
                        }
                        if (isHead && holding && holdTicks <= 0) holding = false;
                    }
                    car.rem += d;
                    car.pitch = ns.pitch;
                    car.roll = ns.roll;
                    if (car.rem >= 0) break;
                    car.acc += ns.pa;
                    car.moved++;
                }
                if (!blocked) break;
                hitEnd = true;
                vRem -= car.rem - SUB_MIN;
                car.rem = SUB_MIN - 1;          // stay put at the end of the track
                break;
            }
            if (car.rem < SUB_MIN) break;
            // trackMotionForwards
            let blocked = false;
            for (;;) {
                const cs = steps[car.step], pi = cs.pi, prog = cs.prog, piece = pieces[pi], t = piece.t;
                if (piece.plain) {
                    // nothing but gravity
                } else if (piece.type === T.heartLineTransferUp || piece.type === T.heartLineTransferDown) {
                    if (velocity >= 0x40000) car.acc = -velocity * 8;
                    else if (velocity < 0x20000) car.acc = 0x50000;
                } else if (t.brakes) {
                    if (piece.limit * 65536 < velocity) car.acc = -velocity * 16;
                } else if (t.booster) {
                    const bs = idiv((piece.speed || 0) * rtd.boosterFactor, 2) * 65536;
                    if (bs > velocity) car.acc = rtd.boosterAcc * 65536;
                }
                if (!piece.plain && ((piece.type === T.flat && lsmFlat) || piece.type === T.poweredLift)) {
                    car.acc = rtd.poweredLiftAcc * 65536;
                }
                if (piece.type === T.brakeForDrop && isHead && !holding && prog >= 8) {
                    car.acc = -velocity * 16;
                    if (prog >= 24) { holding = true; holdTicks = 90; }
                }
                const next = car.step + 1;
                if (next >= steps.length) { blocked = true; break; }
                car.step = next;
                const ns = steps[next];
                if (ns.pi !== pi) {
                    const np = pieces[ns.pi];
                    car.onLift = !!np.chain;
                    if (isHead) {
                        if (piece.type === T.cableLiftHill) out.offCable = true;
                        if (holding && holdTicks <= 0) holding = false;
                        if ((np.type === T.leftReverser || np.type === T.rightReverser) && velocity <= 3 * MPH) velocity = 0;
                    }
                }
                car.rem -= ns.d;
                car.pitch = ns.pitch;
                car.roll = ns.roll;
                if (car.rem < SUB_MIN) break;
                car.acc += ns.pa;
                car.moved++;
            }
            if (blocked) {
                hitEnd = true;
                vRem -= car.rem + 1;
                car.rem = 0;
            }
            break;
        }
        car.acc = idiv(car.acc, car.moved);
        return hitEnd;
    }

    // handleBlockBrake, with every block ahead clear
    function blockBrake() {
        const hs = steps[head.step], piece = pieces[hs.pi];
        if (!ted(piece.type).block) return;
        const next = pieces[hs.pi + 1];
        if (next && next.cable) {
            if (state === 'cable') return;
            if (velocity > BLOCK_BASE) { velocity -= velocity >> 3; acceleration = 0; }
            else if (hs.prog <= 18) { velocity = BLOCK_BASE; acceleration = 0; }
            if (velocity > 0 && hs.prog >= 18) { velocity = 0; acceleration = 0; state = 'cable'; sub = 0; }
            return;
        }
        if (velocity < 0) return;
        if (velocity <= BLOCK_BASE) {
            velocity = BLOCK_BASE; acceleration = 0;
        } else if (velocity > (piece.speed || 0) * 65536 + BLOCK_OFFSET) {
            velocity -= velocity >> 4; acceleration = 0;
        }
    }

    // updateTrackMotionTrain
    function trainMotion() {
        blockBrake();
        let nv = i32(velocity + acceleration);
        if (holding && holdTicks > 0) { nv = 0; acceleration = 0; holdTicks--; }
        velocity = nv;
        vRem = (velocity >> 10) * 42;
        const out = { end: false, anyOrigin: false, station: null, atStation: false, onLift: false,
            liftBack: false, leftLiftBack: false, offCable: false };
        const n = cars.length, rev = velocity < 0;
        for (let k = 0; k < n; k++) {
            const c = rev ? n - 1 - k : k;
            const car = cars[c];
            if (moveCar(car, c === 0, c === n - 1, out)) out.end = true;
            const st = steps[car.step];
            const piece = pieces[st.pi];
            if (piece.t.f & F_ORIGIN) {
                out.anyOrigin = true;
                if (out.station === null) out.station = piece.station;
                if (c === 0 && piece.type === T.endStation && (velocity < 0 ? st.prog <= 22 : st.prog > 17)) out.atStation = true;
            }
            if (car.onLift) out.onLift = true;
        }
        let total = 0;
        for (const car of cars) total += car.acc;
        let a = idiv(total, cars.length) * 21;
        if (a < 0) a += 511;
        a = a >> 9;
        a -= idiv(velocity, 4096);
        a -= accelDecrease2(velocity, totalMass);
        if (ce0.powered) {
            a = poweredAcc(a);
        } else if (a <= 0 && a >= -500 && velocity <= 14563 && velocity >= 0) {
            a += 400;
        }
        const hs = steps[head.step], ht = pieces[hs.pi].type;
        if (ht === T.waterSplash && hs.prog >= 48 && hs.prog <= 128) a -= velocity >> 6;
        if (opts.waterChannel && ted(ht).covered && velocity > 2 * MPH) a -= velocity >> 6;
        acceleration = a;
        return out;
    }

    function poweredAcc(cur) {
        let speed = ce0.poweredMax;
        if (ce0.unrestricted && velocity > speed * 0x4000) {
            if (cur <= 0 && cur >= -500 && velocity <= 14563) return cur + 400;
            return cur;
        }
        const hp = pieces[steps[head.step].pi];
        if (hp.type === T.leftQuarterTurn1Tile || hp.type === T.rightQuarterTurn1Tile) speed -= speed >> 2;
        let pa = (speed << 14) - velocity;
        pa = pa * (ce0.poweredAcc << 1);
        const q = (speed * totalMass) >> 2;
        if (q !== 0) pa = idiv(pa, q);
        if (ce0.lift) pa *= 4;
        if (ce0.water) {
            if (pa < 0) pa >>= 4;
            if (head.pitch !== 0) return cur + Math.max(pa, 0);
        }
        if (Math.abs(velocity) <= MPH) return pa;
        return cur + pa;
    }

    // chain lift: the train is pulled at the lift speed
    function lift(r) {
        if (!r.onLift) return;
        if (reverseIncline) {
            if (!completedLap && (state === 'departing' || sub === 0) && velocity >= -opts.liftSpeed * LIFT_UNIT) acceleration = -LIFT_ACC;
        } else if (velocity <= opts.liftSpeed * LIFT_UNIT) {
            acceleration = LIFT_ACC;
        }
    }
    function finishDeparting() {
        state = 'travelling';
        sub = velocity < 0 ? 0 : 1;
        leftStation = true;
    }
    // sub 0 = leaving after loading (counts as a new test segment), 1 = passing through
    function depart() {
        state = 'departing';
        const np = pieces[steps[head.step].pi + 1];
        if (np && np.cable) { state = 'cable'; sub = 0; }
    }

    const canReverse = reverseIncline || opts.mode === modes.shuttle || opts.mode === modes.poweredLaunch
        || opts.mode === modes.poweredLaunchPassthrough || opts.mode === modes.limPoweredLaunch || opts.mode === modes.upwardLaunch;
    // modes where the station pushes the train out
    const pushOut = [modes.continuousCircuit, modes.continuousCircuitBlockSectioned, modes.rotatingLift,
        modes.freefallDrop, modes.boatHire, modes.downwardLaunch].indexOf(opts.mode) >= 0;
    let ticks = 0, leftStation = false, stalledTicks = 0, rollback = null;
    measured = opts.stationHasEntrance ? opts.stationHasEntrance(station) : true;
    depart();
    let farthest = head.step, nearest = head.step, progressTick = 0;
    for (; ticks < maxTicks; ticks++) {
        if ((ticks & 15) === 15) yield;
        // Give up on a train that gets nowhere new: quickly if it can't leave the station
        if (head.step > farthest) { farthest = head.step; progressTick = ticks; }
        else if (head.step < nearest) { nearest = head.step; progressTick = ticks; }
        else if (ticks - progressTick > (leftStation ? 4000 : 1000)) {
            m.stall = { step: head.step, piece: steps[head.step].pi };
            m.endReason = 'stall';
            break;
        }
        measure();
        
        let r;

        if (state === 'cable') {
            if (velocity <= CABLE_SPEED) acceleration = CABLE_ACC;
            r = trainMotion();
            leftStation = true;
            if (r.offCable) { state = 'travelling'; sub = 1; }
            else if (r.end) { m.endReason = 'end'; break; }
            continue;
        }

        if (state === 'departing') {
            if (reverseIncline) {
                if (velocity >= -CREEP_SPEED) acceleration = -CREEP_ACC;
            } else if (isLaunchMode) {
                if (opts.launchSpeed * 65536 > velocity) acceleration = opts.launchSpeed << rtd.launchShift;
            } else if (pushOut && !ce0.powered && velocity <= CREEP_SPEED) {
                acceleration = CREEP_ACC;
            }
            r = trainMotion();
            if ((r.end || r.leftLiftBack) && reverseIncline) { velocity = -velocity; finishDeparting(); continue; }
            if (r.end) { m.endReason = 'end'; break; }
            lift(r);
            if (!r.anyOrigin || r.station !== station) finishDeparting();
        } else if (state === 'travelling') {
            r = trainMotion();
            if (state === 'cable') continue;
            if (r.liftBack && reverseIncline && sub === 0) {
                sub = 1; velocity = 0;
            } else if (r.end) {
                if (sub !== 0) { m.endReason = 'end'; break; }
                sub = 1; velocity = 0;
            }
            lift(r);
            if (r.anyOrigin
                && !(reverseIncline && velocity >= 0 && !completedLap)
                && !(opts.mode === modes.poweredLaunchPassthrough && velocity < 0)) {
                state = 'arriving';
                station = r.station;
                sub = velocity < 0 ? 1 : 0;
            }
        } else {
            if (sub === 0) {
                if (velocity <= CREEP_SPEED) {
                    acceleration = CREEP_ACC;
                } else {
                    velocity -= velocity >= 24 * MPH ? idiv(velocity, 8) : idiv(velocity, 16);
                    acceleration = 0;
                }
            } else {
                if (!ce0.powered && velocity >= -CREEP_SPEED) acceleration = -CREEP_ACC;
                if (velocity < -CREEP_SPEED) {
                    if (rtd.multiCircuit && opts.mode !== modes.shuttle && opts.mode !== modes.poweredLaunch) {
                        completedLap = true;
                    } else {
                        velocity -= velocity < -24 * MPH ? idiv(velocity, 8) : idiv(velocity, 16);
                        acceleration = 0;
                    }
                }
            }
            r = trainMotion();
            if (r.atStation || (r.end && r.anyOrigin)) {
                if (sub !== 0 && completedLap) { state = 'departing'; continue; }
                segment++;
                if (m.firstLength === 0 && m.segmentTime > 0) m.firstLength = m.segmentLength;
                const next = steps[head.step].pi + 1;
                if (segment >= (opts.numStations || 1) || next >= pieces.length
                    // an open track ends the run only when a shuttle is back where it started
                    || (!opts.complete && steps[head.step].pi === opts.startPiece)) { m.endReason = 'station'; break; }
                // stop, load and leave for the next test segment
                velocity = 0; acceleration = 0;
                station = pieces[steps[head.step].pi].station;
                measured = opts.stationHasEntrance ? opts.stationHasEntrance(station) : true;
                depart();
            } else if (r.end) { m.endReason = 'end'; break; }
        }

        // Rolling back isn't always a stall: some layouts swing the train back and then launch it on.
        // Remember where it happened, and give up if it gets no further.
        if (velocity < 0 && !canReverse && state !== 'departing' && !rollback) {
            rollback = { step: head.step, piece: steps[head.step].pi, tick: ticks };
        }
        if (rollback) {
            if (head.step > rollback.step + 64) rollback = null;
            else if (ticks - rollback.tick > 4000 || (state === 'arriving' && sub === 1)) {
                m.stall = { step: rollback.step, piece: rollback.piece };
                m.endReason = 'stall';
                break;
            }
        }
        // Stalled for good once it settles somewhere away from the station
        stalledTicks = Math.abs(velocity) < 2000 && !holding ? stalledTicks + 1 : 0;
        if (stalledTicks > 400) {
            m.stall = rollback ? { step: rollback.step, piece: rollback.piece } : { step: head.step, piece: steps[head.step].pi };
            m.endReason = 'stall';
            break;
        }
    }
    if (ticks >= maxTicks) m.endReason = 'timeout';
    m.ticks = ticks;
    m.leftStation = leftStation;
    return m;
}

// ---------------------------------------------------------------------------
// Ratings (RideRatingsCalculate with the measured stats)
// ---------------------------------------------------------------------------
function turnCount(v, n) {
    if (n === 1) return v & 0x1F;
    if (n === 2) return (v & 0xE0) >> 5;
    if (n === 3) return (v & 0x700) >> 8;
    return (v & 0xF800) >> 11;
}

function ratingsAdd(r, e, i, n) {
    r.e = clamp(r.e + e, 0, 32767);
    r.i = clamp(r.i + i, 0, 32767);
    r.n = clamp(r.n + n, 0, 32767);
}

// st: measured stats, ride: { numCars, entry:{e,i,n multipliers, limitAir, covered}, numInversionsOverride? }
function calcRatings(rtd, st, ride) {
    const R = rtd.ratings;
    const r = { e: R.base[0], i: R.base[1], n: R.base[2] };
    const notes = [];            // requirement checks, for display
    const parts = [];            // contributions per game modifier, for the engine test
    // Contributions per stat, for display. Every change to the ratings goes through here, so the
    // rows always add up to the final ratings exactly.
    const effects = {};
    const credit = (name, e, i, n) => {
        const t = effects[name] || (effects[name] = [0, 0, 0]);
        t[0] += e; t[1] += i; t[2] += n;
    };
    // Share one modifier's change between the stats behind it. shares: [[name, e, i, n]] unrounded.
    // The game rounds the sum, so what's left over goes to the biggest share.
    const share = (before, shares) => {
        const d = [r.e - before.e, r.i - before.i, r.n - before.n];
        const out = shares.map((s) => [s[0], 0, 0, 0]);
        for (let k = 0; k < 3; k++) {
            let left = d[k], big = 0;
            shares.forEach((s, j) => {
                const v = Math.round(s[k + 1]);
                out[j][k + 1] = v; left -= v;
                if (Math.abs(s[k + 1]) > Math.abs(shares[big][k + 1])) big = j;
            });
            out[big][k + 1] += left;
        }
        for (const o of out) credit(o[0], o[1], o[2], o[3]);
    };
    const mulMod = (list, mod) => list.map((s) => [s[0], s[1] * mod[2] / 65536, s[2] * mod[3] / 65536, s[3] * mod[4] / 65536]);
    // the parts of the G force, turn and drop bonuses that come from each stat
    const gShares = () => {
        const p = st.maxPosG, g = st.maxNegG, l = st.maxLatG;
        return [['posG', p * 0.08, p * 0.8, p * 0.26],
            ['negG', clamp(g, -250, 0) * -0.24, (g - 100) * -0.8, (g - 100) * -0.2222],
            ['latG', Math.min(150, l) * 0.4, l, l * 0.3333]];
    };
    const turnShares = () => {
        const h = st.numHelices, inv = st.numInversions;
        const he = Math.min(h, 9) * 3.8889, hi = Math.min(h, 11) * 2.2727, hn = clamp(h - 5, 0, 10) * 20;
        const ie = Math.min(inv, 6) * 26.6667, ii = inv * 50, inn = inv * 21.6667;
        const all = turnsSub();
        return [['helices', he, hi, hn], ['inversions', ie, ii, inn],
            ['turns', all.e - he - ie, all.i - hi - ii, all.n - hn - inn]];
    };
    const dropShares = () => {
        const d = st.numDrops, h2 = st.highestDrop * 2;
        return [['drops', Math.min(9, d) * 11.1111, d * 14.1667, d * 10], ['drop', h2 * 0.2441, h2 * 0.4883, h2 * 0.15625]];
    };
    const STAT_OF = { bonusLength: 'length', bonusSynchronisation: 'sync', bonusTrainLength: 'train', bonusMaxSpeed: 'maxSpeed',
        bonusAverageSpeed: 'avgSpeed', bonusDuration: 'time', bonusSheltered: 'sheltered', bonusProximity: 'proximity',
        bonusScenery: 'scenery', bonusReversals: 'reversers', bonusReversedTrains: 'reversedTrains',
        bonusDownwardLaunch: 'launch', penaltyLateralGs: 'latG' };
    credit('base', r.e, r.i, r.n);
    const totalLength = st.segmentLength;
    const totalTime = st.segmentTime;

    // sheltered eighths
    let eighths = 0;
    {
        const lengthEighth = idiv(totalLength, 8);
        let counter = lengthEighth;
        for (let k = 0; k < 7; k++) {
            if (st.shelteredLength >= counter) { counter += lengthEighth; eighths++; }
        }
    }
    const trackSheltered = eighths;

    const gforceSub = () => {
        const res = { e: 0, i: 0, n: 0 };
        res.e += (st.maxPosG * 5242) >> 16;
        res.i += (st.maxPosG * 52428) >> 16;
        res.n += (st.maxPosG * 17039) >> 16;
        const g = st.maxNegG;
        res.e += (clamp(g, -250, 0) * -15728) >> 16;
        res.i += ((g - 100) * -52428) >> 16;
        res.n += ((g - 100) * -14563) >> 16;
        res.e += (Math.min(150, st.maxLatG) * 26214) >> 16;
        res.i += st.maxLatG;
        res.n += (st.maxLatG * 21845) >> 16;
        return { e: i16(res.e), i: i16(res.i), n: i16(res.n) };
    };
    const turnsSub = () => {
        let e = 0, i = 0, n = 0;
        // special elements (helices; water splash etc. ignored)
        const h = st.numHelices;
        e += (Math.min(h, 9) * 254862) >> 16;
        i += (Math.min(h, 11) * 148945) >> 16;
        n += (clamp(h - 5, 0, 10) * 0x140000) >> 16;
        // flat
        const f3 = turnCount(st.turnDefault, 3), f2 = turnCount(st.turnDefault, 2), f1 = turnCount(st.turnDefault, 1);
        e += (f3 * 0x28000) >> 16; e += (f2 * 0x30000) >> 16; e += (f1 * 63421) >> 16;
        i += (f3 * 81920) >> 16; i += (f2 * 49152) >> 16; i += (f1 * 21140) >> 16;
        n += (f3 * 0x50000) >> 16; n += (f2 * 0x32000) >> 16; n += (f1 * 42281) >> 16;
        // banked
        const b3 = turnCount(st.turnBanked, 3), b2 = turnCount(st.turnBanked, 2), b1 = turnCount(st.turnBanked, 1);
        e += (b3 * 0x3C000) >> 16; e += (b2 * 0x3C000) >> 16; e += (b1 * 73992) >> 16;
        i += (b3 * 0x14000) >> 16; i += (b2 * 49152) >> 16; i += (b1 * 21140) >> 16;
        n += (b3 * 0x50000) >> 16; n += (b2 * 0x32000) >> 16; n += (b1 * 48623) >> 16;
        // sloped
        const s4 = turnCount(st.turnSloped, 4), s3 = turnCount(st.turnSloped, 3), s2 = turnCount(st.turnSloped, 2), s1 = turnCount(st.turnSloped, 1);
        e += (Math.min(s4, 4) * 0x78000) >> 16;
        e += (Math.min(s3, 6) * 273066) >> 16;
        e += (Math.min(s2, 6) * 0x3AAAA) >> 16;
        e += (Math.min(s1, 7) * 187245) >> 16;
        n += (Math.min(s4, 8) * 0x78000) >> 16;
        // inversions
        const inv = st.numInversions;
        e += mulShr(Math.min(inv, 6), 0x1AAAAA, 16);
        i += mulShr(inv, 0x320000, 16);
        n += mulShr(inv, 0x15AAAA, 16);
        return { e: i16(e), i: i16(i), n: i16(n) };
    };
    const dropsSub = () => {
        const res = { e: 0, i: 0, n: 0 };
        const d = st.numDrops;
        res.e += (Math.min(9, d) * 728177) >> 16;
        res.i += (d * 928426) >> 16;
        res.n += (d * 655360) >> 16;
        const h2 = st.highestDrop * 2;
        ratingsAdd(res, (h2 * 16000) >> 16, (h2 * 32000) >> 16, (h2 * 10240) >> 16);
        return res;
    };
    const shelteredSub = () => {
        const s = st.shelteredLength >> 16;
        let e = (Math.min(s, 1000) * 9175) >> 16;
        const i = (Math.min(s, 2000) * 0x2666) >> 16;
        let n = (Math.min(s, 1000) * 0x4000) >> 16;
        if (st.shelteredBits & 0x80) { e += 20; n += 15; }
        if (st.shelteredBits & 0x40) { e += 20; n += 15; }
        e += (Math.min(st.numSheltered & 0x1F, 11) * 774516) >> 16;
        return { e: i16(e), i: i16(i), n: i16(n) };
    };
    const scaled = (sub, mod) => [(sub.e * mod[2]) >> 16, (sub.i * mod[3]) >> 16, (sub.n * mod[4]) >> 16];

    const req = (name, ok, have, need, mod, desc) => {
        notes.push({ name, ok, have, need, divisors: [mod[2], mod[3], mod[4]], desc });
        if (!ok) {
            r.e = idiv(r.e, mod[2]);
            r.i = idiv(r.i, mod[3]);
            r.n = idiv(r.n, mod[4]);
        }
    };

    for (const mod of R.mods) {
        const kind = mod[0];
        const before = { e: r.e, i: r.i, n: r.n };
        switch (kind) {
            case 'bonusLength':
                ratingsAdd(r, (Math.min(totalLength >> 16, mod[1]) * mod[2]) >> 16, 0, 0); break;
            case 'bonusSynchronisation':
                if (ride.synchronised) ratingsAdd(r, mod[2], mod[3], mod[4]);
                break;
            case 'bonusReversals': {
                const n = Math.min(st.reversers, mod[1]);
                ratingsAdd(r, n * mod[2], n * mod[3], n * mod[4]);
                break;
            }
            case 'requirementReversals':
                req('Reversers', st.reversers >= mod[1], st.reversers, mod[1], mod, 'count'); break;
            case 'bonusTrainLength':
                ratingsAdd(r, ((ride.numCars - 1) * mod[2]) >> 16, 0, 0); break;
            case 'bonusMaxSpeed': {
                const s = st.maxSpeed >> 16;
                ratingsAdd(r, (s * mod[2]) >> 16, (s * mod[3]) >> 16, (s * mod[4]) >> 16); break;
            }
            case 'bonusAverageSpeed': {
                const s = st.avgSpeed >> 16;
                ratingsAdd(r, (s * mod[2]) >> 16, (s * mod[3]) >> 16, 0); break;
            }
            case 'bonusDuration':
                ratingsAdd(r, (Math.min(totalTime, mod[1]) * mod[2]) >> 16, 0, 0); break;
            case 'bonusGForces': { const v = scaled(gforceSub(), mod); ratingsAdd(r, v[0], v[1], v[2]); break; }
            case 'bonusTurns': { const v = scaled(turnsSub(), mod); ratingsAdd(r, v[0], v[1], v[2]); break; }
            case 'bonusDrops': { const v = scaled(dropsSub(), mod); ratingsAdd(r, v[0], v[1], v[2]); break; }
            case 'bonusSheltered': { const v = scaled(shelteredSub(), mod); ratingsAdd(r, v[0], v[1], v[2]); break; }
            case 'bonusProximity':
                ratingsAdd(r, (st.proximityScore * mod[2]) >> 16, 0, 0); break;
            case 'bonusScenery':
                ratingsAdd(r, (st.sceneryScore * mod[2]) >> 16, 0, 0); break;
            case 'bonusReversedTrains':
                if (ride.reversed) ratingsAdd(r, (r.e * mod[2]) >> 7, (r.i * mod[3]) >> 7, (r.n * mod[4]) >> 7);
                break;
            case 'bonusDownwardLaunch':
                if (ride.mode === DATA.modes.downwardLaunch) ratingsAdd(r, mod[2], mod[3], mod[4]);
                break;
            case 'requirementLength':
                req(st.firstLength < totalLength ? 'To 2nd station' : 'Ride length', st.firstLength >= mod[1], st.firstLength, mod[1], mod, 'length'); break;
            case 'requirementMaxSpeed':
                req('Max speed', st.maxSpeed >= mod[1], st.maxSpeed, mod[1], mod, 'speed'); break;
            case 'requirementLateralGs':
                req('Lateral G', st.maxLatG >= mod[1], st.maxLatG, mod[1], mod, 'g'); break;
            case 'requirementInversions':
                req('Inversions', st.numInversions >= mod[1], st.numInversions, mod[1], mod, 'count'); break;
            case 'requirementUnsheltered':
                req('Unsheltered', trackSheltered < mod[1], trackSheltered, mod[1], mod, 'eighths'); break;
            case 'requirementSplashdown':
                req('Splashdown', !!st.splash, st.splash ? 1 : 0, 1, mod, 'bool'); break;
            case 'penaltyLateralGs': {
                const sub = { e: 0, i: 0, n: 0 };
                if (st.maxLatG > 280) { sub.i = 375; sub.n = 200; }
                if (st.maxLatG > 310) {
                    let e = (st.maxPosG * 5242) >> 16;
                    e += (clamp(st.maxNegG, -250, 0) * -15728) >> 16;
                    e += (Math.min(150, st.maxLatG) * 26214) >> 16;
                    e = idiv(e, 2);
                    sub.e = -e; sub.i = 1225; sub.n = 600;
                }
                const v = scaled(sub, mod); ratingsAdd(r, v[0], v[1], v[2]);
                break;
            }
            default: break;
        }
        // requirements that relax with inversions
        if (st.numInversions === 0 || !R.relax) {
            if (kind === 'requirementDropHeight') req('Drop height', st.highestDrop >= mod[1], st.highestDrop, mod[1], mod, 'height');
            if (kind === 'requirementNumDrops') req('Drops', st.numDrops >= mod[1], st.numDrops, mod[1], mod, 'count');
            if (kind === 'requirementNegativeGs') req('Negative G', st.maxNegG < mod[1], st.maxNegG, mod[1], mod, 'negg');
        } else if (kind === 'requirementDropHeight' || kind === 'requirementNumDrops' || kind === 'requirementNegativeGs') {
            notes.push({ name: kind === 'requirementDropHeight' ? 'Drop height' : kind === 'requirementNumDrops' ? 'Drops' : 'Negative G',
                ok: true, relaxed: true, have: kind === 'requirementDropHeight' ? st.highestDrop : kind === 'requirementNumDrops' ? st.numDrops : st.maxNegG,
                need: mod[1], divisors: [mod[2], mod[3], mod[4]], desc: kind === 'requirementDropHeight' ? 'height' : kind === 'requirementNumDrops' ? 'count' : 'negg' });
        }
        const mark = kind === 'bonusGForces' ? mulMod(gShares(), mod) : kind === 'bonusTurns' ? mulMod(turnShares(), mod)
            : kind === 'bonusDrops' ? mulMod(dropShares(), mod) : null;
        if (mark) share(before, mark);
        else credit(kind.indexOf('requirement') === 0 ? 'missed' : STAT_OF[kind] || 'other', r.e - before.e, r.i - before.i, r.n - before.n);
        parts.push({ kind, de: r.e - before.e, di: r.i - before.i, dn: r.n - before.n });
    }

    // intensity penalty
    let was = { e: r.e, i: r.i, n: r.n };
    const since = (name) => { credit(name, r.e - was.e, r.i - was.i, r.n - was.n); was = { e: r.e, i: r.i, n: r.n }; };
    for (const b of [1000, 1100, 1200, 1320, 1450]) {
        if (r.i >= b) r.e = i16(r.e - idiv(r.e, 4));
    }
    since('tooIntense');
    // ride entry multipliers and airtime
    ratingsAdd(r, (r.e * ride.entry.e) >> 7, (r.i * ride.entry.i) >> 7, (r.n * ride.entry.n) >> 7);
    since('vehicle');
    if (rtd.airtime) {
        let air = st.airTime, em;
        if (ride.entry.limitAir) {
            air = Math.max(0, air - 96);
            em = -idiv(Math.min(air, 200), 8);
        } else {
            em = idiv(Math.min(air, 200), 8);
        }
        ratingsAdd(r, em, 0, idiv(air, 16));
    }
    since('air');
    return { excitement: r.e, intensity: r.i, nausea: r.n, notes, parts, effects, trackSheltered };
}

// summary stats in the game's internal units, as the ratings code expects
function finishStats(m) {
    const avg = m.segmentTime > 0 ? Math.floor(m.averageSpeed / m.segmentTime) : 0;
    return {
        maxSpeed: m.maxSpeed, avgSpeed: avg, segmentTime: m.segmentTime, segmentLength: m.segmentLength,
        // the length requirement only looks at the first measured stretch between stations
        firstLength: m.firstLength || m.segmentLength,
        maxPosG: m.maxPosG, maxNegG: m.maxNegG, maxLatG: m.maxLatG, airTime: m.airTime,
        turnDefault: m.turnDefault, turnBanked: m.turnBanked, turnSloped: m.turnSloped,
        numDrops: m.numDrops, highestDrop: m.highestDrop, numInversions: m.numInversions, numHelices: m.numHelices,
        shelteredLength: m.shelteredLength, numSheltered: m.numSheltered, shelteredBits: m.shelteredBits,
        proximityScore: 0, sceneryScore: 0, reversers: 0, splash: m.splash,
    };
}
