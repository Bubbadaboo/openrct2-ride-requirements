// ---------------------------------------------------------------------------
// Ride Requirements: window
// ---------------------------------------------------------------------------

const WIN = 'ride-requirements';
const W = 440, H = 524;
const RATING_NAMES = ['Low', 'Medium', 'High', 'Very high', 'Extreme', 'Ultra-extreme'];
const TRACK_EVENTS = ['trackplace', 'trackremove', 'tracksetbrakespeed', 'ridesetsetting', 'ridesetvehicle',
    'ridesetstatus', 'trackdesign', 'footpathplace', 'footpathremove', 'smallsceneryplace', 'smallsceneryremove',
    'largesceneryplace', 'largesceneryremove', 'rideentranceexitplace', 'rideentranceexitremove', 'waterraise',
    'waterlower', 'watersetheight', 'landraise', 'landlower', 'landsetheight', 'landsmooth'];

const S = {
    rideId: -1, follow: true, dirty: true, changedAt: 0, job: null, check: null, checkText: '', lastPoll: 0, sig: '', result: null,
    numCars: 0, launch: {}, list: [], win: null, sub: null,
};

const rating = (v) => (v / 100).toFixed(2);
const ratingName = (v) => RATING_NAMES[Math.max(0, Math.min(5, v >> 8))];
const mph = (v) => (v * 9) >> 18;
const fmtSpeed = (v) => context.formatString('{VELOCITY}', mph(v));
const fmtG = (v) => (v / 100).toFixed(2) + 'g';

function coasterRides() {
    return map.rides.filter((r) => r.classification === 'ride' && DATA.rtd[r.type]);
}

function fmtReq(n, v) {
    switch (n.desc) {
        case 'speed': return fmtSpeed(v);
        case 'height': return context.formatString('{HEIGHT}', v);
        case 'length': return context.formatString('{LENGTH}', v >> 16);
        case 'negg': return fmtG(v);
        case 'g': return fmtG(v);
        case 'eighths': return v + '/8';
        case 'bool': return v ? 'yes' : 'no';
        default: return String(v);
    }
}
// effect of one stat on excitement, intensity and nausea
function fmtEffect(v) {
    return (v || [0, 0, 0]).map((x) => (x === 0 ? '' : (x < 0 ? '{RED}-' : '+') + rating(Math.abs(x))));
}

// what a missed requirement does. Some types leave intensity or nausea alone.
function fmtMissed(d) {
    if (d[0] === d[1] && d[0] === d[2]) return d[0] > 1 ? 'ratings /' + d[0] : '';
    return ['E', 'I', 'N'].map((k, i) => (d[i] > 1 ? k + ' /' + d[i] : '')).filter((t) => t).join(', ');
}

function fmtNeed(n) {
    switch (n.desc) {
        case 'negg': return 'under ' + fmtG(n.need);
        case 'eighths': return 'under ' + n.need + '/8';
        case 'bool': return 'needed';
        default: return fmtReq(n, n.need) + '+';
    }
}

function statusLine(res) {
    if (res.error) return '{RED}' + res.error;
    const m = res.m;
    if (m.endReason === 'stall') {
        const p = res.track.pieces[m.stall.piece];
        const n = m.stall.piece - res.track.startPiece;
        return '{RED}Train stalls and rolls back on piece ' + n + (p ? ' (' + segName(p.type) + ')' : '');
    }
    if (!res.track.complete) {
        return '{YELLOW}Open track: rating the ' + res.track.circuitPieces + ' pieces built so far';
    }
    if (m.endReason === 'end' || m.endReason === 'timeout') return '{YELLOW}Train did not return to the station';
    return '{GREEN}Circuit complete: full test run predicted';
}

function segName(type) {
    try {
        const s = context.getTrackSegment(type);
        return s ? s.description : 'piece';
    } catch (e) { return 'piece'; }
}

const SLICE_MS = 3;            // most time to spend on a prediction in one frame
const CHECK_SLICE_MS = 10;     // the same for the check of all tested coasters
const SETTLE_MS = 150;         // wait for a pause in building before starting

