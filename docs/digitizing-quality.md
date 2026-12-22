# Embroidery digitizing quality plan

## Goal

Improve raster-to-stitch output so a small, flat-color cartoon can be sewn with
clear color regions, clean outlines, sensible stitch types, and a useful
stitch-by-stitch preview. The current gold reference is the supplied
`output_can.DST` paired with `png_goc.png`. It leaves the large white face as
fabric, stitches the colored hat and bow fills, and uses a continuous outline
path. The separate VectorSVG example remains a useful reference for playback
and editable region controls, but it is not the geometry target for this sample.

This is a digitizing target, not a promise that arbitrary raster art can be
converted to production-ready embroidery without review. Stitch type and order
must follow object geometry and fabric coverage.

## Evidence from the reference images

- The rough export contains nearly twice the stitch count and visibly tangled
  overlaps, especially around the bow and small details.
- The cleaner export preserves four distinct color regions and continuous
  outline work while leaving the face unfilled.
- The rough result contains many long travel-looking lines and dense strokes
  where a compact fill or single outline path should be enough.
- The cleaner output is not simply a lower-density copy: it has different
  object inclusion and routing decisions.
- The newer Stichii screenshots show five detected color regions with separate
  stitch-type controls. Its black keyline network is estimated at about
  2.9 mm with ten holes and remains Tatami; a narrow yellow detail region is
  Satin. This indicates that keyline classification must consider topology
  and local shape complexity as well as average width. One complex connected
  outline network should not become one set of intersecting Satin skeletons.
- The VectorSVG page describes a browser-side pipeline that separates artwork
  colors, lets the user select and order regions, uses Tatami for large areas,
  Satin for narrow shapes/letters, and Running for hair-thin lines. Its preview
  reveals the sequence and reports stitches, size, thread, and hoop fit. The
  screenshots show a play/pause button, scrubber, stitch-position counter, and
  speed selector. The page does not publish its implementation, so only these
  observable behaviors can be reproduced from public information.
- The newly supplied `output_can.DST` leaves the dominant white face unstitched.
  For this target, raster import must treat a sufficiently large enclosed white
  component as fabric while keeping small white details eligible for thread.
- Running the current raster pipeline on the supplied `right (6).png` with a
  four-color limit produced 4 layers and 23 objects before fabric omission.
  The enclosed white face occupies about 25% of the resized image, while a
  separate small white detail occupies about 1%; alpha transparency caused the
  old heuristic to keep both as thread.

## Measurement from the supplied DST files

Both supplied DSTs and a fresh pipeline output were decoded record by record.
The exact current measurements, including jump distance and stitch length
distribution, are in [`dst-reference-comparison.md`](dst-reference-comparison.md)
and [`comparison.json`](../artifacts/dst-compare/comparison.json). The latest
generated output remains far from the cleaned reference in jump routing and
short-segment density; it is an intermediate improvement, not a finished
quality match.

## Findings from embroidery references and source code

1. Satin is a column operation. Ink/Stitch describes a satin column as two
   rails with crosswise stitches; direction rungs control where those stitches
   cross. Its guidance recommends at least three rungs for reliable direction
   control. A medial-axis skeleton inferred from a filled raster region is not
   equivalent to designed rails and can branch at junctions.
2. Wide satin crossings must be split at a configured maximum stitch length.
   Satin underlay is a separate center-walk, contour, or zig-zag operation.
3. Fill stitch has its own row spacing, angle, max length, and underlay
   parameters. Routed fill uses travel planning instead of treating every
   disconnected span as a continuous sewn line.
4. Ink/Stitch's Auto-Satin implementation models centerlines and satin
   segments, then optimizes order and connections across segments. This is a
   better routing model than joining unrelated blocks by nearest centroids.
5. DST stores stitch coordinates and color-change events, but not reliable
   thread RGB values. Palette assignment on DST import is therefore a viewer
   convention and must not be confused with source color recovery.
