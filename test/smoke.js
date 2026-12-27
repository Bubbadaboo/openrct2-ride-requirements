// fake straight track: endStation, 6 flat, then a 25deg down slope piece chain, then end
const fs = require('fs');
let src = fs.readFileSync(require('path').join(__dirname, '..', 'dist', 'ride-requirements.js'), 'utf8');
src = src.replace("registerPlugin({", "globalThis.__predict = predict; globalThis.__D = DATA; ({");
const pieces = [1, 0, 0, 0, 0, 0, 0, 0, 0];
function seg(type) { return { type, description: 't' + type, getSubpositions: (st, d) => {
  const out = []; for (let k = 0; k < 32; k++) out.push({ x: k, y: 16, z: 0, pitch: 0, roll: 0, yaw: 0 }); return out; } }; }
let tiles = {};
const ride = { id: 0, type: 1 /* looping? use real */, classification: 'ride', name: 'Test', flags: 0, mode: 1, liftHillSpeed: 5,
  stations: [{ start: { x: 0, y: 0, z: 16 }, length: 1, entrance: { x: 0, y: 32, z: 16, direction: 0 } }], vehicles: [],
  object: { flags: 0, vehicles: [{ carMass: 360, spacing: 0x24000, flags: 0, poweredAcceleration: 0, poweredMaxSpeed: 0 }],
    defaultVehicle: 0, frontVehicle: 255, secondVehicle: 255, thirdVehicle: 255, rearVehicle: 255, minCarsInTrain: 1, maxCarsInTrain: 8,
    excitementMultiplier: 0, intensityMultiplier: 0, nauseaMultiplier: 0 } };
globalThis.map = { size: { x: 64, y: 64 }, getRide: () => ride, rides: [ride],
  getTile: (x, y) => ({ elements: x < pieces.length && y === 0 ? [{ type: 'surface', baseZ: 0, baseHeight: 0, waterHeight: 0 },
     { type: 'track', ride: 0, trackType: pieces[x], sequence: 0, station: x === 0 ? 0 : null, baseZ: 16, clearanceZ: 48, baseHeight: 2, clearanceHeight: 6, direction: 2, hasChainLift: false, brakeBoosterSpeed: null }] : [{ type: 'surface', baseZ: 0 }] }),
  getTrackIterator: (pos, idx) => { let i = Math.floor(pos.x / 32); return {
     get position() { return { x: i * 32, y: 0, z: 16, direction: 2 }; }, get segment() { return seg(pieces[i]); },
     next() { if (i + 1 >= pieces.length) return false; i++; return true; }, previous() { if (i <= 0) return false; i--; return true; } }; },
  getEntity: () => null };
globalThis.objectManager = { getObject: () => null };
globalThis.context = { subscribe() {}, formatString: (f, v) => f + v, sharedStorage: { set() {} } };
globalThis.registerPlugin = () => {};
eval(src);
for (const t of Object.keys(__D.rtd).slice(0, 64)) {
  ride.type = +t;
  const r = __predict(0, {});
  if (r.error) { console.log(t, 'ERROR', r.error); continue; }
  if (t < 3) console.log(t, __D.rtd[t].name, r.m.endReason, 'ticks', r.m.ticks, 'E/I/N', r.ratings.excitement, r.ratings.intensity, r.ratings.nausea, 'len', r.st.segmentLength>>16, 'maxv', r.st.maxSpeed);
}
console.log('all types ran');
