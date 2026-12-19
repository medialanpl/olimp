// The characters a manager can look like: busts of the gods of Olympus, drawn in
// docs/brand/characters/ (one 96×96 SVG each, with its own tile, so they read in both themes).
// Each URL is a literal `new URL(…, import.meta.url)`: Vite bundles the file, Node's tests read it.

export const CHARACTERS = [
    { id: "zeus", src: new URL("../../../docs/brand/characters/zeus.svg", import.meta.url).href },
    {
        id: "hephaestus",
        src: new URL("../../../docs/brand/characters/hephaestus.svg", import.meta.url).href,
    },
    {
        id: "athena",
        src: new URL("../../../docs/brand/characters/athena.svg", import.meta.url).href,
    },
    {
        id: "apollo",
        src: new URL("../../../docs/brand/characters/apollo.svg", import.meta.url).href,
    },
    { id: "ares", src: new URL("../../../docs/brand/characters/ares.svg", import.meta.url).href },
    {
        id: "hermes",
        src: new URL("../../../docs/brand/characters/hermes.svg", import.meta.url).href,
    },
    {
        id: "themis",
        src: new URL("../../../docs/brand/characters/themis.svg", import.meta.url).href,
    },
    {
        id: "chronos",
        src: new URL("../../../docs/brand/characters/chronos.svg", import.meta.url).href,
    },
    {
        id: "artemis",
        src: new URL("../../../docs/brand/characters/artemis.svg", import.meta.url).href,
    },
] as const;

export type CharacterId = (typeof CHARACTERS)[number]["id"];
export type Character = (typeof CHARACTERS)[number];

export const DEFAULT_CHARACTER: CharacterId = "zeus";

// Each id has its texts in messages/*.json under web.characters.<id>: name (the god's, which
// differs between languages) and role (what the manager does).

// An unknown or missing id (a manager saved by a newer version) falls back to the default.
export function characterOf(id: string | null | undefined): Character {
    return (
        CHARACTERS.find((character) => character.id === id) ??
        (CHARACTERS.find((character) => character.id === DEFAULT_CHARACTER) as Character)
    );
}