// Ask for a new prediction. Any half-finished one is dropped, because the track under it changed.
function recalc(now) {
    S.dirty = true;
    S.job = null;
    S.changedAt = now ? 0 : Date.now();
}

function fail(e) {
    console.log('[ride-requirements] ' + (e && e.stack ? e.stack : e));
    return { error: 'Prediction failed: ' + e };
}

// Run a generator for up to `ms`. Returns null until it finishes, then { value }.
function slice(job, ms) {
    const t0 = Date.now();
    do {
        const r = job.next();
        if (r.done) return { value: r.value };
    } while (Date.now() - t0 < ms);
    return null;
}

// Called every frame while the window is open
function work() {
    const now = Date.now();
    if (S.check) {
        try {
            if (slice(S.check, CHECK_SLICE_MS)) S.check = null;
        } catch (e) { S.check = null; fail(e); }
        return;
    }
    if (S.dirty && now - S.changedAt >= SETTLE_MS) {
        S.dirty = false;
        S.job = S.rideId < 0 ? null : predictSteps(S.rideId, { numCars: S.numCars, launchSpeed: S.launch[S.rideId] || 0 });
        if (!S.job) { S.result = { error: 'No coaster selected.' }; render(); }
    }
    if (S.job) {
        let done = null;
        try { done = slice(S.job, SLICE_MS); } catch (e) { done = { value: fail(e) }; }
        if (done) { S.job = null; S.result = done.value; render(); }
        return;
    }
    // Every 3 s, check whether the game finished a test or changed the ride without an action
    if (now - S.lastPoll > 3000) {
        S.lastPoll = now;
        const r = S.rideId >= 0 ? map.getRide(S.rideId) : null;
        const sig = r ? [S.rideId, r.flags, r.mode, r.liftHillSpeed, r.excitement, r.vehicles.length, r.departFlags].join() : '';
        if (sig !== S.sig) { S.sig = sig; recalc(true); }
    }
}

function testedValue(ride, key) {
    const tested = (Number(ride.flags) & (1 << DATA.rideFlags.tested)) !== 0;
    if (!tested) return null;
    const v = ride[key];
    return v === undefined || v === null ? null : v;
}

