/**
 * Inventory/items utility functions — pure logic, no `this` dependency.
 * Extracted from DomUI.ts for modularity.
 */

import { engineBridge } from '../../wasm/EngineBridge';
import { ITEM_DEFS } from '../../config';
import { t, getLang } from '../../i18n';
import { ITEM_IDS } from '../../core/itemCatalog';

export function readLocalInventory(): Record<string, number> {
  return Object.fromEntries(ITEM_IDS.map(id => [id, engineBridge.getPlatformItemCount(id)]));
}

export function applyAuthoritativeInventory(items: Record<string, number>, balance?: number): void {
  for (const id of ITEM_IDS) {
    if (id === 'loong_soul') continue;  // 龙魂为本地权威（收集/锻造扣减），不随服务端覆盖
    const current = engineBridge.getPlatformItemCount(id);
    const delta = (items[id] ?? 0) - current;
    if (delta > 0) engineBridge.addPlatformItem(id, delta);
    else if (delta < 0) engineBridge.removePlatformItem(id, -delta);
  }
  if (balance !== undefined) engineBridge.platformSetBalance(balance, 0);
  engineBridge.platformSave();
}

const BONUS_NAME_KEYS: Record<string, string> = {
  bonus_cannon: 'bonusCannon',
  bonus_cannon_t2: 'bonusCannonT2',
  bonus_horse: 'bonusHorse',
  bonus_horse_t2: 'bonusHorseT2',
  bonus_horse_t3: 'bonusHorseT3',
  bonus_chariot_t1: 'bonusChariotT1',
  bonus_chariot_t2: 'bonusChariotT2',
  bonus_elephant: 'bonusElephant',
  bonus_general: 'bonusGeneral',
  bonus_kingslayer: 'bonusKingslayer',
  bonus_kings_meeting: 'bonusKingsMeeting',
  bonus_stars: 'bonusStars',
  victory_kings_meeting: 'victoryKingsMeeting',
  victory_turns_left: 'victoryTurnsLeft',
  victory_cards_left: 'victoryCardsLeft',
  victory_normal: 'victoryNormal',
};

/** Dynamic localized bonus name lookup (safe across runtime language switches) */
export function getBonusName(key: string): string {
  const i18nKey = BONUS_NAME_KEYS[key];
  return i18nKey ? t(i18nKey) : key;
}

/** Bonus key → display name mapping (kept for backwards compatibility) */
export const BONUS_NAMES: Record<string, string> = Object.fromEntries(
  Object.entries(BONUS_NAME_KEYS).map(([k, i18nKey]) => [k, t(i18nKey)]),
);

export function projectInventoryWithSessionSouls(
  items: Readonly<Record<string, number>>,
  sessionEarnedLoongSouls: number,
): Record<string, number> {
  return {
    ...items,
    loong_soul: (items.loong_soul ?? 0) + Math.max(0, sessionEarnedLoongSouls),
  };
}

export type ItemDetailAction = 'info' | 'forge';

export function getItemDetailAction(itemId: string, _inventoryQuantity: number): ItemDetailAction {
  const category = ITEM_DEFS[itemId]?.category;
  if (category === 'soul') return 'info';
  return 'forge';
}
