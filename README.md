# gladys-mediamtx

A [Gladys Assistant](https://gladysassistant.com) external integration for
[MediaMTX](https://github.com/bluenviron/mediamtx), the media server: which video streams are live,
how many viewers, which bitrate; a scene when a camera is cut; a dashboard widget. Read only: nothing
is changed in MediaMTX and no image goes through Gladys.

Unofficial, not affiliated with the MediaMTX project. Tested against real MediaMTX 1.23.0 and 1.9.3
servers with test streams; never tested with a real camera.

- User documentation: [English](docs/en.md), [français](docs/fr.md).
- Changes: [CHANGELOG.md](CHANGELOG.md). Decisions and next steps: [TODO.md](TODO.md).

## Development

```bash
npm install
npm test              # node --test, against the SDK's fake Gladys and a simulated MediaMTX
npm run lint
npm run format:check
node scripts/cover.mjs cover.png
node scripts/mutants.mjs "$(mktemp -d)"   # mutation checks of the guards
```

A real server to try it with: `docker run --rm -p 9997:9997 -v ./mediamtx.yml:/mediamtx.yml:ro
bluenviron/mediamtx:latest-ffmpeg`, with the `api` user of the documentation.

The image runs as a non-root user on a read-only root filesystem; its only writable place is `/data`
(`mediamtx-state.json`: see [docs/en.md](docs/en.md), "Privacy").

## License

Apache-2.0 (see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).

MediaMTX and its logo belong to the MediaMTX project (bluenviron). Unofficial integration, not
affiliated with nor endorsed by that project.
