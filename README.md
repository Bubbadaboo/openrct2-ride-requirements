# Ride Requirements

An OpenRCT2 plugin that predicts a coaster's excitement, intensity and nausea while you build it, and shows which stat requirements it still misses.

The game only rates a coaster after a test run. This plugin simulates that run over the track you have built so far, using ports of the game's own physics and ratings code, and updates after each piece.

![An unfinished wooden coaster with the Ride Requirements window open, showing the ratings for the 28 pieces built so far, one missed requirement, and very high intensity caused by lateral G](docs/building.png)

*Part way through a build: the length requirement is still missed, and the lateral G row shows why intensity is so high.*

![The Ride Requirements window next to a finished hybrid coaster, showing predicted and tested ratings, requirements, and how much each stat adds to each rating](docs/window.png)

*A finished coaster, with the game's own test results alongside the predictions.*

## What it shows

- Predicted excitement, intensity and nausea
- Each requirement for the ride type, what you have now, and what missing it costs
- Predicted speed, length, G forces, drops, inversions and more, next to the game's figures once the ride is tested
- How much each stat adds to or takes off each rating
- Where the train stalls, if it can't make it round

## Install

1. Download `ride-requirements.js` from the [latest release](https://github.com/Bubbadaboo/openrct2-ride-requirements/releases/latest).
2. Put it in the `plugin` folder inside your OpenRCT2 user folder. On Windows that is usually `Documents\OpenRCT2\plugin`.
3. Restart OpenRCT2.
4. Open **Ride Requirements** from the map menu on the toolbar, or press Ctrl+Shift+R.

It is a local plugin that only reads the game, so other players on a multiplayer server don't need it.

**Version:** the built-in tables are from OpenRCT2 0.5.8. Predictions may be wrong on other versions.

## Accuracy

Mean error per roller coaster, compared with test runs in the OpenRCT2 0.5.8 engine. Ratings are on the game's scale, so 0.05 is the difference between 7.00 and 7.05.

| Park | Coasters | Excitement | Intensity | Nausea |
|---|---|---|---|---|
| A (developed against) | 22 | 0.01 | 0.03 | 0.01 |
| A, two months earlier | 10 | 0.01 | 0.03 | 0.02 |
| A, one month earlier | 12 | 0.02 | 0.04 | 0.02 |
| B | 34 | 0.15 | 0.22 | 0.13 |

Most of the error in park B comes from two unusual layouts, both covered below. These figures are for finished rides. Predictions made part way through a build haven't been measured against a final test.

## Known gaps

- **Launch speed:** plugins can't read it. It is taken from the window or from a change you make while the window is open, then estimated from the last test, then the game's default.
- **Block sections:** trains are assumed to find every block clear, so rides that queue at block brakes can read high.
- **Alpine coasters:** guest braking isn't modelled.
- **Swing launches in normal mode** are reported as a stall.
- **Track that returns by a different route than it left** isn't followed.
- **More than one circuit per ride** isn't modelled.
- **Go-karts, chairlifts, towers and some water rides** are listed but not predicted properly.

## Reporting wrong predictions

The plugin can compare its predictions with the game's own results for every tested coaster in a park:

1. In the game's keyboard shortcut settings, give a key to **Ride Requirements: check all tested coasters**.
2. Load the park and press the key. The window opens and shows the average error when it's done.
3. Open an issue and attach the `rideRequirements` section of `plugin.store.json` from your OpenRCT2 user folder. The file also holds other plugins' data, so don't attach all of it. The section includes the park name and ride names.

## Build

Needs Python 3. Node is only used for the checks.

```
python3 build.py
node --check dist/ride-requirements.js
node test/smoke.js
```

Edit the files in `src`, not `dist`.

`test/engine` has a patch and scripts that compare the plugin with the real engine on a saved park. Apply `harness.patch` to OpenRCT2 v0.5.8, build `openrct2-cli`, then run:

```
bash test/engine/run.sh path/to/openrct2-cli path/to/save.park
```

To regenerate the tables for another version of the game, see the notes at the top of `build.py` and `dump/parse_rtd.py`.

## Licence

GPL-3.0. Contains code and data ported from [OpenRCT2](https://github.com/OpenRCT2/OpenRCT2), copyright the OpenRCT2 developers.
