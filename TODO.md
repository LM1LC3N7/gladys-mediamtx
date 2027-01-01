# TODO — MediaMTX v1

Handoff document: what is done, what was decided, what comes next.

## Status

- [x] **Milestone 1** (2027-01-01): reads of the Control API, one device per stream and one for the
      server, badges, scene triggers (cut, back), widget, refusals, pause, https with a fingerprint,
      test button, docs en/fr. Tested against the SDK's fake Gladys and a simulated server, and by
      hand against a real MediaMTX 1.23.0 in Docker (ffmpeg test pattern, local only).
      **Never tested with a real camera.**
- [ ] **Milestone 2 — testers**: real cameras (RTSP, WebRTC), a server with several dozen paths, a
      server behind a reverse proxy. To look at first: how long MediaMTX takes to see a camera that
      loses its power (RTSP over UDP), and whether two reads are the right delay.
- [ ] **Ideas**: an event when MediaMTX itself stops answering; the number of frames in error
      (`inboundFramesInError`); the recordings (`recording`); JWT or `authMethod: http` tokens.

## Decisions

- **Version 0.1.0** set by hand (package.json, lock, manifest, `docker_image`).
- **No `keywords`** in the manifest (would be: rtsp, webrtc, hls, srt, camera, stream,
  rtsp-simple-server); categories `security` (cameras) and `servers`; no `countries`.
- **Live = `available` and `online`.** Seen on a real 1.23.0: a static source never reached is
  `online: true` (`onlineTime` year 1) and not `available`; an `alwaysAvailable` path playing its
  offline picture is `available` and not `online`. Older servers (1.9.3 seen) only have `ready`.
- **On demand** comes from the settings of the paths (`sourceOnDemand`, `runOnDemand`). Chosen over
  `/v3/paths/static-sources/get/{name}`, which says nothing of `runOnDemand` and is missing on older
  servers. These settings hold camera passwords: read at the start, for a path not seen yet, for a
  stream that just stopped and every 10 min, never at each read; only a boolean is kept.
  Not readable for a passing reason: "not known", no event. Refused or missing (401, 403, 404): every
  path counts as not on demand, asked again after 10 min.
- **Two reads in a row** before "cut": MediaMTX tries a camera again every 5 s, and every stream is
  cut for a few seconds when it reloads its configuration. A failed read starts the count again.
- **No event when MediaMTX is down**: it says nothing about the cameras (the badges, the status and
  the widget say it).
- **Event refused by Gladys**: a 4xx skips this stream only; no answer, 429 or 5xx stops the round.
  Both are tried again at the next read. An answer lost may give the event twice (preferred to a
  lost alert).
- **One server device `server:main`**: an address changed in the configuration keeps the history.
  Streams are keyed by their path name.
- **A 401 on the list with a user typed is a refusal** (MediaMTX gives the same 401 for a wrong
  password, a missing `api` permission and an external authentication server that is down): not sent
  again alone, two salted 8-bit marks in /data. Without a user typed, it is tried again, spaced.
  MediaMTX waits 2 to 4 s before this answer: hence the 10 s deadline.
- **Port 9997 when none is typed**, for http and https: the Control API listens there. A reverse
  proxy needs its port typed (`:80`, `:443`).
- **Badge `unreachable` + message** when MediaMTX cannot be read; `local` + degraded for a stream
  without video. No text feature for the state: its value has one language only.
- **Damaged /data** (not JSON, above 512 KB) is set aside (`.bad`) and counts as none: it would never
  get better. A /data that cannot be read (EIO, EACCES) is read again every 10 s, no read of MediaMTX
  before (the refusal mark is in it).
- **300 states a minute**: live or not first, the rest turning, so every stream gets its rates.
- **Discovery: 200 streams at most**, alphabetical; the others are counted in the status.
- **Logo**: `logo.png` of the MediaMTX repository (MIT), unmodified; no trademark rule found on
  mediamtx.org nor in the repository.
- **CI workflows**: those of the template, untouched.
