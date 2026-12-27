# CrowdCompute

Render one 3D image together in a browser. The presenter picks a model, and volunteers join a room on their phones. Each phone computes a different part of the image. The presenter assembles the returned pixels and can highlight anyone’s contributions.

**[Open CrowdCompute](https://crowdcompute.vercel.app/)** · [Create a room](https://crowdcompute.vercel.app/studio) · [Run locally](#start-on-windows) · [Online checks](docs/Online.md) · [Local benchmarks](docs/Validation.md)

![The CrowdCompute model picker comparing a teapot wireframe with its glazed 3D render](docs/home.png)

## Use the public app

1. Open [CrowdCompute](https://crowdcompute.vercel.app/) in a desktop browser, pick a model, and select **Create a room**. Try 512 × 288 for a small group.
2. Select **Copy invite** and send the room link to your friends. They can open the link over cellular data or any internet connection that supports secure WebSockets. They can also scan the QR or choose **Join a room** on the homepage and type the six-character code. No sign-in or app installation is required.
3. Each person chooses **Join** or **Watch only**. Start the render when at least one contributor is ready. The public lobby gives you three minutes to start. Each volunteer has a separate 90-second budget from the moment they join.
4. Keep the original presenter tab open. Open **Projector view** for a read-only display. Try **Spotlight**, then **Freeze** and **Request close-up** after the first pass is complete.
5. Press **Finish** and wait for **View result**. **Copy result** shares the image and aggregate statistics for 15 minutes, even after the presenter leaves. Save the PNG and evidence for a permanent copy.

Share the invite from inside the room. Sending the studio address opens a new room for the recipient.

The catalog has three built-in scenes. Drag the divider on the home page to compare the wireframe with the finished material. The preview files are for browsing only. Every room starts with an empty image.

| Scene | What the renderer computes |
| --- | --- |
| Ceramic teapot | A 44,112-triangle mesh with a glazed surface, a curved handle and a spout |
| Trefoil knot | A continuous 38,400-triangle surface with depth-tested crossings |
| Chrome orbit | Ray-traced chrome spheres and a mirrored floor lit by two digits you choose |

## Start on Windows

With Node.js 22.18 or later installed, double-click **Start-CrowdCompute.cmd** in the project folder. On a fresh copy it installs locked dependencies and builds the app. The first installation needs internet access. The launcher opens [CrowdCompute on this computer](http://127.0.0.1:4173/). Keep its console open and press Ctrl+C there to stop the server. Rerunning the launcher reuses a running local CrowdCompute server on the same port.

If another app uses port 4173, open PowerShell in the project or extracted event folder. Choose a free port, then launch again. This setting applies to the current terminal.

```powershell
$env:CROWD_LOCAL_PORT = '4174'
.\Start-CrowdCompute.cmd
```

To clone and run from PowerShell, choose your project directory and run these commands. Run the build again after editing source files.

```powershell
git clone https://github.com/kg290/CrowdCompute.git
Set-Location CrowdCompute
npm.cmd ci
npm.cmd run build
npm.cmd start
```

The tested runtime was Node.js 22.23.3 on Windows. npm scripts also work from other shells using `npm` in place of `npm.cmd`. The app serves all its own scripts, fonts and images.

### Take the demo offline

On Windows x64 with PowerShell 7 and an official signed Node.js installation, run `npm.cmd run pack:windows` after `npm.cmd ci`. It builds the site, checks the installed runtime against its upstream release, fetches its license and creates a ZIP under `artifacts/windows-*/`. This packaging step needs internet access. Extract the ZIP before the show. The event folder has its own runtime, app and replay verifier. It can run without npm, internet access or an installed copy of Node.js. Local sharing still needs a network connecting the phones and presenter.

## Try it on one computer

1. Pick a model and finish, then select **Create a room**. Leave **512 × 288** selected for a first run.
2. Select **Open contributor window**. Arrange both windows side by side so both remain visible. If pop-ups are blocked, copy the invite into a separate browser window.
3. Select **Join** in the contributor window. After it tests its renderer, select **Start render** on the presenter.
4. Select **Show my work** in the contributor window. Pick the requested badge on the presenter and press **Spotlight**. The highlighted regions come from that browser’s accepted tiles.
5. Once coverage reaches 100%, select **Freeze**, click a detail, pick a volunteer and choose **Request close-up**. The volunteer can inspect the new detail before pressing **Release to projector**. This extra image is excluded from the score.
6. Select **Finish**. Wait for the check status, then save **PNG** and **Evidence JSON**. **View result** opens the image and aggregate result. The public result stays available for 15 minutes after publication. A locally hosted result also requires the local server to stay running.

For a quick local render without a room contributor, choose **Try solo** and then **Run 15s solo**. This uses a separate rehearsal mode and may draw significant power.

## Invite phones

For the hosted app, [use the public invite](#use-the-public-app). The steps below are for a local Windows or Node.js server. Its initial `127.0.0.1` link works on the presenter’s computer only.

1. Connect the presenter and phones to the same **trusted** network. Choose **Share on Wi-Fi** and then **Enable Wi-Fi** in the lobby. A new QR code points to a temporary guest listener for this room.
2. Scan the **updated** QR code with a phone or open the displayed address in its browser. If using the full site, **Join a room** also accepts the six-character code. A room code works only on the server that created it.
3. Ask people to pick **Join** or **Watch only**. Keep the host page open. Open **Projector view** in a separate window on the second display. The projector cannot control the room.
4. Start with one or two volunteers. Invite more people as the image fills in. The room accepts new contributors during the first 60 seconds of a live show. Tap the room code on screen to show the current QR.

The temporary Wi-Fi link uses plain HTTP and phones should expect CPU rendering. Use it only on a network you trust. The app makes no firewall changes. If a phone cannot connect, check that it is on the same network, that the QR no longer points to localhost and that the network allows devices to communicate. Some venue networks isolate clients. Try your own trusted hotspot or a properly hosted HTTPS origin. If several network adapters are active, set `LAN_ADDRESS` to the presenter's private IPv4 address before starting the app. The Wi-Fi option requires a detected private IPv4 address.

A volunteer can choose **Light** for one tile at a time with rest between tiles. **Pause** and switching away halt the worker. Returning requires **Resume**. **Stop** ends participation immediately. Previously submitted tiles can still be acknowledged. The 90-second limit starts when a volunteer joins and includes time spent waiting or paused. Phones may warm up and use battery and data. No account, participant name, mic or camera permission is needed inside the site.

## Present a live render

<p>
  <img src="docs/projection.png" width="78%" alt="The projector showing the teapot at 50.1 percent coverage">
  <img src="docs/phone.png" width="20.25%" alt="A volunteer’s view of their 391 credited tiles from the same room">
</p>

The projector shows every accepted tile. Each phone shows its own pixels in the same image coordinates.

The show clock starts at **Start render**. Settings lock for that image.

| Time | What happens |
| --- | --- |
| 0–60 s | The stage accepts unique contributions. The first pass fills missing areas. Later passes refine the picture. |
| 60–65 s | Assignment stops and work already on the way can settle. The stage freezes at the cutoff. |
| 65–81 s | If the first pass is complete and an eligible volunteer remains, pick a detail for a 4× close-up. Ask them to release it promptly. The relay can try another volunteer if needed. |
| By 90 s | The room ends automatically. Independent checks may still be running. Save the image and evidence after checking the status. |

**P** hides or restores controls, **F** toggles full screen, **S** spotlights the chosen volunteer, **X** freezes, arrow keys move the detail, **Z** requests the close-up and **E** finishes. Shortcuts are inactive inside a dialog or form field. Choose **Projector view** to keep controls off the audience screen.

Keep the original presenter window alive. Closing or reloading it ends the room. The read-only screen gets smaller live previews, then the full result. Use the presenter itself in presentation mode for the highest-resolution live view. The result link expires automatically. Closing a local server clears its in-memory rooms and results. The public site keeps published links available independently of the presenter tab.

## Measure and verify

- **Live show** measures accepted samples over five seconds, first-pass coverage and average samples per pixel. Active counts sessions with recent accepted work. Total counts sessions credited at least once. Multiple sessions can share one physical device.
- **Four passes** fixes the workload at 32 samples per pixel. At 1024 × 576 this means 2,304 tiles, 18,874,368 pixel samples and 9 MiB of accepted RGBE data. **Assign one tile at a time** switches off adaptive batching for a controlled test.
- **15s comparison** compares a warmed local browser renderer with the same scene distributed for 15 seconds. Run and accept the solo baseline before the group trial. Changing settings clears the baseline. A ratio below one means the group delivered less work. Check both coverage and image quality before quoting a result.

The host checks at least one tile per contributor and a random sample of the rest. A provisional or withdrawn result is unsuitable for a speed claim. Missing regions are marked on screen and black in the export. Keep the JSON private if it contains a laptop description you entered. The public result contains the image, aggregate metrics and status.

Replay an exported run from the project directory. Replace the example path with the actual file.

```powershell
npm.cmd run verify -- ".\run.json" --pixels
```

The verifier checks the event log, uniqueness, timings, coverage and counters. With `--pixels` it renders every accepted contribution again on CPU and compares the composed image with the PNG in the export. Look for `completion`, `interrupted`, `verdict` and `pixels.pass`. A full replay takes longer for high-resolution or heavily refined scenes. It checks consistency of the recorded data. It cannot establish where a device was, how many physical phones participated or whether an organiser fabricated an entire run.

## Server options

The [public deployment](docs/Online.md) runs the site and WebSocket relay on Vercel with a dedicated PostgreSQL database. For local use, a single Node.js process serves the built app and the WebSocket routes `/host` and `/guest`. The original host connection controls its room. The optional Wi-Fi listener admits guests to a single room. All modes use the built-in scene catalog and accept no uploaded models or executable workloads.

| Option | Use |
| --- | --- |
| `npm start` | Binds to `127.0.0.1:4173` by default. `HOST` and `PORT` override the bind address and port. |
| `npm run lan` | Exposes the full app, including room creation, on all interfaces by default. Use only for a trusted rehearsal. Prefer the room-specific Wi-Fi button for phones. |
| `CROWD_ORIGIN` | Set to the exact external origin including scheme, without a path, when serving through a reverse proxy. Forward the site and both WebSocket upgrades to the same process. |
| `TLS_CERT` and `TLS_KEY` | Paths to a certificate chain and matching private key for direct HTTPS. Keep private keys outside the checkout. |
| `GET /api/health` | Returns the server identity, status and renderer revision. |

When self-hosting a single relay, use a trusted HTTPS origin, send WebSocket upgrades to that process and set the proxy timeout longer than the show. Keep the upstream private and apply appropriate capacity limits. Check the QR and certificate trust on actual phones before presenting. WebGPU is probed inside a worker on supported secure origins. It must return correct pixels and win calibration. Otherwise the browser uses its CPU worker. Device loss triggers CPU recovery.

## Development checks

Run `npm ci` and `npm run build` first. Node tests require no browser. Browser tests use installed Chrome by default. For mixed-engine tests install Playwright’s Firefox and WebKit binaries with `npx playwright install firefox webkit`. Set `PLAYWRIGHT_BROWSERS_PATH` first to keep the browser cache on a particular drive. Generated logs, screenshots and run exports go under `artifacts/`.

| Command | Coverage |
| --- | --- |
| `npm test` | Rendering, composition, leases, transport, timing, evidence and rejection tests |
| `npm run format:check` | Prettier formatting. `npm run build` also type-checks the whole project. |
| `npm run test:public -- https://crowdcompute.vercel.app` | Run a single real room on the deployed site with two volunteers and a projector. Check the HTTPS invite, secure WebSockets, consent, stop and rejoin, receipts, close-up pixels, replay and downloaded PNG. |
| `npm run test:recovery` | With a disposable loopback PostgreSQL configured, disconnect a frozen presenter and verify the studio, guest, projector and public PNG. See [Online checks](docs/Online.md). |
| `npm run e2e` | Two contributors, QR decoding, projection, late join, Stop, handoff, publication and full replay. Set `ENGINE` to `chrome`, `edge`, `firefox` or `webkit`. |
| `npm run layout` and `npm run accessibility` | Responsive geometry, interactions and automated WCAG 2.1 A/AA scans |
| `npm run drills` | Recovery, participation boundaries, room isolation, interrupted verification, withdrawal and UI regressions |
| `npm run gpu` and `npm run gpu-loss` | Real WebGPU versus CPU, then forced device loss. The loss test deliberately biases its own calibration so it exercises GPU recovery. |
| `npm run load` | Synthetic WebSocket traffic, 25 departures and 320 withheld acknowledgements |
| `npm run crowd` | 100 synthetic participant connections, each with a real production browser worker, 25 departures and full CPU replay |
| `npm run benchmark` | Two guests with adaptive and fixed assignments, plus a separate 15-second solo comparison |
| `npm run scale` | Five rounds each of 1, 2, 5 and 10 browser contributors plus fixed batches at 2. Reports every run and performs full replay. |
| `npm run rehearse` | Three complete timed shows. Set `MIXED=1` for Chrome, WebKit and Firefox. |

For `e2e` and `rehearse`, `TEST_HTTPS=1` loads a local test certificate and key at `artifacts/localhost.pem` and `artifacts/localhost.key`. Only those isolated Playwright tests ignore certificate errors. No certificate is required for ordinary loopback runs.

Read [Validation](docs/Validation.md) for measured results and limitations. The [original build plan](docs/CrowdCompute-Plan.md) and [stage card](docs/CrowdCompute-Stage-Guide.pdf) describe the event concept. This release opens on a bright ceramic scene. Choose **Chrome orbit** to use the audience-chosen digits from the original stage script.