function render() {
    const w = S.win;
    if (!w) return;
    const res = S.result || { error: 'Calculating...' };
    const set = (name, text) => { const wd = w.findWidget(name); if (wd) wd.text = text; };

    // ride list
    const rides = coasterRides();
    S.list = rides.map((r) => r.id);
    const dd = w.findWidget('ride');
    if (dd) {
        dd.items = rides.length ? rides.map((r) => r.name) : ['(no coasters)'];
        const idx = S.list.indexOf(S.rideId);
        dd.selectedIndex = idx >= 0 ? idx : 0;
    }

    set('status', statusLine(res));
    const rideObj = res.ride || (S.rideId >= 0 ? map.getRide(S.rideId) : null);
    const tested = rideObj && (Number(rideObj.flags) & (1 << DATA.rideFlags.tested)) !== 0;

    if (res.ratings) {
        const r = res.ratings;
        const line = (label, v, tv, colour) => {
            let s = '{' + colour + '}' + label + '{BLACK}' + rating(v) + '  (' + ratingName(v) + ')';
            if (tv !== null && tv !== undefined && tv >= 0 && tv < 65535) s += '     {GREY}tested ' + rating(tv);
            return s;
        };
        set('exc', line('Excitement:  ', r.excitement, tested ? rideObj.excitement : null, 'WINDOW_COLOUR_2'));
        set('int', line('Intensity:     ', r.intensity, tested ? rideObj.intensity : null, r.intensity >= 1000 ? 'RED' : 'WINDOW_COLOUR_2'));
        set('nau', line('Nausea:         ', r.nausea, tested ? rideObj.nausea : null, 'WINDOW_COLOUR_2'));
    } else {
        set('exc', ''); set('int', ''); set('nau', '');
    }

    // requirements
    const reqList = w.findWidget('reqs');
    if (reqList) {
        const items = [];
        if (res.ratings) {
            for (const n of res.ratings.notes) {
                const mark = n.relaxed ? '{GREY}-' : n.ok ? '{GREEN}OK' : '{RED}NO';
                const effect = n.relaxed ? 'waived (inversions)' : fmtMissed(n.divisors);
                items.push([mark, n.name, fmtReq(n, n.have), fmtNeed(n), effect]);
            }
            if (items.length === 0) items.push(['', 'No requirements for this type', '', '', '']);
        }
        reqList.items = items;
    }

    // stats
    const statList = w.findWidget('stats');
    if (statList) {
        const items = [];
        if (res.st) {
            const st = res.st, m = res.m, ride = rideObj, fx = res.ratings.effects;
            // a row: stat, predicted, tested, then its effect on each rating
            const row = (key, name, value, testedText) => { items.push([name, value, testedText || ''].concat(fmtEffect(fx[key]))); };
            const extra = (key, name, value) => { if (fx[key] && fx[key].some((v) => v !== 0)) row(key, name, value || ''); };
            const T = (k, f) => { const v = tested ? ride[k] : null; return v === null || v === undefined ? '' : f(v); };
            row('base', 'Starting value', '');
            row('maxSpeed', 'Max speed', fmtSpeed(st.maxSpeed), T('maxSpeed', (v) => context.formatString('{VELOCITY}', Math.round(v))));
            row('avgSpeed', 'Average speed', fmtSpeed(st.avgSpeed), T('averageSpeed', (v) => context.formatString('{VELOCITY}', Math.round(v))));
            row('time', 'Ride time', st.segmentTime + 's', T('rideTime', (v) => v + 's'));
            row('length', 'Ride length', context.formatString('{LENGTH}', st.segmentLength >> 16), T('rideLength', (v) => context.formatString('{LENGTH}', Math.round(v))));
            row('posG', 'Max positive G', fmtG(st.maxPosG), T('maxPositiveVerticalGs', (v) => v.toFixed(2) + 'g'));
            row('negG', 'Max negative G', fmtG(st.maxNegG), T('maxNegativeVerticalGs', (v) => v.toFixed(2) + 'g'));
            row('latG', 'Max lateral G', fmtG(st.maxLatG), T('maxLateralGs', (v) => v.toFixed(2) + 'g'));
            if (res.rtd.airtime) row('air', 'Airtime', (st.airTime * 3 / 100).toFixed(2) + 's', T('totalAirTime', (v) => v.toFixed(2) + 's'));
            row('drops', 'Drops', String(st.numDrops), T('numDrops', String));
            row('drop', 'Highest drop', context.formatString('{HEIGHT}', st.highestDrop), T('highestDropHeight', (v) => context.formatString('{HEIGHT}', v)));
            row('inversions', 'Inversions', String(st.numInversions), '');
            row('helices', 'Helices', String(st.numHelices), '');
            extra('turns', 'Other turns');
            extra('sheltered', 'Sheltered track', context.formatString('{LENGTH}', st.shelteredLength >> 16));
            row('proximity', 'Proximity score', String(st.proximityScore), '');
            row('scenery', 'Scenery score', String(st.sceneryScore), '');
            row('train', 'Train', res.train.cars.length + ' cars', '');
            extra('sync', 'Synchronised');
            extra('reversers', 'Reversers', String(st.reversers));
            extra('reversedTrains', 'Reversed trains');
            extra('launch', 'Downward launch');
            extra('other', 'Other');
            extra('vehicle', 'Vehicle type');
            extra('tooIntense', 'Intensity over 10');
            extra('missed', 'Missed requirements');
            items.push(['Total', '', '', rating(res.ratings.excitement), rating(res.ratings.intensity), rating(res.ratings.nausea)]);
            if (m.endReason === 'stall') items.push(['{RED}Stalls at', 'piece ' + (m.stall.piece - res.track.startPiece), '', '', '', '']);
        }
        statList.items = items;
    }

    // settings
    const isLaunch = rideObj && isLaunched(rideObj);
    const cars = w.findWidget('cars');
    if (cars) cars.text = S.numCars ? String(S.numCars) : 'auto (' + (res.train ? res.train.cars.length : '?') + ')';
    const ls = w.findWidget('launch');
    if (ls) { ls.isDisabled = !isLaunch; ls.text = isLaunch && res.launch ? context.formatString('{VELOCITY}', mph(res.launch << 16)) + (res.launchFrom === 'set' ? '' : ' (auto)') : 'n/a'; }

    // footnotes
    const notes = [];
    // Only worth saying when another station has one: the ride can then open, but loses this stretch
    if (res.missing && res.missing.length && res.missing.length < res.numStations) {
        notes.push('{YELLOW}Station ' + res.missing.map((i) => i + 1).join(', ') + ' has no entrance: track after it '
            + (res.track.complete ? "isn't" : "won't be") + ' rated.');
    }
    if (res.train && !res.train.fromTrain) notes.push('{GREY}Train size assumed until the ride has trains.');
    if (res.ratings && rideObj && !tested) notes.push('{GREY}Test the ride to compare with the game.');
    set('note1', notes[0] || '');
    set('note2', S.checkText || notes[1] || '');
}

