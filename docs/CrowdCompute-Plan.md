# CrowdCompute

## One room. One hundred phones. One shared render.

**Final build plan · Hackathon edition · 27 December 2026**

> Everyone in this room, take out your phone. We're going to build a supercomputer together, right now.

One link turns a room of volunteers into a temporary rendering cluster. A complex 3D image takes shape on the projector. Guests can join halfway through and see the exact part their device is computing. As the crowd grows, everyone can see whether the room is producing more finished work per second.

In the proposed 90-second show, the projector displays **one uninterrupted picture**. A small group starts, the rest of the room joins, and the image fills in and sharpens. A final contribution view shows the people behind the picture. Measure laptop comparisons separately during rehearsal.

**Decision.** Build one excellent distributed renderer first. Make the rendering task replaceable inside the codebase. Open up additional workloads only after the first public benchmark. This document specifies a proposed design. All budgets, timings and acceptance gates below are targets or arithmetic examples.

### What must be true

1. Someone with an ordinary phone, a link and no account can knowingly contribute, see a result and stop.
2. Every phone can locate its currently assigned region and see the pixels it returned. A judge can identify a contributor, interrupt a transfer and see the real outcome.
3. A third party can rerun the workload from the recorded settings and check the counts. The projector never credits work it did not receive.

Assume one developer, one laptop driving a projector, a public HTTPS endpoint, and a mixed audience. Rehearse first with two phones, then five. Treat 25 and 100 as successive scale targets. Never promise a particular turnout or speedup.

## 1 · Where to compete

| Approach | What people would remember | Decision |
| --- | --- | --- |
| Open compute platform | Anyone can submit a job to strangers' devices. | Defer. Safely running arbitrary jobs, handling private inputs and validating outputs would dominate the build. |
| Live contest against a laptop | Two timed trials produce a comparison. | Keep as an optional benchmark. It divides attention and makes people wait while the laptop runs. |
| One shared render | Everyone can point to their part of a picture that only exists because the room computed it. | **Ship this.** Keep late arrivals useful by letting each additional pass improve the image. |

