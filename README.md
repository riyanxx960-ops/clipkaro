# ClipKaro

**Live:** <https://clipkaro-studio.netlify.app>  
**Source:** <https://github.com/riyanxx960-ops/clipkaro>

A browser-based clip studio: import a direct video link or a local file, cut it into
clips, reframe for Reels / Shorts, and export a clean MP4. Video processing happens
on the visitor's device with `ffmpeg.wasm`; only login, plan and access-code data
touch the server.

The live site is the Netlify project `clipkaro-studio`, linked to this folder. Every
push to `main` deploys automatically through the GitHub Actions workflow in
`.github/workflows/deploy.yml`. For a manual deploy, run `netlify deploy --build --prod`
(run `netlify login` once).

- **Frontend:** static HTML/CSS/JS in `public/`
- **Auth + plans:** Netlify Function 2.0 in `netlify/functions/api.mjs`
- **Storage:** Netlify Blobs in production, a JSON file locally
- **Payments:** manual access codes for now; optional Razorpay Payment Page link

## Quick start (local)

Requirements: [Bun](https://bun.sh) 1.3+ for the local dev server. Production
functions run on Node 22.

```bash
bun install
cp .env.example .env
# edit .env: set SESSION_SECRET and ADMIN_EMAIL
bun run dev
```

Open <http://localhost:8787>.

1. Click **Start free** and create an account using the same email as `ADMIN_EMAIL`.
2. That account sees the **Owner** chip and the admin panel.
3. Create more accounts from a private window to test the normal user flow.

Local accounts and codes are stored in `.data/store.json` (ignored by Git). Delete
that file to start clean.

The dev server runs the same API code as production. `bun run check` verifies that
the frontend and function bundles build; `bun test` runs the API tests (signup,
login, paywall, codes, admin permissions).

## Deploy to Netlify

Netlify Drop is **not** enough: this project needs Netlify Functions and Blobs, so
use a Git-connected site or the Netlify CLI.

### Option A — Git (recommended)

1. Create an empty repository on GitHub/GitLab.
2. Push this folder:

   ```bash
   git init
   git add .
   git commit -m "ClipKaro"
   git branch -M main
   git remote add origin <your-repo-url>
   git push -u origin main
   ```

3. In Netlify: **Add new site → Import an existing project**, choose the repo.
4. Build settings are detected from `netlify.toml`:
   - Publish directory: `public`
   - Functions directory: `netlify/functions`
   - Build command: leave empty
5. Add environment variables under **Site configuration → Environment variables**:

   | Key | Required | Example / notes |
   | --- | --- | --- |
   | `SESSION_SECRET` | yes | long random string, e.g. `openssl rand -base64 48` |
   | `ADMIN_EMAIL` | yes | your login email; gets the admin panel |
   | `PAYWALL` | no | `false` during launch week, `true` to require a plan |
   | `PRICE_INR` | no | `100` |
   | `TRIAL_DAYS` | no | `0`; set `7` to auto-grant a trial on signup |
   | `RAZORPAY_PAYMENT_URL` | no | Razorpay Payment Page/Link shown in the billing dialog |
   | `SUPPORT_EMAIL` | no | shown in the billing dialog and footer |
6. Deploy, open the site, and sign up with `ADMIN_EMAIL`.

### Option B — Netlify CLI

Use Node 22+ for the CLI:

```bash
npm install -g netlify-cli
netlify login
netlify init          # link this folder to a new/existing Netlify site
netlify env:set SESSION_SECRET "$(openssl rand -base64 48)"
netlify env:set ADMIN_EMAIL "you@example.com"
netlify env:set PAYWALL "false"
netlify deploy --build --prod
```

After the site is live, every `git push` to the connected branch (or a new
`netlify deploy --build --prod`) publishes the latest version.

## How access and payments work

`PAYWALL=false` is the launch mode: every logged-in account can use the studio.
`PAYWALL=true` requires an active plan. There are two ways to give access:

- **Access codes** — admin panel → generate `CK-XXXX-XXXX` codes with a number of
  days. Each code works once within 90 days. Send a code after a manual payment;
  the user redeems it under the plan chip.
- **Grant by email** — admin panel → add days directly to an existing account.

This is a manual ₹100/week workflow, not automatic recurring billing. For automatic
weekly renewal, connect Razorpay Subscriptions (or another recurring provider) with
a signed webhook that extends `planExpiresAt`. The current API deliberately does not
trust client-side payment confirmations.

`RAZORPAY_PAYMENT_URL` can point to a hosted Payment Page for collecting the money.
After payment, send the buyer an access code. Keeping the paywall off during the
first week is recommended.

## What the editor supports

- Direct MP4 / WebM / MOV / M4V links whose host allows cross-origin reads
- Local file upload (up to 600 MB)
- Multiple clips from the same source; split at playhead, reorder, delete
- Per-clip in/out trim, speed (0.5×–2×), mute
- 9:16, 4:5, 1:1 and 16:9 crops with focus positioning
- 1080p / 720p / 480p output caps, MP4 H.264 + AAC, no watermark
- Download the imported file, or send it straight to the editor

First export downloads the 31 MB `ffmpeg.wasm` engine; later exports reuse it until
the page is reloaded. Rendering is CPU-heavy: longer edits and higher resolutions
take longer and need more memory.

### Deliberate limits

- YouTube, Instagram, Facebook, TikTok and similar platform **pages** are not
  supported. The app does not bypass those sites' terms or technical protections.
  Use a direct video-file URL you have the right to use, or upload the file.
- A link must return CORS headers. If the browser reports a network/CORS error,
  download the file in another tab and upload it instead.
- Videos are never uploaded to ClipKaro. Login and plan data are stored in Netlify
  Blobs; video bytes stay in browser memory.
- Very large/long files can exhaust browser memory. Export shorter sections or a
  lower quality.
- No email verification or password reset yet. Add an email provider before a public
  paid launch.

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `SESSION_SECRET` | dev fallback | HMAC key for login cookies; **set a strong value in production** |
| `ADMIN_EMAIL` | `admin@clipkaro.local` (local only) | account with admin access |
| `PAYWALL` | `false` | require an active plan to use the studio |
| `PRICE_INR` | `100` | displayed weekly price |
| `TRIAL_DAYS` | `0` | free days granted at signup |
| `RAZORPAY_PAYMENT_URL` | empty | payment page opened from the billing dialog |
| `SUPPORT_EMAIL` | empty | support contact shown in the UI |

The Netlify function refuses to boot if `SESSION_SECRET` is missing, so a
misconfigured deploy fails loudly instead of accepting forgeable sessions. The
local dev server falls back to a development secret for convenience.

## Project layout

```text
public/                 static site (index.html, app.js, styles.css, assets, vendor)
lib/api.mjs             auth, plans, codes, admin API (shared by local + Netlify)
netlify/functions/      Netlify Function 2.0 adapter using Netlify Blobs
dev-server.mjs          Bun static + API server for local development
netlify.toml            publish dir, functions, Node 22, headers/CSP
```

The ffmpeg wrapper and core are vendored under `public/vendor/ffmpeg/`; there is no
runtime CDN dependency for video processing.

## Troubleshooting

- **Import fails with "browser couldn't read that link"** — the source blocked CORS
  or required a login. Use a direct link that permits cross-origin reads, or upload
  the file.
- **Export fails or the tab crashes** — close other heavy tabs, choose 720p/480p,
  trim shorter, and try Chrome or Edge. Safari has stricter memory limits.
- **First export is slow** — the 31 MB engine is downloading once. Later exports are
  faster on the same page.
- **Admin panel missing** — the signed-in email must exactly match `ADMIN_EMAIL`
  (case-insensitive), and the environment variable must be set before the function
  starts. Redeploy/restart after changing env vars.
- **`/api/*` returns 404 on Netlify** — the project was deployed as a drag-and-drop
  static site. Use a Git deploy or Netlify CLI so functions and Blobs are enabled.
- **Boot console shows a 401** — expected for a logged-out visitor (`/api/me`).

## Third-party licenses

The vendored ffmpeg.wasm wrapper is MIT, but the `@ffmpeg/core` WebAssembly binary
is **GPL-2.0-or-later** and includes FFmpeg/x264. Keep the notices and source offer
with the site; review GPL obligations before distributing a modified build. Fonts
are under the SIL Open Font License. See [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)
and [`LICENSES/`](LICENSES/).

## Before charging real users

- Set a strong `SESSION_SECRET` and a working `ADMIN_EMAIL`.
- Add email verification and password reset, or use a managed auth provider.
- Decide the actual recurring-payment flow (Razorpay Subscriptions + webhook) rather
  than manual codes, and add the required refund/terms/privacy pages.
- Test exports on the browsers and phones your audience uses.
- Keep the platform-download restriction visible; it is intentional.
