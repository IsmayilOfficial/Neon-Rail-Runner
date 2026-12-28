import { loadState, saveState } from '@pillowfort/web-kit/platform';
import {
  MAGNET_DURATION,
  MULTIPLIER_DURATION,
  NITRO_DURATION,
  SHIELD_DURATION,
  type SaveData,
  type SkinId,
  type UpgradeKey,
} from './types';

export interface UpgradeDef {
  key: UpgradeKey;
  label: string;
  description: string;
  baseDuration: number;
  bonusPerLevel: number;
  maxLevel: number;
  costs: number[];
  accent: string;
}

export interface SkinDef {
  id: SkinId;
  name: string;
  cost: number;
  bodyHex: number;
  trimHex: number;
  emissiveHex: number;
  auraHex: number;
  swatchCss: string;
}

export const UPGRADE_DEFS: UpgradeDef[] = [
  {
    key: 'nitro',
    label: 'Nitro Cell',
    description: 'Extends Overdrive surge & smash duration',
    baseDuration: NITRO_DURATION,
    bonusPerLevel: 1.4,
    maxLevel: 5,
    costs: [60, 120, 220, 360],
    accent: '#ffb82e',
  },
  {
    key: 'magnet',
    label: 'Shard Magnet',
    description: 'Longer pull field across all three rails',
    baseDuration: MAGNET_DURATION,
    bonusPerLevel: 2.0,
    maxLevel: 5,
    costs: [50, 110, 200, 340],
    accent: '#30e8ff',
  },
  {
    key: 'shield',
    label: 'Aegis Shield',
    description: 'Extends energy barrier protection window',
    baseDuration: SHIELD_DURATION,
    bonusPerLevel: 2.5,
    maxLevel: 5,
    costs: [70, 140, 240, 380],
    accent: '#38f8b8',
  },
  {
    key: 'multiplier',
    label: '2X Overclock',
    description: 'Doubles score gain for longer stretches',
    baseDuration: MULTIPLIER_DURATION,
    bonusPerLevel: 2.0,
    maxLevel: 5,
    costs: [65, 130, 230, 370],
    accent: '#ff4fa8',
  },
];

export const SKIN_DEFS: SkinDef[] = [
  {
    id: 'cyber_cyan',
    name: 'Apex Cyan',
    cost: 0,
    bodyHex: 0x1a2844,
    trimHex: 0x20e8ff,
    emissiveHex: 0x14e0ff,
    auraHex: 0xffb824,
    swatchCss: 'linear-gradient(135deg, #1a2844 35%, #20e8ff 100%)',
  },
  {
    id: 'crimson_pulse',
    name: 'Crimson Pulse',
    cost: 150,
    bodyHex: 0x2a1019,
    trimHex: 0xff2e68,
    emissiveHex: 0xff1e56,
    auraHex: 0xff3c78,
    swatchCss: 'linear-gradient(135deg, #2a1019 35%, #ff2e68 100%)',
  },
  {
    id: 'solar_gold',
    name: 'Solar Ronin',
    cost: 280,
    bodyHex: 0x2b2214,
    trimHex: 0xffca3a,
    emissiveHex: 0xffa818,
    auraHex: 0xffe27a,
    swatchCss: 'linear-gradient(135deg, #2b2214 35%, #ffca3a 100%)',
  },
  {
    id: 'phantom_mint',
    name: 'Phantom Mint',
    cost: 420,
    bodyHex: 0x102824,
    trimHex: 0x2effb4,
    emissiveHex: 0x1cf2a8,
    auraHex: 0x38f8c8,
    swatchCss: 'linear-gradient(135deg, #102824 35%, #2effb4 100%)',
  },
  {
    id: 'violet_void',
    name: 'Void Spectre',
    cost: 650,
    bodyHex: 0x1e1133,
    trimHex: 0xc26eff,
    emissiveHex: 0xa63cff,
    auraHex: 0xd078ff,
    swatchCss: 'linear-gradient(135deg, #1e1133 35%, #c26eff 100%)',
  },
];

export function defaultSaveData(): SaveData {
  return {
    highScore: 0,
    totalShards: 0,
    upgrades: {
      nitro: 1,
      magnet: 1,
      shield: 1,
      multiplier: 1,
    },
    ownedSkins: ['cyber_cyan'],
    selectedSkin: 'cyber_cyan',
    touchButtons: false,
    bgmMuted: false,
    sfxMuted: false,
  };
}

export async function loadSaveData(): Promise<SaveData> {
  const defaults = defaultSaveData();
  const [saved, legacyHigh] = await Promise.all([
    loadState<Partial<SaveData> | null>('save_data', null),
    loadState<number>('high_score', 0),
  ]);

  if (!saved) {
    if (Number.isFinite(legacyHigh) && legacyHigh > 0) {
      defaults.highScore = Math.floor(legacyHigh);
    }
    return defaults;
  }

  const ownedSkins: SkinId[] = Array.isArray(saved.ownedSkins) && saved.ownedSkins.length > 0
    ? (Array.from(new Set(['cyber_cyan', ...saved.ownedSkins])) as SkinId[])
    : ['cyber_cyan'];

  const selectedSkin: SkinId =
    saved.selectedSkin && ownedSkins.includes(saved.selectedSkin)
      ? saved.selectedSkin
      : 'cyber_cyan';

  return {
    highScore: Math.max(
      Number.isFinite(saved.highScore) ? Math.floor(saved.highScore!) : 0,
      Number.isFinite(legacyHigh) ? Math.floor(legacyHigh) : 0
    ),
    totalShards: Math.max(0, Number.isFinite(saved.totalShards) ? Math.floor(saved.totalShards!) : 0),
    upgrades: {
      nitro: Math.min(5, Math.max(1, saved.upgrades?.nitro ?? 1)),
      magnet: Math.min(5, Math.max(1, saved.upgrades?.magnet ?? 1)),
      shield: Math.min(5, Math.max(1, saved.upgrades?.shield ?? 1)),
      multiplier: Math.min(5, Math.max(1, saved.upgrades?.multiplier ?? 1)),
    },
    ownedSkins,
    selectedSkin,
    touchButtons: Boolean(saved.touchButtons),
    bgmMuted: Boolean(saved.bgmMuted),
    sfxMuted: Boolean(saved.sfxMuted),
  };
}

export async function persistSaveData(data: SaveData): Promise<void> {
  await Promise.all([
    saveState('save_data', data),
    saveState('high_score', data.highScore),
  ]);
}

export function getSkinDef(id: SkinId): SkinDef {
  return SKIN_DEFS.find((s) => s.id === id) ?? SKIN_DEFS[0];
}

export function getUpgradeDef(key: UpgradeKey): UpgradeDef {
  return UPGRADE_DEFS.find((u) => u.key === key) ?? UPGRADE_DEFS[0];
}

export function getPowerupDuration(save: SaveData, key: UpgradeKey): number {
  const def = getUpgradeDef(key);
  const level = Math.max(1, Math.min(def.maxLevel, save.upgrades[key] ?? 1));
  return def.baseDuration + (level - 1) * def.bonusPerLevel;
}

export function getNextUpgradeCost(save: SaveData, key: UpgradeKey): number | null {
  const def = getUpgradeDef(key);
  const level = Math.max(1, save.upgrades[key] ?? 1);
  if (level >= def.maxLevel) return null;
  return def.costs[level - 1] ?? null;
}
