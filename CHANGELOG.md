# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

### Added

- One device per stream of a MediaMTX server: live or not, viewers, bitrate received and sent; one
  device for the server with the totals.
- Scene triggers "Camera or stream cut" (two reads in a row without video) and "Camera or stream
  back"; streams on demand never start them.
- "MediaMTX streams" dashboard widget.
- Basic authentication, https with the fingerprint of a self-signed certificate, "Test the
  connection" button; documentation in English and French.

[Unreleased]: https://github.com/LM1LC3N7/gladys-mediamtx/commits/main