// Compare predictions with the game's own results for every tested coaster in the park
function checkAll() { return runAll(checkAllSteps()); }

function* checkAllSteps() {
    const out = [];
    let n = 0, sumE = 0, sumI = 0, sumN = 0;     // roller coasters only
    // kept in S.checkText so a new prediction doesn't wipe it
    const say = (t) => { S.checkText = '{BLACK}' + t; if (S.win) { const wd = S.win.findWidget('note2'); if (wd) wd.text = S.checkText; } };
    for (const ride of coasterRides()) {
        if ((Number(ride.flags) & (1 << DATA.rideFlags.tested)) === 0) continue;
        if (ride.excitement < 0 || ride.excitement >= 65535) continue;
        const coaster = DATA.rtd[ride.type].cat === 'rollerCoaster';
        say('Checking ' + ride.name + '...');
        let res;
        try { res = yield* predictSteps(ride.id, {}); } catch (e) { res = { error: String(e) }; }
        const row = { id: ride.id, name: ride.name, type: ride.type, typeName: DATA.rtd[ride.type].name, coaster, mode: ride.mode,
            actual: { e: ride.excitement, i: ride.intensity, n: ride.nausea, maxSpeed: ride.maxSpeed, avgSpeed: ride.averageSpeed,
                time: ride.rideTime, length: ride.rideLength, posG: ride.maxPositiveVerticalGs, negG: ride.maxNegativeVerticalGs,
                latG: ride.maxLateralGs, air: ride.totalAirTime, drops: ride.numDrops, drop: ride.highestDropHeight } };
        if (res.error) { row.error = res.error; out.push(row); continue; }
        const st = res.st;
        row.pred = { e: res.ratings.excitement, i: res.ratings.intensity, n: res.ratings.nausea,
            maxSpeed: mph(st.maxSpeed), avgSpeed: mph(st.avgSpeed), time: st.segmentTime, length: st.segmentLength >> 16,
            posG: st.maxPosG / 100, negG: st.maxNegG / 100, latG: st.maxLatG / 100, air: st.airTime * 3 / 100,
            drops: st.numDrops, drop: st.highestDrop, launch: res.launch || undefined, launchFrom: res.launch ? res.launchFrom : undefined, inv: st.numInversions, helices: st.numHelices,
            prox: st.proximityScore, scenery: st.sceneryScore, cars: res.train.cars.length, fromTrain: res.train.fromTrain,
            end: res.m.endReason, complete: res.track.complete, pieces: res.track.circuitPieces };
        out.push(row);
        if (!coaster) continue;
        n++;
        sumE += Math.abs(row.pred.e - row.actual.e); sumI += Math.abs(row.pred.i - row.actual.i); sumN += Math.abs(row.pred.n - row.actual.n);
    }
    const summary = { when: new Date().toISOString(), park: park.name, version: VERSION, count: n,
        meanErr: n ? { e: sumE / n / 100, i: sumI / n / 100, n: sumN / n / 100 } : null };
    context.sharedStorage.set('rideRequirements.check', { summary, rides: out });
    const msg = n ? 'Checked ' + n + ' coasters. Average error E ' + summary.meanErr.e.toFixed(2) + ' I ' + summary.meanErr.i.toFixed(2) + ' N ' + summary.meanErr.n.toFixed(2)
        : 'No tested coasters in this park.';
    say(msg);
    console.log('[ride-requirements] ' + msg);
    return summary;
}

