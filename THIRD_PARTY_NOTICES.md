# Third-party notices

ClipKaro's own source is in this repository. The browser studio depends on the
following third-party components, which are vendored to keep processing offline.

## FFmpeg WebAssembly

- **Package:** `@ffmpeg/ffmpeg` 0.12.15 — `public/vendor/ffmpeg/esm/`
- **License:** MIT — see [`LICENSES/MIT-ffmpeg.txt`](LICENSES/MIT-ffmpeg.txt)
- **Copyright:** Jerome Wu and contributors

- **Package:** `@ffmpeg/core` 0.12.9 (single-thread build) —
  `public/vendor/ffmpeg/core/`
- **License:** GPL-2.0-or-later — see [`LICENSES/GPL-2.0.txt`](LICENSES/GPL-2.0.txt)
- **Upstream source:** <https://github.com/ffmpegwasm/ffmpeg.wasm>
- **Upstream package:** <https://www.npmjs.com/package/@ffmpeg/core/v/0.12.9>

The core embeds FFmpeg and its build dependencies (including x264). The unmodified
core is served as a separate WebAssembly program and is invoked by the MIT-licensed
JavaScript wrapper.

If you redistribute this site, keep the GPL license and source offer with the
downloaded core. If you modify or statically link the core, review the GPL
requirements with a lawyer. This notice is not legal advice.

## Fonts

- **Inter** — Copyright 2016 The Inter Project Authors.
  SIL Open Font License 1.1. See [`LICENSES/OFL-Inter.txt`](LICENSES/OFL-Inter.txt).
- **Space Grotesk** — Copyright 2020 The Space Grotesk Project Authors.
  SIL Open Font License 1.1. See
  [`LICENSES/OFL-SpaceGrotesk.txt`](LICENSES/OFL-SpaceGrotesk.txt).

## Platform services

- **Netlify Functions / Netlify Blobs** — service terms apply at runtime.
- **Razorpay Payment Page** (optional link) — Razorpay terms apply to payments.