6. Stichii's public guide describes separate connected color regions, fills
   for broad areas, satin columns for narrow strokes/lettering, and runs for
   thin line art. Its screenshots expose the stitch type per region. These
   are product descriptions and UI evidence, not a published implementation
   or independent proof of sew-out quality. The most useful concrete detail
   in the supplied screenshots is that the complex black network (about
   2.9 mm average width, ten holes) is left as Tatami while a narrow yellow
   detail is Satin.

Sources:

- Stichii auto-digitize overview: https://stichii.com/auto-digitize
- Stichii user guide: https://stichii.com/guide
- Ink/Stitch Satin Column: https://inkstitch.org/docs/stitches/satin-column/
- Ink/Stitch fill and stitch settings namespace:
  https://inkstitch.org/developers/inkstitch/namespace/
- Ink/Stitch routing tutorial: https://inkstitch.org/tutorials/routing/
- Ink/Stitch Auto-Route Satin source history:
  https://github.com/inkstitch/inkstitch/commits/main/lib/stitches/auto_satin.py
- Ink/Stitch fill stitch source:
  https://github.com/inkstitch/inkstitch/blob/main/lib/elements/fill_stitch.py
- Ink/Stitch routed fill grouping and stitch rows:
  https://github.com/inkstitch/inkstitch/blob/main/lib/stitches/fill.py

## Current implementation risks

- **Satin branches were sewn together:** the medial-axis generator kept the
  last needle point across independent skeleton branches. It stitched between
  separate columns whenever the connector appeared inside the compound polygon,
  creating long diagonals through junctions. Manual Satin remains Satin; each
  separated branch now starts independently instead of sewing a connector
  across the region. A regenerated pure-Satin sample is in
  `artifacts/dst-satin-check/`.

- Raster tracing quantizes colors and traces each color mask, but the role and
  stitch-style decisions are based on global area/perimeter heuristics. The
  same color can contain outline strokes, compact details, and fill islands.
- White is removed only in a limited background case. A large enclosed white
  region can still become a thread object even when it should be the garment.
- Satin generation estimates a skeleton from a filled polygon. Junctions,
  holes, and concavities create branches that are not valid satin rail pairs.
- Tatami and satin fallbacks can silently change what the user selected.
- A previous Tatami shortcut treated every gap under 3.5 mm as sewable even
  when the segment left the color region. It has been removed, and containment
  now samples at 0.5 mm intervals to avoid travel across empty fabric.
- Satin skeleton branches used raster-scan order. They are now routed from the
  closest endpoint, reversing a branch when useful. This latest routing change
  has not yet been measured against the supplied DST.
- Auto previously promoted every narrow region tagged as a border to Satin,
  even for a multi-hole connected keyline network. Auto now keeps border
  regions with three or more holes as sectioned Tatami; an explicit manual
  Satin choice is unchanged. This rule is geometry-based and still needs a
  regenerated visual comparison.
- Density is currently applied uniformly enough that small details can collect
  excessive penetrations while broader areas still show coverage gaps.

## Planned algorithm

### 1. Preserve semantic color regions

- Quantize from solid interior pixels, not anti-aliased boundary pixels.
- Remove one-pixel color islands and merge only components below a physical
  area threshold; do not merge distinct adjacent colors.
- Treat a dominant light region as fabric only under an explicit/strong
  background heuristic. Keep white as thread when it is a real detail or the
  image has transparency.
- Keep each resulting color mask as an independent set of connected shapes
  with holes preserved.

### 2. Classify each shape by geometry

- Narrow continuous strokes become running stitch or satin based on measured
  width and intended object role.
- Satin is allowed only for a valid column with two stable sides and
  cross-sections that stay inside the shape. Split at width changes and sharp
  turns; do not infer one column through a multi-branch junction.
- Broad islands use tatami/routed fill with a stable angle, staggered rows,
  underlay chosen by width, and machine-safe stitch lengths.
- Tiny details use short satin/running stitches with a minimum stitch-length
  guard to avoid needle punching in place.
- User-selected Satin must remain Satin; if a region cannot form a safe satin
  column, surface that limitation or split it into columns instead of silently
  outputting Tatami.

### 3. Route objects and color blocks

