# CLAUDE.md

Project rules for coding assistants and contributors.

## What this is

A Gladys Assistant **external integration** for a MediaMTX server: Node.js 22+, ESM, no build step,
its own sandboxed container, talking to Gladys through
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js) (its only
runtime dependency) and to MediaMTX through its documented Control API (`/v3`), read only.

## Commands

```bash
npm install
npm test                       # node --test (fake Gladys + simulated MediaMTX on 127.0.0.1)
npm run lint && npm run format:check
node scripts/cover.mjs cover.png
node scripts/mutants.mjs "$(mktemp -d)"   # mutants of the guards, one at a time
```

## Architecture

```
index.js            SDK wiring only
src/handlers.js     the SDK handlers (shared with the tests)
src/app.js          MediamtxApp: reads, states, badges, scene events, refusals, test button
src/mediamtx.js     answers -> values: live or not, on demand, rates (pure)
src/http.js         one GET per connection: TLS check, deadlines, size cap
src/devices.js      server and stream devices, external ids (pure)
src/widget.js       the "streams" widget (pure)
src/config.js       configuration (DEFAULT_CONFIG mirrors the manifest)
src/store.js        /data: refusal marks, pause, last read, what the scenes were told
src/i18n.js         runtime texts (en/fr)
test/helpers/       simulated MediaMTX (after real answers) and setup
test/kit/           clocks and certificates (from gladys-testkit)
```

## Rules

- External ids, feature, trigger, widget and manifest keys are forever.
- Read only: GET requests, never `/v3/config/*/patch`, `add`, `replace`, `delete` nor `kick`.
- The settings of a path may hold the address and password of a camera: never read the whole list, only
  one path, when it has no video and nobody knows whether it is on demand (`fetchDemand`). Only "on demand or not" leaves
  `parseDemand`; never log a text sent by the server, nor an error of `JSON.parse`.
- Live = `available` AND `online` (each one alone lies, see `parsePath`).
- Not known whether on demand (option off, settings refused, never seen): `unsure`, never "cut".
- A failed read fires no event and forgets none; an event is noted as told only once accepted.
- `mono` decides delays and rates; `now` only dates /data.
- Every wait in a test is bounded in real time (`until`, `within`).
- Versions belong to the Release workflow; every visible change has a line in `CHANGELOG.md`.
