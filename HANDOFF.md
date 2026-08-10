# Pupper Paint Shop — Handoff Notes

A 3D color customizer for Pupper. Users pick real, purchasable filament colors
per printed part, see them on the full CAD model, and share a **build sheet** —
an image card listing exactly which filament to buy for each part. An initiative
of Hands On Robotics; intended to live on the BEEP site (beepboopbeep.org).

## Run / deploy

- `npm install && npm run dev` — local dev (Vite)
- `npm run build` — static build in `dist/`; already deployed via GitHub Pages
  workflow (`.github/workflows/pages.yml`), relative base path so it works
  under any subpath.
- **Before moving to beepboopbeep.org:** update the absolute `og:url` and
  `og:image` URLs in `index.html` (marked with a comment), and regenerate
  `public/og-image.jpg` if branding changes.

## How it works (src/main.ts, single file)

- **Model:** `public/assets/pupper.glb` — full CAD export. On load, meshes are
  classified into paintable regions by ancestor node names (`classify()`),
  then merged into one mesh per material for 60fps.
- **Regions:** Body shell, Upper legs, Lower legs, Hips, Ears. Hardware
  (motors, screen, camera, fasteners) keeps a fixed factory look. Rubber foot
  balls are split off the lower-leg solids by clipping geometry at a height
  plane — triangles are cut *at* the plane, so the leg/rubber boundary is a
  clean line.
- **Palette (`FILAMENTS`):** every color is a real filament hex — Bambu Lab
  PETG Basic (official Filament Hex Code Table values) and PETG Translucent
  (store swatch hexes). Translucent picks render glossy with slight
  transparency. **To update the palette:** edit `FILAMENTS` only; UI, presets,
  and build sheet all derive from it. Re-verify against the store's color
  picker (only purchasable variants appear there).
- **No custom color picker** — every selectable color is a purchasable
  filament, so every design is buildable as shown. Legacy shared URLs can
  still carry arbitrary hexes; those render, and the build sheet flags them
  honestly (`Custom #hex — closest filament: <name>`).
- **Presets (`PRESETS`):** curated combos, every value a real filament hex.
  Default is Classic (white body, black ears). Deliberately absent: yellow
  body/legs with black ears.
- **Share / build sheet:** the "Share my Pupper" button composes a card
  (render + per-part filament list, `makeCard()`), offered via the native
  share sheet (reaches iMessage/Instagram/WhatsApp on mobile), download,
  copy-link, X intent, and email. Vendor attribution (Bambu) appears only on
  the build sheet — bill-of-materials context — never in app chrome.
- **Scene:** a single seamless studio backdrop, deliberately environment-free
  so the robot and its colors are the only subject (product-photography
  convention). Real-world settings belong to real photos of Pupper, not
  renders.
- **Design URLs:** colors persist to `location.hash` as five 6-digit hexes
  joined by `.` (region order: body.upper.lower.hips.ears), and to
  localStorage. Any design is a shareable link; hash wins over storage.
- `?still` disables the turntable (for screenshots/embeds); `?card=N` overrides
  build-sheet resolution.

## Intentionally unstyled / designer's canvas

- The panel UI is functional dark-neutral with a yellow accent — **not** BEEP
  brand language (bright blue, pixel-face mascots). Restyle freely via the CSS
  in `index.html`; all UI is plain DOM, no framework.
- The build-sheet card (`makeCard()`) is plain canvas drawing — swap in brand
  fonts/colors/logo there. Keep the per-part filament lines and the
  custom-color honesty line intact.
- Loading screen, hint pill, and share modal are all fair game.

## Open items

- Confirm the official social handle(s) before shipping the "tag
  beepboopbeep" tip in the share modal — no platform handle is asserted yet.
- Verify the native share flow on real iOS/Android hardware (desktop browsers
  fall back to download/copy/X/email).
- `Form`/site integration: where this embeds on beepboopbeep.org (section vs.
  standalone page) is a site-design decision.

## Rules that must survive redesign

- No vendor names/logos in UI chrome; vendor appears only as sourcing info on
  the build sheet.
- No invented metrics or implied partnerships anywhere.
- Attribution, if added: "an initiative of Hands On Robotics" leads.
