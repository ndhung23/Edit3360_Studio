# Embroidery pipeline audit

## Scope and target

Audit performed against the supplied `right (6).png` and the EZStitch
`right_6_ORD_20261208_044637_5DB7A8 (1).DST`. The target is the stitch map and
needle coordinates in the DST, not a CSS or canvas rendering change. The image
is 90 mm wide in the comparison. Keep source colors and proportions; fabric
white should remain unstitched where the reference leaves the face open.

## Current architecture

1. `src/app/page.tsx` imports raster, DST, SVG, and EMB data and owns design
   state. Raster and EMB preview paths call `/api/import/raster`; digitizing
   runs `digitizeDesign` in `src/workers/digitize.worker.ts`.
2. `src/lib/server/rasterTracer.ts` resizes the raster, quantizes core colors,
   floods the exterior background, extracts mask contours, unions/simplifies
   them through Clipper2, assigns coarse `fill` / `border` / `detail` roles,
   and creates editable vector objects and layer stitch settings.
3. `src/lib/clipperService.ts` provides integer scaled polygon Boolean,
   offset, decomposition, overlap, and pull/push operations.
4. `src/lib/server/digitizer.ts` resolves auto styles, compensates geometry,
   removes underlying fill, orders objects by centroid, and dispatches to
   running polyline, medial-axis/raycast Satin with scanline fallback, or
   scanline Tatami. It also adds underlay and normalizes short/long movements.
5. `src/components/CanvasWorkspace.tsx` renders the coordinates stored in
   `DigitizedDesign`; its preview is not a separate stitch-generation path.
6. `src/lib/server/exporters/dstExporter.ts` encodes/decodes Tajima records at
   0.1 mm. `pesExporter.ts` creates a minimal PES/PEC stream. Both consume the
   same `DigitizedDesign`, but only DST currently has an in-project decoder for
   round-trip validation.
7. `src/__tests__/embroidery.test.ts` covers Clipper operations, common stitch
   cases, image tracing, DST round-trip, and selected embroidery invariants.

## Root causes found

- **Wrong object semantics:** raster tracing makes one contour set per color,
  then assigns roles from aggregate area/perimeter. It cannot tell a garment
  region from a thread region using color alone. This PNG has a transparent
  exterior and a large enclosed white face, so the old alpha rule kept the
  face as a thread object.
- **Excessive internal travel:** Tatami creates monotone scanline sections.
  An earlier shortcut joined any gap under 3.5 mm, even if it crossed outside
  the region; that shortcut is removed and containment is sampled at 0.5 mm.
  The later fill implementation also sewed connectors up to 18 mm between
  separate monotone sections whenever the straight chord stayed inside the
  polygon. That can draw conspicuous diagonal bars across several fill rows,
  bridge narrow waists, and visually obscure color boundaries. Section
  transitions now use short underpath stitches only when the entire connector
  stays inside the same shape; unsafe or disconnected transitions use travel
  records. Regenerate the sample to measure the new DST routing.
- **Fill-row topology matching:** the previous Tatami implementation paired
  adjacent rows solely by horizontal interval overlap. Ink/Stitch's open-source
  routed fill intersects angled scanlines with the polygon, then groups row
  segments into contiguous patches only when the swept quadrilateral is mostly
  inside the region. Tatami now samples that swept strip and requires at least
  90% interior coverage before two rows can share one serpentine section. This
  avoids stitching across concave gaps and holes; the imported sample still
  needs a regenerated visual/DST comparison.
- **Satin is inferred from a medial axis:** skeleton branches do not define a
  stable pair of satin rails by themselves. Before the latest patch, more than
  two branches sent the whole shape to scanline fallback. Branch paths now run
  as separate Satin columns with width filtering at junctions, but do not yet
  have hand-authored rail/rung semantics.
- **Auto Satin topology rule was too broad:** the raster tracer labels the
  connected black keyline network as a border; the average width rule then
  promoted the entire multi-hole network to Satin. The supplied Stichii
  comparison shows a similar 2.9 mm, ten-hole black region kept as Tatami.
  Auto now keeps border regions with at least three holes as Tatami; a manual
  Satin choice is still honored.
- **Ordering is local but incomplete:** Satin skeleton branches now use
  nearest-end routing and reverse direction when useful. Object ordering still
  ignores exact boundary entry points and trim strategy.
- **Optimization is post-generation:** current cleanup splits long movements,
  drops small/duplicate movements, but it does not optimize density, route
  around holes, detect all boundary violations, or compare coverage against
  intended color masks.
- **Validation gap:** tests confirm local invariants but do not yet report a
  complete quality profile (density, boundary deviation, jump distribution,
  coverage, and self-intersections) for the same reference design.

## Measured baseline

