# OLIMP brand

The mark is an O made of twelve segments around a single peak: the twelve gods of Olympus, and
the agents working around one goal. One segment is ochre: the active one.

All files are plain SVG paths: no `<text>`, no `<use>`, no rasters or filters.

## Files

| File | Use |
|---|---|
| `olimp-symbol.svg` | main symbol in colour, 48 px and up |
| `olimp-symbol-mono.svg` | one colour (Graphite) |
| `olimp-symbol-reversed.svg` | on Graphite: thinner segments (radii 103/73), wider gaps (11) |
| `olimp-symbol-medium.svg` | 25–47 px: the simple mark with the top segment cut out |
| `olimp-symbol-small.svg` | 24 px and below: the simple mark, O with the peak |
| `olimp-wordmark.svg` | wordmark only |
| `olimp-horizontal.svg`, `olimp-horizontal-reversed.svg` | horizontal lockup, light and dark backgrounds |
| `olimp-stacked.svg` | stacked lockup |
| `olimp-app-icon.svg` | app icon on a Graphite tile |
| `olimp-loader.svg` | loading indicator (CSS inside the file) |
| `web/favicon.svg` | favicon: the small mark in Paper on a Graphite tile, the same in both themes |
| `explorations/peak-v1-arc.svg`, `explorations/peak-v2-flat.svg` | peak variants to compare; v1 is the one in use |

## Colours

| Name     | HEX     | RGB         | Use                                   |
|----------|---------|-------------|---------------------------------------|
| Graphite | #1C1F26 | 28 31 38    | 11 segments, peak, wordmark           |
| Ochre    | #B87A20 | 184 122 32  | the single active segment, never text |
| Paper    | #F4F1EA | 244 241 234 | light background, reversed mark       |

Ochre reaches 3.6:1 on white, 3.2:1 on Paper and 4.6:1 on Graphite (graphics threshold 3:1).

## Sizes

| Size     | File                       |
|----------|----------------------------|
| 48 px+   | olimp-symbol.svg           |
| 25–47 px | olimp-symbol-medium.svg    |
| ≤ 24 px  | olimp-symbol-small.svg     |

Horizontal lockup: at least 200 px wide; below that use the medium symbol at the same scale.

## Clear space

Keep free space equal to the ring thickness (32/256 of the symbol) on every side.

## Backgrounds

White or Paper with the Graphite mark; Graphite with the reversed files.

## Loader

The ochre segment steps around the ring every 30° over twelve grey segments; it stays still with
`prefers-reduced-motion: reduce`. Inline the SVG or use it as an image: the CSS is inside the file.

## Don't

- rotate the mark (the peak always points up) or change the number of segments;
- colour more than one segment, or put ochre text on a light background;
- stretch, add shadows or gradients, or place the mark on a photo without a Graphite tile;
- shrink olimp-symbol.svg below 48 px instead of switching to the medium cut;
- retype the wordmark in a font: it is built from shapes.

## Manager characters

`characters/<id>.svg`: the looks a manager picks when it is created, nine busts of the gods of
Olympus, each with its manager role and the attribute it is known by. The panel's register is
`web/src/lib/characters.ts` (default `zeus`), the avatar `CharacterAvatar`; `characters/index.html`
shows them all at 96, 32 and 20 px on Paper and Graphite.

| id | Role | Attribute | Tile |
|---|---|---|---|
| zeus | Coordinator (default) | thunderbolt | #1F3A5F |
| hephaestus | Builder | hammer and anvil | #5A2A1E |
| athena | Planner | owl | #38422A |
| apollo | Analyst | sun | #1C474C |
| ares | Guardian | shield and helmet | #551C22 |
| hermes | Dispatcher | winged hat and caduceus | #1D4535 |
| themis | Reviewer | scales, blindfold | #462141 |
| chronos | Automator | hourglass | #292E39 |
| artemis | Scout | bow and crescent moon | #25285A |

Rules for a new one:

- `viewBox="0 0 96 96"`, a dark tile with `rx="22"` that clips the rest, so it reads on light and
  dark alike; plain paths, no rasters, `<use>`, `<text>` or outside references (a test checks).
- The same bust for everyone: Paper head and neck without a face, a robe in the character's
  colour with a darker sash, centred at x 42; the attribute on the right in Ochre.
- Identity comes from the silhouette (hair, beard, headgear) and the attribute, never from a face.
  No laurel wreaths.
- Strokes, where needed, are 3 wide with round caps. Hair and beards are Graphite (#1C1F26) or Ash
  (#C9C1B0).
- Check it at 20 px: the attribute has to stay recognisable.

UI typeface: Geist and Geist Mono (SIL OFL).

## Licence

The OLIMP name and logo are not covered by the code licence. (to be confirmed)
