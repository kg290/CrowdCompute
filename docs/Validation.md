# Local validation

Tests run on 27 December 2026 used one Windows computer with an Intel Core i7-13700HX. Measurements count browser sessions. Physical phones and venue networking still need field tests.

## How much does a second contributor help?

Run `npm run scale` after the build to reproduce this test. Every run used the ceramic teapot, seed 42, clay finish, 1024 × 576, four passes of eight samples and fresh browser contexts in Chrome. The order rotated each round. Each browser chose a CPU worker or WebGPU during warm-up. All 25 images had full coverage, exactly 2,304 unique tiles and 18,874,368 accepted samples. All passed independent full-image CPU replay.

Times in milliseconds measure dispatch through composition of the last accepted tile. Each row gives all five attempts.

| Sessions | Batching | Run 1 | Run 2 | Run 3 | Run 4 | Run 5 | Median |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | Adaptive | 3508.8 | 3771.7 | 2956.8 | 3579.5 | 7622.9 | 3579.5 |
| 2 | Adaptive | 2170.1 | 2548.0 | 2417.8 | 2062.1 | 2090.4 | 2170.1 |
| 5 | Adaptive | 2798.4 | 2437.5 | 3076.0 | 2654.4 | 2219.4 | 2654.4 |
| 10 | Adaptive | 2010.7 | 2458.1 | 4024.7 | 3861.5 | 3843.4 | 3843.4 |
| 2 | Fixed | 4332.7 | 2855.1 | 3133.1 | 3985.0 | 3130.9 | 3133.1 |

Two adaptive sessions finished fastest by median time. Adaptive batches beat fixed single-tile assignments in all five two-session pairs. Both two-session configurations used CPU throughout. The larger groups shared the same local processor and graphics hardware and sometimes selected different backends. The slowdown at five and ten sessions cannot predict how independent phones will behave.

A separate `npm run benchmark` trial gave two browser sessions 15 seconds to match the same laptop’s direct local renderer. They delivered 164,904,960 samples, 17.9% of that solo run. This comparison uses the fastest locally calibrated backend, including the option of a CPU worker pool. It asks a different question from adding a second guest to a room. No phone-versus-laptop speed claim follows from either experiment.

The comparison used a 512 × 288 teapot and a 16-worker local CPU pool. The solo trial produced 923,426,816 samples. Eight room returns arriving after the cutoff were rejected. Earlier same-machine trials yielded ratios of 7.4% before the relay update and 10.3% during other test activity. The different workloads on the laptop rule out a controlled comparison between revisions.

## Three 90-second shows

The rehearsal used Chrome, WebKit and Firefox with local HTTPS and secure WebSockets. A Light volunteer began each show. Two Normal contributors joined at six and twelve seconds. A volunteer requested a spotlight and released a held close-up. The presenter stopped scoring at 65 seconds and closed the session at 90 seconds. All three shows had full coverage and no rejected or retried tiles.

| Scene | Pixels | Accepted tiles | Pixel samples | CPU replay mean error |
| --- | --- | ---: | ---: | ---: |
| Ceramic teapot, clay | 1920 × 1080 | 17,693 | 143,878,144 | 0 |
| Trefoil knot, lagoon | 1024 × 576 | 18,597 | 152,346,624 | 0.000008 |
| Chrome orbit, violet 85 | 1024 × 576 | 20,092 | 164,593,664 | 0.001016 |

The mean error is measured per channel on a scale from 0 to 255. All three 99th percentile errors were zero. The close-ups are separate unscored renders. The presenter took 180, 189 and 204 spot checks respectively. The full replay subsequently recomputed every accepted event from the data in the export.

## End-to-end evidence

- Chrome, Edge, Firefox and WebKit passed the HTTPS room test. It decoded QR codes, paused scoring when the only volunteer stopped, admitted a late joiner, matched the released close-up across screens and replayed the final image.
- One Android 14 emulator running WebView 113 supplied all 259 accepted tiles in a 256 × 144 room. It produced 1,908,736 samples, full coverage and an exact replay. Home paused rendering. Returning left it paused until Resume. Stop ended work.
- 100 synthetic participant connections in one Chromium browser each used a production CPU worker. All 100 earned credit. After 25 left with 47 unfinished assignments, the rest completed all 2,304 unique tiles in a four-pass Chrome orbit render. CPU replay matched exactly.
- A separate transport test withheld 320 acknowledgements. The relay resent the data, and the presenter discarded all 320 duplicates. All 25 abandoned assignments were reissued within 62 ms in that loopback run.
- GPU parity checks included the 2,304-tile workload for each of the three models. The worst mean absolute channel error was 0.129 and the worst 99th percentile error was 3 on an 8-bit scale. The separate forced-device-loss drill confirmed recovery on CPU.
- The live Windows instance was checked using its real contributor pop-up. One local guest delivered 720 tiles. Spotlight, close-up release, download and the independent replay passed. The result download matched the PNG in the presenter export byte for byte.
- The extracted Windows event ZIP launched from a directory with spaces and without Node or npm on the executable search path. The bundled runtime rendered through the browser and replayed all 251 contributions from that run with zero pixel error.
- The local checks covered 56 Node tests, 12 browser failure drills, nine viewport sizes from 320 to 1440 pixels wide and automated accessibility checks across 12 views. Automated scans cannot replace hands-on assistive technology testing.

## Field checks

Try two independent phones on a trusted network first. On an event origin, check HTTPS, WebSocket upgrades, load time, thermal behavior and Pause on actual Android and iPhone hardware. Record late joins, cellular reachability, total bytes, incomplete pictures and disconnects. Repeat with larger groups only after confirming comparable image quality and consent behavior. A room code identifies a room, and the UI counts contributing browser sessions.