The supplied cleaned DST decodes to 8,071 sewn records, 30 jumps, and a
6.99 mm longest sewn movement. The old app export decoded to 16,062 sewn
records, 4,587 jumps, and 15.51 mm maximum movement. With the large enclosed
white face omitted and short Tatami joins enabled, the four-color raster
pipeline gives 9,974 sewn DST records, 2,273 jumps, and 488 movements under
0.3 mm. The follow-up arc-length Running engine produces 8,982 sewn records,
1,433 jumps, and 251 movements under 0.3 mm. Preserving separate Satin columns
on branched outlines then produces 9,267 sewn records, 1,412 jumps, and 249
movements under 0.3 mm on the same image. The configured maximum movement is
6.5 mm.

## File-by-file implementation plan

| File | Planned work | Risk / validation |
| --- | --- | --- |
| `src/lib/server/rasterTracer.ts` | Preserve mask topology, classify large enclosed fabric regions, report role/area inputs, test transparent and opaque cases. | Large intentional white fill could be mistaken for fabric; retain small white details and make the decision geometry-based. |
| `src/lib/clipperService.ts` | Add reusable geometry validation, boundary-distance, and robust path sampling helpers only where needed. | Avoid changing contour proportions; validate holes and self-intersections. |
| `src/lib/server/digitizer.ts` | Improve per-object routing, Satin column splitting/rails, Tatami scanline continuity, stitch length and underlay selection. | Most visual/production risk; retain manual style selection, test holes/concavities and compare needle coordinates. |
| `src/lib/server/exporters/dstExporter.ts` | Validate coordinate conversion, duplicate penetrations, jumps, color changes, bounds, and DST round trips. | Preserve machine record semantics and record count/bounds. |
| `src/lib/server/exporters/pesExporter.ts` | Validate quantization, jumps and color changes with a decoder or external fixture if available. | Current minimal PES format has no round-trip decoder here; avoid claiming machine compatibility beyond binary smoke checks. |
| `src/components/CanvasWorkspace.tsx` | Keep rendering the shared generated coordinates; only adjust if simulation reveals command interpretation bugs. | Do not create a visual-only approximation. |
| `src/__tests__/embroidery.test.ts` | Add geometry, coverage, route, style, export and reference-quality regressions incrementally. | Deterministic fixtures; no dependency on Downloads paths in committed tests. |
| `docs/digitizing-quality.md` | Maintain measured reference and before/after metrics with limitations. | Distinguish synthetic unit tests from actual sample measurements. |

## Compatibility and production risks

- DST does not contain reliable RGB thread values. Imported palette display is
  a convention and cannot be used to recover exact source colors.
- DST coordinate precision is 0.1 mm; sub-0.1 mm source differences can
  quantize to duplicate penetrations. Export and preview must share the
  quantized path when validating final output.
- DST has jump records but no universal explicit trim encoding. Trim strategy
  varies by machine/viewer, so do not equate jump count with trim count.
- Pull compensation intentionally moves needle coordinates relative to the
  vector boundary. Tests must assess stitch coverage and compensation limits,
  not require exact equality to artwork edges.
- A visually clean preview is not proof of sew-out quality. Fabric, stabilizer,
  thread, needle, and machine tension remain external variables.

## Incremental status

- Phase 1, audit and root cause analysis: complete.
- Phase 2, white/background semantics: explicit large enclosed-white omission
  remains available, while raster import in the editor now preserves enclosed
  white artwork to match the current VectorSVG reference.
- Phase 3, short same-shape Tatami joins: implemented and measured.
- Phase 4, cumulative arc-length Running engine with sharp-corner preservation:
  implemented and measured on the supplied sample.
- Phase 5, keep medial-axis branches as separate Satin columns instead of
  whole-shape scanline fallback: implemented; endpoint routing added but not
  yet measured. Explicit rail controls remain open.
- Phase 6, keep complex multi-hole keyline networks in Tatami during Auto:
  implemented from the supplied reference screenshots; manual Satin selection
  remains unchanged. Regenerated visual comparison is still required.
- Phase 7, route Tatami between separate scanline sections:
  implemented. A short underpath is used only for a direct connector proven
  inside the current fill polygon; unsafe transitions use jump/trim travel.
  The regenerated sample comparison is pending.
- Phase 8, validate Tatami row-to-row corridor topology using a sampled
  quadrilateral coverage rule informed by Ink/Stitch `pull_runs`:
  implemented. Threshold is 90%; sample comparison remains pending.
- Phase 7, stitch playback in 2D: added play/pause, restart, scrubber, live
  sewn-stitch counter, and speed control. It follows command order and shows
  travel records; performance and interaction still need visual review.
- Phase 6 onward, robust routed-fill paths, complete quality metrics, and PES
  round-trip validation: still open.