function stepLaunch(d) {
    const cur = S.launch[S.rideId] || (S.result && S.result.launch) || 0;
    if (!cur || S.rideId < 0) return;
    const rtd = S.result && S.result.rtd;
    S.launch[S.rideId] = clamp(cur + d, rtd ? rtd.opMin : 1, rtd ? rtd.opMax : 255);
    recalc(true);
}

function selectRide(id) {
    if (id === S.rideId) return;
    S.rideId = id;
    if (!S.check) S.checkText = '';
    S.numCars = 0;
    S.dirty = true;
}

function openWindow() {
    const existing = ui.getWindow(WIN);
    if (existing) { existing.bringToFront(); return; }
    const rides = coasterRides();
    if (S.rideId < 0 && rides.length) S.rideId = rides[rides.length - 1].id;

    let y = 18;
    const widgets = [
        { type: 'dropdown', name: 'ride', x: 5, y, width: 200, height: 14, items: ['(loading)'], selectedIndex: 0,
            onChange: (i) => { if (S.list[i] !== undefined) { selectRide(S.list[i]); S.follow = false; const c = S.win.findWidget('follow'); if (c) c.isChecked = false; recalc(true); } } },
        { type: 'checkbox', name: 'follow', x: 210, y: y + 1, width: 105, height: 12, text: 'Auto-select ride', isChecked: true,
            onChange: (c) => { S.follow = c; } },
        { type: 'label', name: 'status', x: 5, y: y + 18, width: W - 10, height: 12, text: '' },
        { type: 'groupbox', x: 3, y: y + 32, width: W - 6, height: 52, text: 'Predicted ratings' },
        { type: 'label', name: 'exc', x: 10, y: y + 46, width: W - 20, height: 12, text: '' },
        { type: 'label', name: 'int', x: 10, y: y + 58, width: W - 20, height: 12, text: '' },
        { type: 'label', name: 'nau', x: 10, y: y + 70, width: W - 20, height: 12, text: '' },
        { type: 'listview', name: 'reqs', x: 5, y: y + 88, width: W - 10, height: 74, scrollbars: 'vertical', isStriped: true,
            showColumnHeaders: true, columns: [{ header: '', width: 22 }, { header: 'Requirement', width: 110 }, { header: 'Now', width: 85 },
                { header: 'Needs', width: 92 }, { header: 'If missed', width: 100 }], items: [] },
        { type: 'listview', name: 'stats', x: 5, y: y + 166, width: W - 10, height: 274, scrollbars: 'vertical', isStriped: true,
            showColumnHeaders: true, columns: [{ header: 'Stat', width: 118 }, { header: 'Predicted', width: 80 }, { header: 'Tested', width: 80 },
                { header: 'Excite', width: 46 }, { header: 'Intens', width: 46 }, { header: 'Nausea', width: 46 }], items: [] },
        { type: 'label', x: 5, y: y + 446, width: 90, height: 12, text: 'Cars per train:' },
        { type: 'spinner', name: 'cars', x: 95, y: y + 444, width: 75, height: 14, text: 'auto',
            onIncrement: () => { const cur = S.numCars || (S.result && S.result.train ? S.result.train.cars.length : 1); const ride = map.getRide(S.rideId); S.numCars = Math.min(cur + 1, ride ? ride.object.maxCarsInTrain : 12); recalc(true); },
            onDecrement: () => { const cur = S.numCars || (S.result && S.result.train ? S.result.train.cars.length : 1); const ride = map.getRide(S.rideId); S.numCars = Math.max(cur - 1, ride ? Math.max(1, ride.object.minCarsInTrain) : 1); recalc(true); },
            onClick: () => { S.numCars = 0; recalc(true); } },
        { type: 'label', x: 180, y: y + 446, width: 50, height: 12, text: 'Launch:' },
        { type: 'spinner', name: 'launch', x: 225, y: y + 444, width: 90, height: 14, text: 'n/a',
            onIncrement: () => { stepLaunch(1); },
            onDecrement: () => { stepLaunch(-1); },
            onClick: () => { delete S.launch[S.rideId]; recalc(true); } },
        { type: 'label', name: 'note1', x: 5, y: y + 464, width: W - 10, height: 12, text: '' },
        { type: 'label', name: 'note2', x: 5, y: y + 476, width: W - 10, height: 12, text: '' },
        { type: 'label', x: 5, y: H - 14, width: 150, height: 12, text: '{GREY}Ride Requirements ' + VERSION },
    ];

    S.win = ui.openWindow({
        classification: WIN,
        title: 'Ride Requirements',
        width: W, height: H,
        widgets,
        onUpdate: work,
        onClose: () => { S.win = null; S.job = null; S.check = null; S.checkText = ''; },
    });
    S.dirty = true;
    recalc(true);
}

