export const CHARACTERS = ["eaty", "norty", "weaty", "sophie"] as const;
export type Character = (typeof CHARACTERS)[number];

/** Opt-in extras: off until the user turns them on. */
export type Extras = { miniGlyphs: boolean; chat: boolean; split: boolean };

export const EYES = ["round", "sleepy", "happy"] as const;
export const MOUTHS = ["smile", "flat", "open"] as const;
/** Worn together, drawn in this order so the ribbon sits over the hat brim. */
export const ACCESSORIES = ["glasses", "hat", "ribbon"] as const;
export type Accessory = (typeof ACCESSORIES)[number];
/** The parts a user can swap on a character. `body` is #rrggbb. */
export type Look = { body: string; eyes: (typeof EYES)[number]; mouth: (typeof MOUTHS)[number]; accessories: Accessory[] };

export const DEFAULT_LOOKS: Record<Character, Look> = {
  eaty: { body: "#f4a340", eyes: "round", mouth: "smile", accessories: [] },
  norty: { body: "#e5675f", eyes: "round", mouth: "flat", accessories: [] },
  weaty: { body: "#5dbfc9", eyes: "round", mouth: "smile", accessories: [] },
  sophie: { body: "#f08bb4", eyes: "round", mouth: "smile", accessories: [] },
};

const HEX = /^#[0-9a-f]{6}$/i;
/** Darker body tone for the belly shadow. */
export const shadeOf = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  const ch = (shift: number) => Math.round(((n >> shift) & 255) * 0.82).toString(16).padStart(2, "0");
  return `#${ch(16)}${ch(8)}${ch(0)}`;
};

export type PetSettings = { visible: boolean; characters: Record<Character, boolean>; extras: Extras; looks: Record<Character, Look> };

const KEY = "pet";

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === "object" ? (v as Raw) : {});

const pick = <T extends string>(options: readonly T[], v: unknown, fallback: T): T => (options.includes(v as T) ? (v as T) : fallback);
/** `accessories` is a list; settings saved before it held one `accessory` string, which still loads. */
const parseAccessories = (o: Raw, base: Accessory[]): Accessory[] => {
  const raw = Array.isArray(o.accessories) ? o.accessories : typeof o.accessory === "string" ? [o.accessory] : null;
  return raw ? ACCESSORIES.filter((a) => raw.includes(a)) : base;
};
const parseLook = (v: unknown, base: Look): Look => {
  const o = obj(v);
  return {
    body: typeof o.body === "string" && HEX.test(o.body) ? o.body.toLowerCase() : base.body,
    eyes: pick(EYES, o.eyes, base.eyes),
    mouth: pick(MOUTHS, o.mouth, base.mouth),
    accessories: parseAccessories(o, base.accessories),
  };
};

/** The one reader of the saved value: anything missing or malformed falls back to the default. */
export function parsePet(raw: string | null): PetSettings {
  let o: Raw = {};
  try {
    o = obj(JSON.parse(raw ?? "null"));
  } catch {}
  const chars = obj(o.characters);
  const extras = obj(o.extras);
  const looks = obj(o.looks);
  return {
    visible: o.visible !== false,
    characters: Object.fromEntries(CHARACTERS.map((c) => [c, chars[c] !== false])) as Record<Character, boolean>,
    extras: { miniGlyphs: extras.miniGlyphs === true, chat: extras.chat === true, split: extras.split === true },
    looks: Object.fromEntries(CHARACTERS.map((c) => [c, parseLook(looks[c], DEFAULT_LOOKS[c])])) as Record<Character, Look>,
  };
}

export const readPet = (): PetSettings => {
  try {
    return parsePet(localStorage.getItem(KEY));
  } catch {
    return parsePet(null);
  }
};

/** `storage` only fires in other windows, so same-window readers listen for this one. */
export const PET_CHANGED = "pet-settings-changed";

export const writePet = (p: PetSettings) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {}
  dispatchEvent(new Event(PET_CHANGED));
};

export const PET_KEY = KEY;
export const CHARACTER_LABEL: Record<Character, string> = { eaty: "담찌", norty: "마찌", weaty: "해찌", sophie: "모찌" };
