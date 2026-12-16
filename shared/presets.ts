// What each shop type starts with. Every feature can be switched later in Settings.
export const FEATURES = ['options', 'serials', 'packs', 'measure', 'credit'] as const;
export type Feature = (typeof FEATURES)[number];
export type Features = Record<Feature, boolean>;

export const SHOP_TYPES = ['clothing', 'electronics', 'minimarket', 'cosmetics', 'hardware', 'other'] as const;
export type ShopType = (typeof SHOP_TYPES)[number];

const on = (...f: Feature[]): Features => Object.fromEntries(FEATURES.map(x => [x, f.includes(x)])) as Features;

export const PRESETS: Record<ShopType, { label: string; hint: string; features: Features; options: string[] }> = {
  clothing: { label: 'Clothing and shoes', hint: 'Sizes and colours', features: on('options'), options: ['Size', 'Colour'] },
  electronics: { label: 'Phones and electronics', hint: 'Serial numbers, colours and storage', features: on('options', 'serials', 'credit'), options: ['Colour', 'Storage'] },
  minimarket: { label: 'Minimarket', hint: 'Boxes, pieces and weight', features: on('packs', 'measure', 'credit'), options: ['Size', 'Flavour'] },
  cosmetics: { label: 'Cosmetics', hint: 'Shades and sizes', features: on('options'), options: ['Shade', 'Size'] },
  hardware: { label: 'Hardware and building', hint: 'By metre, by kilo, on account', features: on('packs', 'measure', 'credit'), options: ['Size', 'Type'] },
  other: { label: 'Another kind of shop', hint: 'Start simple and switch on what you need', features: on('credit'), options: ['Size', 'Colour'] },
};

export const UNITS = ['piece', 'kg', 'm', 'l'] as const;
export type Unit = (typeof UNITS)[number];
