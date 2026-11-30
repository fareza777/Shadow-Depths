/**
 * LootAdvisor — smart equipment comparison, power scoring & 1-tap Salvage engine.
 *
 * Eliminates tedious mobile bag juggling:
 *   - Compare any floor/bag gear against the currently equipped piece in 1 glance
 *   - Salvage unwanted gear straight into Gold + Forge Materials (from floor OR bag)
 *   - 1-tap "Salvage All Weak" clears all strictly weaker gear from the satchel
 */

const RARITY_SCORE = { common: 0, uncommon: 2, rare: 5, epic: 9 };
const RARITY_GOLD = { common: 6, uncommon: 12, rare: 22, epic: 38 };

const BIOME_SALVAGE_MAT = {
  forgotten_crypts: 'scrap_iron',
  bone_garden: 'bone_shard',
  frozen_halls: 'frost_thread',
  sunken_forest: 'verdant_sap',
  iron_stronghold: 'iron_chip',
  sun_cursed_sands: 'sun_glass',
  mirror_vaults: 'mirror_shard',
  magma_foundry: 'ember_dust',
  drowned_catacombs: 'crypt_dust',
  void_sanctum: 'void_essence'
};

/** Compute an intuitive overall power rating for any equipment piece. */
export function itemPowerScore(item) {
  if (!item || !item.slot) return 0;
  const s = item.stats || {};
  let score = 0;
  score += (s.atk || 0) * 3.0;
  score += (s.def || 0) * 2.6;
  score += (s.dex || 0) * 1.6;
  score += (s.critBonus || 0) * 45;
  score += (s.hpMaxBonus || 0) * 0.65;
  if ((s.attackRange || 1) > 1) score += 2.2;
  score += RARITY_SCORE[item.rarity] || 0;
  score += (item.temperLevel || 0) * 3.5;
  if (item.socketCore) score += 4.5;
  if (item.onHit?.length) score += item.onHit.length * 2.0;
  return Math.round(score * 10) / 10;
}

/**
 * Compare candidate equipment against whatever the player wears in the same slot.
 * @returns {{ isUpgrade:boolean, isWeaker:boolean, deltaScore:number, deltas:Array<{label:string,diff:number,text:string,good:boolean}> }}
 */
export function compareToEquipped(player, item) {
  if (!player || !item?.slot) {
    return { isUpgrade: false, isWeaker: false, deltaScore: 0, deltas: [] };
  }
  const cur = player[item.slot] || null;
  const newScore = itemPowerScore(item);
  const curScore = cur ? itemPowerScore(cur) : 0;
  const deltaScore = Math.round((newScore - curScore) * 10) / 10;

  const sNew = item.stats || {};
  const sCur = cur?.stats || {};
  const deltas = [];
  const push = (label, a, b, pct = false) => {
    const diff = pct ? Math.round((a - b) * 100) : (a - b);
    if (diff === 0) return;
    const sign = diff > 0 ? '+' : '';
    deltas.push({
      label,
      diff,
      good: diff > 0,
      text: `${sign}${diff}${pct ? '%' : ''} ${label}`
    });
  };
  push('ATK', sNew.atk || 0, sCur.atk || 0);
  push('DEF', sNew.def || 0, sCur.def || 0);
  push('DEX', sNew.dex || 0, sCur.dex || 0);
  push('CRIT', sNew.critBonus || 0, sCur.critBonus || 0, true);
  push('HP', sNew.hpMaxBonus || 0, sCur.hpMaxBonus || 0);

  return {
    isUpgrade: !cur || deltaScore > 0.2,
    isWeaker: !!cur && deltaScore <= 0,
    deltaScore,
    deltas
  };
}

/** Deterministic Salvage yield for any item (gold + forge material). */
export function salvageValue(item, biomeId = 'forgotten_crypts') {
  if (!item) return { gold: 0, materialId: 'scrap_iron', materialCount: 0 };
  const baseGold = item.slot
    ? (RARITY_GOLD[item.rarity] || 6) + (item.temperLevel || 0) * 6
    : Math.max(3, Math.round((RARITY_GOLD[item.rarity] || 4) * 0.5)) * (item.count || 1);
  const matCount = item.slot
    ? (item.rarity === 'epic' ? 2 : item.rarity === 'rare' ? 2 : 1)
    : 0;
  const materialId = BIOME_SALVAGE_MAT[biomeId] || 'scrap_iron';
  return { gold: baseGold, materialId, materialCount: matCount };
}

/** Melt one item directly into Gold + Forge Materials on the player. */
export function salvageItem(player, item, biomeId = 'forgotten_crypts') {
  if (!player || !item) return { gold: 0, materialId: 'scrap_iron', materialCount: 0 };
  const val = salvageValue(item, biomeId);
  player.gold = (player.gold || 0) + val.gold;
  if (player.runStats) {
    player.runStats.goldCollected = (player.runStats.goldCollected || 0) + val.gold;
  }
  if (val.materialCount > 0 && typeof player.addMaterial === 'function') {
    player.addMaterial(val.materialId, val.materialCount);
  }
  return val;
}

/**
 * 1-tap Salvage All Weak: melts every non-equipped equipment piece in the
 * player's bag that is weaker-or-equal to the currently equipped piece.
 */
export function salvageAllWeak(player, biomeId = 'forgotten_crypts') {
  if (!player?.inventory?.slots) return { count: 0, gold: 0, mats: 0 };
  const equipped = new Set(typeof player.equippedPieces === 'function' ? player.equippedPieces() : []);
  let count = 0;
  let gold = 0;
  let mats = 0;
  const slots = player.inventory.slots;
  for (let i = 0; i < slots.length; i++) {
    const it = slots[i];
    if (!it || !it.slot || equipped.has(it)) continue;
    const cmp = compareToEquipped(player, it);
    if (!cmp.isWeaker) continue;
    slots[i] = null;
    const res = salvageItem(player, it, biomeId);
    count += 1;
    gold += res.gold;
    mats += res.materialCount;
  }
  return { count, gold, mats };
}