Three projects set the bar. Ravana already lets phones join by QR and render pieces of an uploaded model. [Ravana project](https://github.com/simonknowsstuff/ravana) · [Rendering worker](https://github.com/simonknowsstuff/ravana/blob/9d352c6350a6af6a34b3e94c24f64e7ef00b38b1/client/src/workers/raytracer.worker.ts#L191-L204)

WASMHive already shows a distributed path tracer with repeatable tiles and workers joining mid-render. [WASMHive showcase](https://github.com/WASMHive/WASMHive-Runtime#-showcase-distributed-path-tracing)

SwarmCloud already has opt-in limits, multiple workloads, recovery, attribution and published trials. Its reported three-device improvement came from a queue simulation, a different job from this rendering test. [SwarmCloud benchmarks](https://github.com/Yumekaz/SwarmCloud#does-distribution-make-it-faster)

**Our claim to earn** is a fast, public, mixed-phone rendering experience with visible individual contributions and reproducible measurements under real departures. Reserve comparisons with another product for matched hardware, output quality, inputs and timing boundaries.

## 2 · The 90-second show

| Elapsed | What the audience experiences | Host action |
| --- | --- | --- |
| 0–10 s | Deliver the opening line. Display a QR and a short URL with a room code. Anyone can choose **Join** or **Watch**. | Invite the front row to start. Ask a judge for two digits and a colour. Lock the rehearsed resolution and scene. |
| 10–22 s | The first phones put real pieces onto a blank canvas. A marker on each phone shows where its assigned tile belongs. | Start as soon as the scene is locked and a worker is ready. Show the first useful results. |
| 22–45 s | “Everyone else, join in.” New volunteers get work immediately after calibration. More regions appear and reflections sharpen. | Never reset the picture. Point to the five-second work rate as people arrive. Leave admission open throughout the render. |
| 45–60 s | A volunteer taps **Show my work**. Their actual contributions light up while everybody keeps computing. | Select their badge and show its footprint briefly. Return to the full image. |
| 60–65 s | The current image settles. Each phone can inspect its contribution map. | Stop new assignments at 60 seconds. Accept outstanding work until 65 seconds, then freeze the picture and counters. |
| 65–82 s | Optional close-up. The judge picks a detail. Only one volunteer has its new magnified render until they send it. | Say “Tap Release.” Show the detail or a real reassignment. If the first pass is incomplete, use this time to show the actual coverage instead. |
| 82–90 s | The room sees its finished work, contributing sessions and a link to the result. | End all phone work. Save the image and evidence. Mark missing regions and pending checks honestly. |

The invitation in waves is for the presenter. Admit every willing participant immediately while the render is open. If all 100 arrive together, describe what is happening without staging two groups. Never throttle the first group to exaggerate acceleration. At 60 seconds switch new visitors to Watch. Keep the optional close-up available only to volunteers with enough time left on their consent.

### A scene worth watching

Use a dark studio, a loop of polished metal spheres, a reflective floor and two oversized illuminated digits. A judge choosing **42** and amber changes the actual light panels, the reflected digits, the colour of the highlights and the arrangement of spheres. The code must appear in the geometry and reflections. A text overlay would undermine the demonstration.

Begin with spheres, planes and rectangular light strips. Use a fixed camera, bounded reflections, jittered samples and soft shadows. Keep the silhouette readable at low quality. Have the phones generate the scene locally from the same small parameter set. No crowd download of a large mesh or textures.

### Three screens, three jobs

- **Projector.** Give the image at least 80% of the screen. Show active contributors, useful samples per second and image coverage. Keep the join code visible. Newly returned tiles briefly glow at the edges. The selected badge outlines its contributions across passes. Shared tiles can have several contributors.
- **Phone.** Explain battery and data use before joining. Show a badge such as Mint 07, the CPU or GPU mode, and a miniature grid matching the projector. Outline the current tile while it computes. Label its row, column and pass. If the device works on a batch, outline the batch. Show the actual returned pixels enlarged and mark the location filled only after the stage acknowledges it. Keep the last accepted tile visible between jobs. Include **Stop** throughout and a private map of every contribution. Only the host-selected volunteer can trigger a public spotlight.
- **Operator.** Give the presenter private controls for opening the room, locking settings, starting the render, selecting a volunteer, ending the session and exporting. A public projector URL grants no control. With one screen, use host-only keyboard shortcuts and a clean presentation view.

### The volunteer reveal

This is a separate, unscored task. Select a small region in the crowd image. Recompute it at 4× linear magnification into a fresh 64 × 64 result, using new sample positions. Keep the original picture visible behind a separate empty close-up frame. The volunteer sends only a ready signal until they press **Release**. The relay then forwards the actual pixels. Show the same badge and patch on both screens.

For this separate task allow up to four seconds to compute and five seconds to hold, overriding the standard lease. If the volunteer disconnects or times out, cancel that attempt, show the handoff and give another phone one automatic-release attempt. If nobody is available, show **No contributor available**. Do not fill the frame locally. A release demonstrates the data path. It does not authenticate every computation.

## 3 · How the system works

**Recommended starting stack.** A TypeScript browser app built with Vite, one Node.js process serving the site and secure WebSockets, a dedicated Web Worker running a TypeScript reference renderer, and a WebGPU compute shader for supported devices. Use a canvas to present the accumulated image. Introduce a compiled CPU renderer only if profiling justifies maintaining it. Keep the first room in memory.

| Component | Owns | Failure behaviour |
| --- | --- | --- |
| Stage browser | Scene selection, timing, accumulation, throughput, attribution and export | Stop the live run if the stage reloads. Invalidate a timed comparison if hidden. |
| Public relay | Room admission, work queue, leases, result checks and routing | Never renders scored pixels. On process loss end the session visibly. |
| Participant browser | Capability probe, bounded rendering, tile preview, opt-out | Stop scheduling when hidden. Expired assignments can go to another phone. |
| Shared workload definition | Geometry, sampling rules, pixel format, calibration scenes and image checks | Reject mismatched versions before work starts. |

**Connection.** Use a single public origin with HTTPS and WSS so guests can join from venue Wi-Fi or cellular. Put the relay near the venue, avoid idle shutdown and prewarm the service. Keep host credentials separate from the audience link. Send pixel results only to the stage. Every other client gets small status messages. No peer discovery, router configuration or device certificate installation on stage.

**What makes participation useful.** Each phone downloads the renderer once. The relay sends a small scene description and tile assignments instead of repeatedly sending the model. The phone computes its own rays independently. It can take the next available job without waiting for all the other phones to finish a pass. Limit how far refinement can run ahead of missing regions to two passes, and prioritise incomplete areas. Use the same preloaded scene on every device.

**Device path.** After Join, run a tiny reference image in the actual worker. Check GPU availability, adapter, device, shader compilation, dispatch, readback, accuracy and elapsed time. Pick the faster passing path for the participant's selected limit. Default to one CPU worker if WebGPU fails. On device loss, abandon the current attempt and retry on CPU after a check. If both fail, offer Watch. Share only the backend and performance bucket needed for scheduling.

WebGPU availability varies and requires a secure context. Check it in the worker itself and handle device loss. [MDN worker access](https://developer.mozilla.org/en-US/docs/Web/API/WorkerNavigator/gpu) · [Adapter selection](https://developer.mozilla.org/en-US/docs/Web/API/GPU/requestAdapter) · [Device loss](https://developer.mozilla.org/en-US/docs/Web/API/GPUDevice/lost)

### The job contract

1. **Freeze the inputs.** Record renderer version, judge input, virtual camera, resolution, sampling schedule and reflection limit. Every attempt at the scene has a separate run ID. Derive randomness from the shared scene seed, global pixel coordinates, sample index and bounce. Exclude device, run and attempt IDs from sampling.
2. **Split the work.** Start with 32 × 32 tiles and eight samples per pixel per pass. Clip edge tiles. Visit all tiles in a repeatable shuffled order before issuing another pass, allowing overlap for slow returns. Prefer missing first-pass tiles. Each result carries the tile's mean linear colour, packed into four bytes per pixel using RGBE. Average by sample count, then apply the same display transform on the stage.
3. **Balance the room.** Give each new worker one tile before refilling existing batches. Use recent completion times to group one to eight tiles into a single assignment targeting 250–500 ms. A faster device can do more work. Start with one in-flight batch per worker. Return complete tiles individually. Stop issuing batches when the stage or the worker's send queue backs up. The standard WebSocket interface needs explicit flow control. [MDN WebSocket](https://developer.mozilla.org/en-US/docs/Web/API/WebSocket)
4. **Recover.** The relay grants a temporary lease and a separate attempt ID. Start with a two-second lease, then allow three times recent end-to-end duration, bounded to 2–5 seconds. On disconnect, pause or timeout requeue only unfinished tiles. Reject stale attempts. A returning worker gets new work.
5. **Commit once.** The logical key is run, tile coordinates and sample interval. Check membership, active lease, renderer version, allowed bounds, format and exact byte length. Forward a valid tile to the stage and retain it until acknowledged. Resend on missing acknowledgement. Deduplicate at the stage and acknowledge duplicates without counting again. Credit a contributor only on first acceptance. A late result cannot alter a frozen count.

### Participation boundaries

Suggested join copy — “Help render this picture for up to 90 seconds. This uses battery and data and may warm your phone. Keep this tab visible. Stop anytime.”

- **Watch** does no render work. **Join** offers light or normal contribution. Light takes one tile at a time and waits at least as long as it just computed before requesting another. Display payload bytes and let participants stop immediately. Never accept user-supplied code, shaders, file paths or external scene URLs. Keep the workload fixed and validate all parameters.
- Use temporary badges, short-lived admission tokens, separate host authority and limits on message size, request rate and concurrent sessions. Keep the QR free of administrative secrets. No name, location, camera access in the page, persistent hardware identifier or raw device profile is required.
- Enforce a 90-second wall-clock deadline from consent on the relay and the phone. Stop, expiry, tab hiding and room closure halt new work and discard pending sends. Bounded GPU work already dispatched may finish. Require an explicit resume after hiding and fresh consent after expiry. Expire leases even if a browser never reports leaving. [Page visibility](https://developer.mozilla.org/en-US/docs/Web/API/Document/visibilitychange_event) · [Chrome page lifecycle](https://developer.chrome.com/docs/web-platform/page-lifecycle-api)
- Clear live session state on close. Save an anonymous run record on the presenter device. Provide a short-lived, read-only results link with aggregate statistics and the image only. Expire it after 15 minutes. Keep device-level event logs out of public results.

## 4 · Proving the result

### The live picture

The stage combines the received pixels. The audience does the rendering. No relay or laptop fills gaps. Start with a blank canvas and favour first-pass coverage. Then refine the same image until the scheduled cutoff. The optional close-up has a separate run ID and never enters the counters.

- **Active contributors** counts distinct browser sessions with accepted work in the last five seconds. **Total contributors** counts distinct sessions credited at least once during this run. Joining or opening a second tab cannot establish a physical device count.
- **Live rate** is the accepted pixel samples over the last five seconds divided by five. During the first five seconds label it as warming up. Show the early and late five-second rates only when both windows are complete and comparable. A late arrival joins the next available work without restarting the scene.
- **Coverage** is the percentage of pixels with at least one accepted result. At 100%, show average samples per pixel so the audience can see continued refinement. Keep missing areas obvious. Once the relay saturates, more contributors may have little effect. Report the measured rate even if it falls.

Choose a preset from the venue rehearsal and the initial cohort's calibration. For first-pass coverage within six seconds, plan for roughly 96 full tile returns per second at 1024 × 576, 24 at 512 × 288 or 7 including clipped tiles at 256 × 144. Choose conservatively before launch. Never change resolution halfway through a live run.

### Optional 15-second comparison for rehearsal

**Question.** In 15 seconds, how much useful work can the phones deliver to the projector compared with this laptop running the same browser renderer locally?

During rehearsal select the fastest correct laptop configuration from local GPU and a local CPU worker pool. Keep the laptop plugged in. Show its model and backend. Run local jobs directly without network waits. Warm both paths on a different scene. Discard all warm-up pixels. The relay never counts as a contributor. The laptop only displays and checks results during the audience run.

Choose one common resolution using the slower side's measured warm throughput. Start each run from an empty image. Add passes for the entire window, with no quality cap or artificially slowed baseline.

Use the same monotonic stage clock for both attempts, starting at local launch or the stage's send of the room start signal. Count the unique, valid work incorporated by that stage before its deadline. This includes dispatch, transfer, readback and composition. Record initial joining and calibration time separately.

- **Useful work** = sum of actual tile pixel counts multiplied by the number of newly accepted samples per pixel. A full 32 × 32 tile with eight samples adds 8,192 pixel samples.
- **Throughput** = useful work divided by 15 seconds. **Room ratio** = room throughput divided by solo throughput. A ratio of 0.8 means the room delivered 80% of the solo rate. Suppress the ratio if the baseline is zero or either trial is invalid.
- Display whole-image coverage alongside work. Exclude duplicates, expired results, checks and the volunteer close-up. Report contributing browser sessions separately from connections and independently counted physical devices. A person can open two tabs.
- Keep the first score provisional. Cancel the ranking on failed checks or missing logs. Tag interrupted runs and rehearsals plainly. A recorded rehearsal never populates live counters.

### The published benchmark

Use a finite run of four passes at 1024 × 576. Hold the seed, renderer, quality, sampling and output dimensions fixed. First test whether adding phones helps. Run the same job on one phone, then nested groups of 2, 5, 10, 25 and up to 100 real devices as available. Publish the curve, including the first point where adding devices stops helping. Compare the laptop alone, phones alone and laptop plus phones separately. For a final controlled comparison, change only the scheduler from fixed one-tile assignments to adaptive batches.

Start timing at dispatch. Stop after the last accepted pixel is incorporated. Mark any run that hits the consent deadline as incomplete and report coverage instead. For slower cohorts, repeat the whole series at a lower preset with fresh consent. Allow pauses for cooling. Rotate test order, report all five paired trials per setup, medians, range, device mix and errors. Distinguish warm render time from first-join-to-completion time.

**Success for a speed claim** requires exact coverage, matching image quality and a lower median completion time, winning at least four of five pairs. Publish the actual times and ratio. If that gate fails, show the live throughput experiment and the reliability results. Do not extrapolate the ratio to other rooms or applications.

**Image checks.** Use a small high-precision CPU reference and the same sample stream for correctness fixtures. Include black, bright highlights, partial tiles and grazing reflections. Compare the decoded, tone-mapped output. Initial gate on an 8-bit scale is mean absolute channel error at most 1 and 99th percentile at most 4, plus no visible seams. Calibrate on known-good fixtures before freezing the protocol. GPU arithmetic permits rounding differences. [WGSL floating-point rules](https://www.w3.org/TR/WGSL/#floating-point-accuracy)

Independently recompute selected pixels on the presenter after timing, outside the score. Retain a sample of at least one tile per contributor and at least 1% of accepted tasks. Recompute outliers at full-tile resolution. Compare the complete benchmark image against the reference offline. Spot checks give evidence of correctness and cannot prove that every client behaved honestly.

**At 90 seconds, close the worker session even if verification is pending.** The projector and result link say **Provisional** until the presenter finishes its independent checks. A separate host-only update can mark the result **Spot checks passed** or **Withdrawn**. Hide performance comparisons on failure or if verification is interrupted. The public page refreshes its status and expires after 15 minutes regardless. A clean spot check alone never justifies a full-job speed claim.

**Evidence bundle.** Export the scene parameters, renderer revision, backend choices, trial order, clock boundaries, redacted task events with pseudonymous IDs, accepted and rejected counts, latencies, bytes, final image and check outcomes. Include a replayable description of the run and a score recalculation from the event log. Never count measured browser sessions as verified physical phones.

### Capacity budget

| Fixed-work example | Calculation |
| --- | --- |
| One pass | 32 columns × 18 rows = 576 tiles |
| Four passes | 2,304 results and 18,874,368 pixel samples |
| One result | 32 × 32 × 4 bytes = 4 KiB |
| All four passes | 9 MiB into the relay and 9 MiB out to the stage, excluding protocol traffic and retries |
| Illustrative 100 workers, each returning 2 results/s | 200 results/s, about 6.55 Mbit/s per relay direction and 11.52 seconds of ideal processing time |

These figures describe the finite workload. The live show may produce more or fewer passes. Measure venue throughput and data per participant. If the stage connection cannot keep up, slow assignment, record the bottleneck and select a lower preset for the next run. For sustained congestion test more samples per result on the next run to increase useful computation per byte.

## 5 · Build in this order

Each row is a milestone. Advance on evidence. For a short hackathon, get through the two-phone reveal before spending time on GPU optimisation. If the deadline arrives then, present the smaller live experiment with its limits.

| Milestone | Deliver | Pass condition |
| --- | --- | --- |
| 1. One honest picture | Seeded CPU renderer, tile format, reference images and a local compositor. | Randomise tile order. Remove, retry and duplicate a tile. The result matches the reference and credits each key once. |
| 2. Two real phones | Public link, Join and Stop, CPU workers, relay and a projected image. | With the laptop renderer disabled, each phone returns a visible region. Stopping both freezes progress. Rejoining finishes the picture. |
| 3. The shared picture | Private presenter controls, live rate, personal tile maps and a visible spotlight. | Join halfway through a render. The picture stays in place. New contributors can locate their current and accepted tiles. |
| 4. Evidence and reveal | Volunteer close-up, quality checks and log export. | The close-up waits on the phone. A disconnect triggers a visible handoff with no double credit. Recalculating from events reproduces each count. |
| 5. Acceleration | GPU kernel, CPU fallback, local multiworker baseline, adaptive scheduling and bounded queues. | Test real Android and iOS devices. Force GPU failure and vary phone speed. Retain only changes that improve measured work while passing image checks. |
| 6. Venue readiness | Mixed-device benchmark, failure drills, fallback and three uninterrupted dress rehearsals. | A new person can host using the stage card. A judge can repeat the experiment from the exported settings. |

### Acceptance tests

| Scenario | Target for rehearsal |
| --- | --- |
| First visit | At least 9 of 10 supported phones return a first calibration tile within 10 seconds of Join on the test network. Record the failures and unsupported devices. |
| Dropout | Close 25% of active tabs mid-job while others remain. Every abandoned task becomes eligible for reassignment within five seconds. Finish the finite job with no missing or double-counted results. |
| Faulty result | Submit a wrong-size tile, stale attempt, duplicate and wrong run. Reject all four. Inject plausible bad colours to test the independent quality check. |
| Consent | Confirm no render work before Join or in Watch. Stop, hiding and expiry prevent new batches. Reloading never silently resumes computation. |
| Scale | Start with 2 and 5 physical phones, then 10 and 25 as available. Separately load-test 100 simulated clients, a burst of simultaneous joins and slow stage consumption. Report real device counts only when witnessed. |
| Legibility | A reader at the back of the room can read the join code, work rate, coverage and badge. The image and symbols communicate status without relying on colour alone. |

### Live contingencies

- **Few volunteers.** Use the small preset and a real two-phone handoff. With just one, demonstrate release. With none, label the display **Solo only**.
- **Poor venue network.** Test both venue Wi-Fi and cellular before presenting. Keep a backup uplink for the laptop. If the relay goes down, show an explicitly labelled rehearsal replay or local solo render. Start a new room only after recovery.
- **A phone locks or gets hot.** Let it leave. Reassign outstanding work to another volunteer without resetting the picture.
- **Slow or incomplete image.** Show actual progress and uncovered regions. Keep the number that was measured. Change settings only before a fresh run.
- **Short on build time.** Cut the optional close-up, hosted result sharing and secondary workloads first. Keep consent, real browser computation, live tile maps, retry logic and accurate measurement. If using CPU only, label the mode.

## 6 · What comes after the demo

First test the pitch with three independent hosts at a college event, an engineering meetup or a classroom. Give them the link and the cue sheet. Track time to first contribution, fraction of successful joins, host intervention, repeat sessions and whether a second event is booked.

Try a paid pilot for a branded show with a custom scene, rehearsal and downloadable group poster. Keep participant access free. Treat a second paid booking as stronger evidence than applause. If organisers cannot run the event independently, improve setup before adding subscriptions.

Only after the renderer is reliable, exercise the same scheduling and evidence system with a second trusted workload, such as estimating waiting times in a queue through independent simulated trials. Keep the workload interface small — define the input, partition it, compute a batch, check the output and combine the results. No public code execution, GPU marketplace or private file uploads in the first release.

**First development task.** Choose a two-digit scene, generate its reference image, split it and show that out-of-order results reconstruct it exactly once. The next task is getting one real phone to supply a missing tile. Everything on stage depends on that exchange.
