# MediaMTX

Gladys watches the video streams of your own [MediaMTX](https://mediamtx.org/) server (formerly
rtsp-simple-server): which streams are live, how many viewers, which bitrate. A scene can warn you
when a camera is cut.

Unofficial integration, not affiliated with the MediaMTX project.

> Tested against real MediaMTX 1.23.0 and 1.9.3 servers, with test streams.
> **Never tested with a real camera.**

The integration **only reads**: it changes nothing in MediaMTX, disconnects no viewer, and no image
goes through Gladys. To see the picture of a camera in Gladys, use another integration (RTSP camera,
go2rtc, Frigate…).

## Prepare MediaMTX

By default the API of MediaMTX is off, and once on it only answers to its own machine. In
`mediamtx.yml`:

1. Turn the API on:

   ```yaml
   api: yes
   apiAddress: :9997
   ```

2. Add a user for Gladys **at the end** of the `authInternalUsers` list already there (keep the
   others):

   ```yaml
   authInternalUsers:
     # … your current users …
     - user: gladys
       pass: choose-a-password
       permissions:
         - action: api
   ```

3. With Docker, publish the port `9997` of the container. Do not open it to the Internet: the "api"
   permission also allows changing the configuration of MediaMTX and reading the addresses of your
   cameras. MediaMTX has no "read only" permission. A reverse proxy can limit Gladys to what it reads:
   `GET` on `/v3/paths/list`, `/v3/info` and `/v3/config/paths/get/` (the last one: see
   [Streams "on demand"](#streams-on-demand)).

## Configuration

- **Address of the MediaMTX API**: `http://192.168.1.20:9997`. Without a port, 9997 is used. It is not
  the `rtsp://` address of a stream. A path is accepted (behind a reverse proxy).
- **User name** and **password**: the ones created above. The password is kept by Gladys in its
  database, never shown again, and sent only to MediaMTX. Over `http://` it crosses your network
  in clear: use `https://`, or a network you trust.
- **Certificate fingerprint**: only with `https://` (`apiEncryption: yes`) and a self-signed
  certificate. Give the SHA-256 fingerprint shown by
  `openssl x509 -in server.crt -noout -fingerprint -sha256`. This certificate is then the only one
  accepted, and it is checked before the password is sent.
- **Recognise on-demand streams**: ticked by default, see [Streams "on demand"](#streams-on-demand).
- **Refresh**: every 30 seconds by default (15 to 3600).

Save, then add the streams you care about from the **Discovery** tab.

## What you get

**Each stream** (a "path" of MediaMTX):

| Value    | Meaning                                                            |
| -------- | ------------------------------------------------------------------ |
| Live     | 1: video arrives right now; 0: it does not                         |
| Viewers  | number of readers (Gladys is not one; a recorder or a web page is) |
| Received | bitrate received from the camera, in kb/s                          |
| Sent     | bitrate sent to the viewers, in kb/s                               |

**The server**: streams live, streams offline, and the totals (viewers, bitrates) of its paths, added
to Gladys or not. Paths with a name over 150 characters are left out. "Streams offline" is not
updated while Gladys cannot tell a cut stream from one on standby; the badge of the server says so.

The bitrate is computed between two reads: it shows from the second one. When a stream starts or
restarts, the device keeps its previous bitrate until the next read.

### The badge of the device

- **local**: MediaMTX answers and the stream is fine (or asleep, when it is on demand);
- **local with an orange dot**: MediaMTX answers, but the stream has no video, is no longer in
  MediaMTX, or is "on standby or cut" without Gladys being able to tell; the message says which;
- **unreachable**: MediaMTX itself cannot be read. The values shown are then the last known ones, not
  the current ones.

### Streams "on demand"

A stream set with `sourceOnDemand` or `runOnDemand` only has video while somebody watches it. Without
a viewer it is **on standby**: Live is 0, but it is not counted as offline and starts no scene. So
Gladys cannot tell whether an on-demand camera is broken. To watch over a camera, set
`sourceOnDemand: no`.

To know which streams are on demand, Gladys reads the **settings of the stream** in MediaMTX: only
for a stream without video, one stream at a time, when it first sees it without video, then once each
time it stops (and again after you save the configuration, press **Test the connection**, or restart
the integration). It does so for the streams you added, and for all of them if you added the server,
which counts the ones offline. Only a yes or no is kept, in memory. These settings may hold the
password of the camera: see [Privacy](#privacy).

Two cases where Gladys **cannot tell** a cut stream from one on standby:

- you unticked **Recognise on-demand streams**: no settings are read;
- the server refuses them (HTTP 401, 403 or 404: a reverse proxy, for example). Gladys asks again
  every hour.

A stream without video is then "on standby or cut": Live is 0, its badge has an orange dot, the status
of the integration says why, and **the scene "Camera or stream cut" does not start for it, even when
the camera is really cut**. The same goes for a stream added while it is not in MediaMTX, until Gladys
has seen it there once.

An "always available" stream (`alwaysAvailable`) that plays its "STREAM IS OFFLINE" picture counts as
offline, in every case: MediaMTX does not allow it to be on demand.

## Scenes

- **Camera or stream cut**: no more video on a stream added to Gladys, seen by **two reads in a row**
  (30 to 60 seconds with the default setting, counted from the moment MediaMTX itself sees that the
  video stopped, which may come later than the failure of the camera), or a path gone from MediaMTX.
  It does not start for a stream on demand, nor when Gladys cannot tell (see above). Filters: the stream, the
  reason. Variables: `name` (stream name) and `reason` (`no_video` or `removed`).
- **Camera or stream back**: video arrives again. Variable: `name`.

Good to know:

- a cut shorter than the interval may go unseen;
- when **MediaMTX itself** stops answering, no scene starts: Gladys no longer knows anything about the
  cameras. A camera cut meanwhile is told when MediaMTX comes back, if it is still cut;
- a stream already cut when you add it starts nothing; its arrival does;
- when Gladys does not accept the event, it is sent again at the next read, as long as the state has
  not changed. If only its answer was lost, the scene may start twice.

## Widget

**MediaMTX streams** lists the streams added to Gladys, the cut ones first, with the viewers and the
bitrate received (10 rows at most). When MediaMTX cannot be read, the widget says so and shows no old
state.

## Troubleshooting

- **"MediaMTX asks for a user"**: create the user above and type it here.
- **"MediaMTX refused the user name or the password"**: MediaMTX gives the same answer for a wrong
  password and for a user without the `api` permission. The same password is not sent again until you
  save the configuration or press **Test the connection**, even after a restart. If MediaMTX checks
  its users with another server (`authMethod: http` or `jwt`), an outage of that server gives this
  message too: press **Test the connection** once it is back. JWT tokens are not supported.
- **"The server asked to wait"**: the server, or the proxy in front of it, answered "too many requests"
  or "unavailable" with a delay. Gladys respects it (1 minute to 6 hours), even after a restart. The
  delay does not apply to another address.
- **"connection refused"**: the API is off (`api: yes`), or the port is not published.
- **"not the Control API"**: the address leads to another server, or to another port of MediaMTX (8888
  and 8889 are the video pages).
- **A stream is missing in the Discovery**: it offers 200 streams at most, in alphabetical order; a
  path set as a redirection (`source: redirect`) is not offered.

## Privacy

- The names of the streams show in Gladys. If a path name holds a secret key, rename it.
- To know whether a stream without video is on demand, the integration reads the settings of that
  stream (see above for when). What MediaMTX sends with them depends on its version:
  - **before 1.20.1**: everything in clear, passwords included (seen on a 1.9.3: the address of the
    camera with its user name and password);
  - **from 1.20.1**: the password settings are hidden, but not the ones inside addresses;
  - **from 1.21.4**: the user names and passwords inside addresses are hidden too (seen on a 1.23.0).
    The text of a `runOnDemand` command is not: a password written there is sent.
- Over `http://`, what MediaMTX sends crosses your network in clear. Use a recent MediaMTX, `https://`
  or a network you trust; or untick **Recognise on-demand streams**, and no settings are read.
- Of these settings, only "on demand: yes or no" is kept, in memory. The rest is dropped at once, and
  appears neither in the logs, nor in `/data`, nor in the status, the widget or the scenes.
- `/data` keeps the names of the streams added and of their settings in MediaMTX, the last state told
  to the scenes, the time of the last read and, after a refusal or a request to wait, two 8-bit marks
  used to recognise the refused password or the address of the server.

## Limits

One MediaMTX server per integration; 2000 paths read at most. A path renamed in MediaMTX is a new
stream for Gladys.

MediaMTX and its logo belong to the MediaMTX project (bluenviron). Unofficial integration, not
affiliated with nor endorsed by that project.
