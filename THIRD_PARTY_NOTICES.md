# Third-party notices

This integration is distributed under the Apache License 2.0 (see `LICENSE`).

## MediaMTX (API description and logo)

- Source: https://github.com/bluenviron/mediamtx, v1.23.0 (2026-12-21), MIT, read on 2027-01-01.
- What was used: `api/openapi.yaml`, the documentation and `internal/core/path.go` (read to
  understand the `available` and `online` flags), to write the client and the simulated server of the
  tests; answers of real servers (1.23.0 and 1.9.3, run locally) as test fixtures; `logo.png`, unmodified
  in `assets/`, scaled on `cover.png`.
- No code is copied or ported from MediaMTX, and none of it is shipped in this image: the
  integration only calls its documented HTTP API over the network.

MediaMTX and its logo belong to the MediaMTX project (bluenviron). This integration is unofficial and
is not affiliated with, endorsed or sponsored by that project.

```
MIT License

Copyright (c) 2019 aler9

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Runtime dependency

- `@gladysassistant/integration-sdk` (Apache-2.0), installed from npm.
