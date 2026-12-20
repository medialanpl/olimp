// The characters a manager can look like: 3D busts of the gods of Olympus, one 256×256 WebP each
// in docs/brand/characters/, full-bleed, so CharacterAvatar rounds the tile.
// Each URL is a literal `new URL(…, import.meta.url)`: Vite bundles the file, Node's tests read it.

export const CHARACTERS = [
    { id: "zeus", src: new URL("../../../docs/brand/characters/zeus.webp", import.meta.url).href },
    {
        id: "hephaestus",
        src: new URL("../../../docs/brand/characters/hephaestus.webp", import.meta.url).href,
    },
    {
        id: "athena",
        src: new URL("../../../docs/brand/characters/athena.webp", import.meta.url).href,
    },
    {
        id: "apollo",
        src: new URL("../../../docs/brand/characters/apollo.webp", import.meta.url).href,
    },
    { id: "ares", src: new URL("../../../docs/brand/characters/ares.webp", import.meta.url).href },
    {
        id: "hermes",
        src: new URL("../../../docs/brand/characters/hermes.webp", import.meta.url).href,
    },
    {
        id: "themis",
        src: new URL("../../../docs/brand/characters/themis.webp", import.meta.url).href,
    },
    {
        id: "chronos",
        src: new URL("../../../docs/brand/characters/chronos.webp", import.meta.url).href,
    },
    {
        id: "artemis",
        src: new URL("../../../docs/brand/characters/artemis.webp", import.meta.url).href,
    },
] as const;

export type CharacterId = (typeof CHARACTERS)[number]["id"];
export type Character = (typeof CHARACTERS)[number];

export const DEFAULT_CHARACTER: CharacterId = "zeus";

// The character grid of a new manager in Cezar's order of roles: the house's own first (Zeus, as
// Cezar's Cezar), then Builder, Analyst, Guardian, Dispatcher, Reviewer, Automator, Planner and
// Scout.
export const PICKER_ORDER: readonly CharacterId[] = [
    "zeus",
    "hephaestus",
    "apollo",
    "ares",
    "hermes",
    "themis",
    "chronos",
    "athena",
    "artemis",
];

// Each id has its texts in messages/*.json under web.characters.<id>: name (the god's, which
// differs between languages) and role (what the manager does).

// An unknown or missing id (a manager saved by a newer version) falls back to the default.
export function characterOf(id: string | null | undefined): Character {
    return (
        CHARACTERS.find((character) => character.id === id) ??
        (CHARACTERS.find((character) => character.id === DEFAULT_CHARACTER) as Character)
    );
}
