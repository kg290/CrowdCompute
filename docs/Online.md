# CrowdCompute online

**[Pick a model](https://crowdcompute.vercel.app/)** · **[Open a new studio](https://crowdcompute.vercel.app/studio)**

Send **Copy invite** from the studio. An invite looks like `/r/ABC234` on the public site. Each guest can join on a different network. The studio URL itself creates a new room. A six-character code also works from **Join a room** on the same site.

## Before an event

- Open the studio when people are ready. The public lobby gives the presenter **three minutes** to start. With one or two volunteers, try **512 × 288** first. Pick a larger image once you have seen how quickly your group fills it.
- Ask volunteers to tap **Join** shortly before you start. Their individual **90 seconds** include lobby and pause time. **Watch only** shows the shared image without donating compute. Keep the contributor page in the foreground. Switching away pauses work and returning requires **Resume**.
- Keep the presenter tab open and connected. Open **Projector view** on another display if needed. The live show issues work for 60 seconds, drains for up to 5 seconds and ends at 90 seconds. Freeze earlier for a close-up. A volunteer needs at least nine seconds left to receive a request.
- Wait for **View result** before closing the studio. **Copy result** shares the PNG and aggregate statistics for **15 minutes** after publication. Download the PNG and **Evidence JSON** for longer storage. Anyone who receives a live invite can enter. Anyone who receives a result link can view it while it lasts.

## If a connection drops

**Opening a room or invite.** The live room uses secure WebSockets. If the first connection drops unexpectedly or gets no reply within 8.5 seconds, the browser tries once more. This happens only before the first server message. A retry never starts a volunteer’s worker or repeats a live render. Try opening the invite in a full browser if an in-app browser cannot connect.

**During rendering.** If a volunteer disconnects, their unfinished work returns to the queue. They can open the invitation and join again while the room is accepting new work. If the presenter loses the connection during rendering, save any local image and start a new room.

**After the picture freezes.** Once the relay confirms the freeze, leave all tabs open. If the connection drops, the presenter’s browser automatically retries publication over a new connection. Volunteers and projectors wait up to a minute for that image. Closing or refreshing the presenter tab loses its in-memory copy. A result already published stays accessible through its result URL.

## What was verified

These are observed runs against the public HTTPS deployment. They measure browser sessions. They do not establish a guaranteed device count, render time or speedup.

| Check | Observed result |
| --- | --- |
| Separate networks | A Windows presenter in India and a mobile-sized Linux Chromium browser in the US shared a room. The US browser rendered the entire 512 × 288 teapot in 150 accepted tile batches. The two downloads had identical SHA-256 digests. |
| Chrome, Edge, Firefox and WebKit | Each engine completed the invitation, consent, stop and rejoin, spotlight, private close-up, projector release, publication and independent replay flow. The downloaded PNG matched the presenter's evidence after the presenter closed the tab. |
| Timed show | Three staggered volunteers in Chrome, WebKit and Firefox covered the 1920 × 1080 scene, released a close-up, reached the 90-second end and published a result. Full CPU replay found zero pixel differences. |
| Timed CPU runs | A separate US test machine ran two 90-second shows. Three contributors filled the default 512 × 288 teapot in the first show. Six filled a 1920 × 1080 teapot in the second. The results were available after 91.3 and 91.8 seconds respectively. Downloads matched the evidence and replay reproduced every pixel. |
| Simulated crowd | One machine ran 100 separate connections with real browser CPU workers. Each contributed. After 25 left with 50 unfinished assignments, the room finished all 2,304 tile batches across four passes at 1024 × 576. Replay matched the image exactly. |
| Stalled invitations | We deliberately dropped the first room message from the presenter, a volunteer and the projector. Each connected on the second attempt. A fourth browser lost both messages and showed **Try again**. No rendering started before consent. |
| Presenter connection loss | Closing the presenter socket after freeze forced a new upload connection. The studio, contributor and projector all received the same URL. The image matched the original evidence. |
| Expiry | Both the JSON and PNG endpoints served a published result after the presenter left. Both returned HTTP 404 after the 15-minute lifetime. |

A Full HD image needs 2,040 regions to complete its first pass. In a separate run with one Light and two Normal contributors, the room covered 98.5% by the cutoff. A group sharing a single low-power machine also missed the Full HD target. The default 512 × 288 scene needs only 144 regions. Choose it first on an unfamiliar connection.

These checks used desktop and headless browsers, including phone-sized viewports. Physical phones on carrier networks still need a venue check. Some test connections stalled or disconnected in earlier attempts. The table describes completed runs. For an event, rehearse using the actual networks and devices.

## Run a public check

Install Node.js 22.18 or newer and Chrome. From the checkout, run the following commands. The public check creates one real room and uploads a test image. Use an origin you operate or have permission to test.

```sh
npm ci
npm run build
npm run test:public -- https://crowdcompute.vercel.app
npm run verify -- artifacts/public-chrome/run.json --pixels
```

The check captures both copy actions inside the test browser, decodes the invitation and result QR codes, confirms watch-only mode never starts a worker, checks the WebSocket origin and compares the released pixels with the phone's private patch. It then downloads the result in a new browser context and rerenders every accepted tile on the CPU. Find `proof.json`, `run.json` and screenshots under `artifacts/public-<engine>/`. Set `ENGINE` to `edge`, `firefox`, `webkit` or `chromium` to change browsers. Install the corresponding browser first. Set `SIZE=512` to use the medium image. The default is 256.

`npm test` runs the server, scheduler, rendering and evidence tests. To include the three multi-instance database tests, set `CROWD_TEST_DATABASE` to the connection URL of a **disposable loopback PostgreSQL database** at `127.0.0.1` or `localhost`. The tests create tables and exercise listener and upload recovery. With the same environment variable set, `npm run test:recovery` opens a real room on loopback, cuts the host connection after freeze, checks all three result links and compares the downloaded bytes. Keep test credentials outside Git. `npm run crowd` and `npm run rehearse` run against a local relay.

## Host your own deployment

1. Create an isolated PostgreSQL database. Place it near the function region configured in [vercel.json](../vercel.json). Use a direct, session-preserving TLS connection with permission to create the three unlogged tables. Transaction pooling cannot keep a LISTEN subscription on the same connection.
2. Link the checkout to a Vercel project using `vercel link`. Configure the production **server-only** environment variable `DATABASE_URL_UNPOOLED` or `POSTGRES_URL_NON_POOLING` in the project settings. Never put a connection URL in client code, a `VITE_` variable or the repository. Set the absolute preview image URL in [index.html](../index.html) to your own production origin.
3. Run `npm ci`, `npm run build` and `npm test`. Deploy with `vercel deploy --prod`. Use the public production URL for both presenters and guests. Run the public check against that URL. `/api/health` checks the process only. A complete room exercises the database and both WebSocket routes.

[The hosted entry point](../api/live.ts) serves the Node relay on the same origin as the app. Vercel routes `/host` and `/guest` upgrades to the function. The presenter connection owns the room scheduler. Guests on other instances use a PostgreSQL room directory and LISTEN/NOTIFY to reach it. Only the presenter controls the room. Each volunteer computes its own pixels in a browser worker. Rendering code and model data ship with the app.

The deployment uses temporary storage. `cc_rooms` contains routing records, which expire after 305 seconds or are removed when the presenter leaves. `cc_uploads` reserves a result ID for a room and a separate, private six-minute upload key. Only the presenter receives the key after freeze or finish. A retry can publish once to the same ID and cannot reopen the room or replace a published image. `cc_results` contains aggregate statistics, a check verdict and the PNG. Expired results cannot be read. Cleanup happens on subsequent access or room and result creation. Unlogged data can be lost if the database restarts unexpectedly. Capacity is finite, with checks for 12 live room registrations, 256 audience connections per room and a result store of 64 images or 96 MiB. Provider quotas and network conditions may limit this further. The [local version](../README.md#start-on-windows) needs no database.