- Sew broad fills before details and outlines where overlap requires it.
- Use nearest valid start/end points for objects, not centroid-only ordering.
- Connect with a short running travel only if it stays inside the current
  color region and does not cross a hole; otherwise emit a jump/trim.
- Keep travel/jump commands distinct from sewn stitches in the file and
  preview.
- Apply overlap and pull compensation to avoid fabric peeking between colors,
  without inflating outlines into neighboring color regions.

### 4. Reduce unnecessary stitch count

- Remove sub-minimum-length stitches and duplicate penetrations.
- Do not stitch the fabric/background color when it is identified as cloth.
- Avoid underlay on tiny details; use center-run for narrow columns and edge or
  fill underlay for broader regions.
- Measure output by stitches, jumps/trims, color changes, and preview coverage.

## Acceptance checks

- A four-color cartoon maintains distinct color layers and the intended color
  boundaries.
- The large fabric-white face is left unstitched when the background heuristic
  identifies it as cloth; white foreground details remain when appropriate.
- The outline is continuous, follows the shape, and does not create branches
  that cross unrelated regions.
- Manual Satin selection does not silently produce Tatami.
- Every machine stitch stays under the configured maximum; travel across empty
  fabric is marked as a jump/trim, not counted as sewn coverage.
- For the supplied comparison design, stitch count should move toward the
  8k-class reference while retaining visible coverage and all intended color
  regions. Stitch count alone is not a quality metric.
- Unit tests cover closed shapes, holes, branches, wide satin splits, color
  preservation, and stitch/travel limits; preview review covers the reference
  cartoon at full design and 300–500% zoom.

## Implementation order

1. Add shape-classification and travel invariants with tests.
2. Fix background and color-mask semantics.
3. Replace branched-skeleton satin fallback with explicit column splitting or
   a clearly reported unsupported geometry path.
4. Route per-object stitch groups and constrain travel.
5. Re-run the example, review stitch map and DST export, then tune density and
   underlay from evidence.

## Implemented in the first quality pass

- A large white foreground region on an opaque dark-background image is
  treated as fabric when it is an enclosed component covering at least 20% of
  the canvas. The same rule now works on transparent PNGs with an exterior
  white or transparent margin; small white details remain thread. This targets
  the supplied mascot reference, whose white face is visibly unstitched in the
  cleaner DST.
- `auto` is resolved to the effective per-shape style before the stitch
  generator runs. This prevents a shape already classified as Satin from
  entering the Tatami fallback merely because its parent layer still says
  `auto`.
- Satin fallback scanlines split long crossings; the medial-axis strategy is
  still used for branch-safe columns and ring geometry.
- Satin fallback rows now alternate direction and connect adjacent rows only
  when the path stays inside the shape. Medial-axis branch transitions use the
  same inside-region check before replacing a jump with travel stitches.
- Raster import for the editor now omits the dominant enclosed white face and
  keeps small white foreground details, matching the newly supplied
  `output_can.DST` target. This supersedes the earlier VectorSVG-specific
  choice for this particular design.
- Added a 2D stitch playback bar with play/pause, restart, a scrubber, live
  sewn-stitch count, and 1×/2×/4×/8× speed controls. It reveals generated
  stitches and jump travel in machine order; it does not alter the stitch file.
- Removed an unsafe Tatami travel shortcut and tightened shape-containment
  sampling; routed Satin branches from their nearest ends. The effect on jumps
  and coverage needs a regenerated stitch file and visual review.
- A final sewn-path normalization splits any remaining consecutive stitch
  segment above 6.5 mm before removing micro-stitches.
- Internal sewn movements shorter than 0.3 mm are removed while preserving
  endpoints and jump/trim commands, matching the short-stitch cleanup control
  visible in the reference viewer.
- Regression tests cover dark-background white-fabric omission and sub-0.3 mm
  stitch cleanup; the existing satin, hole, and max-stitch tests remain active.

The first pass fixes observed causes but does not claim the 8,066-stitch
reference count on every image. The current source does not include the exact
reference DST and its object-level digitizing instructions, so final stitch
count and sew-out coverage still require comparison on the actual design.
