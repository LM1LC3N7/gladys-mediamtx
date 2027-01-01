# MediaMTX

Gladys watches the video streams of your own [MediaMTX](https://mediamtx.org/) server (formerly
rtsp-simple-server): which streams are live, how many viewers, which bitrate. A scene can warn you
when a camera is cut.

Unofficial integration, not affiliated with the MediaMTX project.

> Tested against a real MediaMTX 1.23.0 server, and the answer of a 1.9.3 one, with test streams.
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
   cameras. MediaMTX has no "read only" permission.

## Configuration

- **Address of the MediaMTX API**: `http://192.168.1.20:9997`. Without a port, 9997 is used. It is not
  the `rtsp://` address of a stream. A path is accepted (behind a reverse proxy).
- **User name** and **password**: the ones created above. The password is kept by Gladys in its
  database, never shown again, and sent only to MediaMTX. Over `http://` it crosses your local
  network in clear.
- **Certificate fingerprint**: only with `https://` (`apiEncryption: yes`) and a self-signed
  certificate. Give the SHA-256 fingerprint shown by
  `openssl x509 -in server.crt -noout -fingerprint -sha256`. This certificate is then the only one
  accepted, and it is checked before the password is sent.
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

**The server**: streams live, streams offline, and the totals (viewers, bitrates) of all its paths,
added to Gladys or not.

The bitrate is computed between two reads: it shows from the second one. When a stream starts or
restarts, the device keeps its previous bitrate until the next read.

### The badge of the device

- **local**: MediaMTX answers and the stream is fine (or asleep, when it is on demand);
- **local with an orange dot**: MediaMTX answers, but the stream has no video or is no longer in
  MediaMTX;
- **unreachable**: MediaMTX itself cannot be read. The values shown are then the last known ones, not
  the current ones.

### Streams "on demand"

A stream set with `sourceOnDemand` or `runOnDemand` only has video while somebody watches it. Without
a viewer it is **on standby**: Live is 0, but it is not counted as offline and starts no scene. So
Gladys cannot tell whether an on-demand camera is broken. To watch over a camera, set
`sourceOnDemand: no`.

An "always available" stream (`alwaysAvailable`) that plays its "STREAM IS OFFLINE" picture counts as
offline.

## Scenes

- **Camera or stream cut**: no more video on a stream added to Gladys, seen by **two reads in a row**
  (30 to 60 seconds with the default setting), or a path gone from MediaMTX. Filters: the stream, the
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
  message too. JWT tokens are not supported.
- **"connection refused"**: the API is off (`api: yes`), or the port is not published.
- **"not the Control API"**: the address leads to another server, or to another port of MediaMTX (8888
  and 8889 are the video pages).
- **A stream is missing in the Discovery**: it offers 200 streams at most, in alphabetical order; a
  path set as a redirection (`source: redirect`) is not offered.

## Privacy

- The names of the streams show in Gladys. If a path name holds a secret key, rename it.
- To know which streams are on demand, the integration reads the settings of the paths. MediaMTX puts
  the addresses and passwords of your cameras there: they are dropped at once, and appear neither in
  the logs, nor in `/data`, nor in the status, the widget or the scenes.
- `/data` keeps the names of the streams added, the last state told to the scenes, the time of the last
  read and, after a refusal, two 8-bit marks used to recognise the refused password.

## Limits

One MediaMTX server per integration; 2000 paths read at most. A path renamed in MediaMTX is a new
stream for Gladys.

MediaMTX and its logo belong to the MediaMTX project (bluenviron). Unofficial integration, not
affiliated with nor endorsed by that project.