const FLAG_GHOST = 64;         // the preview piece under the cursor
const isMine = (e) => network.mode === 'none' || !network.currentPlayer || e.player === network.currentPlayer.id;

// Could an edit at this position change the selected ride's proximity, scenery or shelter?
function isNearRide(a) {
    const t = S.result && S.result.track;
    if (!t || a.x === undefined || a.y === undefined) return true;
    if (!t.box) {
        const b = t.box = [1e9, 1e9, -1e9, -1e9];
        for (const p of t.pieces) {
            b[0] = Math.min(b[0], p.x); b[1] = Math.min(b[1], p.y);
            b[2] = Math.max(b[2], p.x); b[3] = Math.max(b[3], p.y);
        }
    }
    const m = 8 * 32;
    return a.x >= t.box[0] - m && a.y >= t.box[1] - m && a.x <= t.box[2] + m && a.y <= t.box[3] + m;
}

function onAction(e) {
    if (!S.win || !TRACK_EVENTS.includes(e.action)) return;
    const a = e.args || {};
    if (Number(a.flags) & FLAG_GHOST) return;
    if (e.result && e.result.error && e.result.error !== 0) return;
    const id = a.ride !== undefined ? a.ride : a.rideIndex;
    if (S.follow && isMine(e) && id !== undefined && id !== null && id >= 0 && id < 65535) {
        const r = map.getRide(id);
        if (r && DATA.rtd[r.type]) selectRide(id);
    }
    // setting 4 is the ride's operation option, which is the launch speed in launch modes
    if (e.action === 'ridesetsetting' && a.setting === 4 && id !== undefined) {
        const r = map.getRide(id);
        if (r && isLaunched(r)) S.launch[id] = a.value;
    }
    if (id === S.rideId || isNearRide(a)) recalc();
}

function main() {
    globalThis.rideRequirementsCheck = checkAll;
    if (typeof ui === 'undefined') return;
    ui.registerMenuItem('Ride Requirements', openWindow);
    try { ui.registerShortcut({ id: 'ride-requirements.open', text: 'Open Ride Requirements', bindings: ['CTRL+SHIFT+R'], callback: openWindow }); } catch (e) { }
    // For bug reports and testing. No key by default. The window has to be open, because it does the work.
    try {
        ui.registerShortcut({ id: 'ride-requirements.check', text: 'Ride Requirements: check all tested coasters', bindings: [],
            callback: () => { openWindow(); if (!S.check) S.check = checkAllSteps(); } });
    } catch (e) { }
    context.subscribe('action.execute', onAction);
}

registerPlugin({
    name: 'Ride Requirements',
    version: VERSION,
    authors: ['Bubbadaboo'],
    type: 'local',
    licence: 'GPL-3.0',
    targetApiVersion: 127,
    minApiVersion: 80,
    main,
});
