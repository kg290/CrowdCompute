# CrowdCompute implementation plan

**Goal** — A presenter can collect real phone-rendered tiles into one picture and export independently checkable evidence.
**Spec** — [Approved show and engineering plan](../../CrowdCompute-Plan.md).
**Stack** — TypeScript, Vite, Node 22, WebSocket, Canvas, Web Workers, WebGPU.
**Global constraints** — Visible, explicit 90-second participation. Fixed local code. One scene per run. Credit only accepted work. Keep host control on the creating connection. Never fill gaps on stage.

## Tasks and gates

- [x] 1. Write order, clipping and duplicate tests. Implement src/shared.ts, src/render/{cpu,pixels}.ts and src/film.ts. Reconstruct the same pixels in reverse with retries. Run npm test.
- [x] 2. Challenge server/scheduler.ts, server/room.ts, server/app.ts with bad messages and reconnects. Test a real WebSocket pair. Enforce a lease per batch, per-tile stage ACKs and bounded forwarding. Serve the built app from the relay.
- [x] 3. Exercise host, guest and spectator across distinct browser contexts. Build src/stage.ts, src/guest.ts and browser workers. Confirm no work before consent and inspect private versus public controls. Test late arrivals, spotlight, pause, Stop and lost connections.
- [x] 4. Test a held close-up, replacement and independent quality failure. Add src/check.ts, result expiry and scripts/verify.ts. Recalculate counters from the exported JSON and compare PNG pixels with a CPU rerender.
- [x] 5. Run GPU parity, loss, CPU fallback and local comparison tests. Integrate src/render/gpu.ts and the solo rehearsal path. Benchmark separate from live use.
- [x] 6. Run npm run build, npm test, npm run e2e, npm run load. Inspect phone and projector at multiple sizes. Rehearse through the cutoff and public result page. Record measured results, unanswered hardware questions and launch steps in README.md.

These checkboxes cover local engineering and automation only. Physical phones, the venue network and a public host remain field checks. See [Validation](../../Validation.md) for the distinction.

## Interfaces

A Scene specifies geometry, light, sample seed and full dimensions. A Tile specifies a global rectangle and zero-based pass. The scheduler gives each attempt a fresh id. Workers send the version and run with packed RGBE bytes. Only the stage turns a tile into accepted work. The relay replays unacknowledged packets. Guests only receive their own work and small status messages. Optional spectators receive a downscaled stage image.

## Review focus

Check stale and duplicate credits, room authority, hidden or expired participation, unbounded pending data, and false claims from failed verification. Use separate browsers and synthetic loads where hardware is unavailable. Keep venue and device tests listed separately.
