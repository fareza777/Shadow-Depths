/**
 * Relic Altar — the interactable a boss leaves behind. It is an ordinary
 * floor interact tile (like the shrine or merchant), so it is saved with the
 * floor, opened only when the player chooses to, and can be left and revisited.
 */
import { TILE } from '../config/constants.js';
import { RELICS, grantRelic, hasRelic } from './relics.js';

export const RELIC_ALTAR_KIND = 'relic';
const SEARCH_RADIUS = 6;

function isFreeFloor(floor, x, y, { allowItems }) {
  const t = floor.tileAt(x, y);
  if (!t || t.type !== TILE.FLOOR) return false;
  if (t.interact || t.hazard || t.ambient || t.door || t.secret) return false;
  if (!allowItems && floor.itemsAt(x, y).length > 0) return false;
  const e = floor.entityAt(x, y);
  return !e || e.isDead;
}

/**
 * Nearest plain floor tile to (x, y), preferring one with no loot on it.
 * `reachable(x, y)` rejects tiles the player cannot walk to — a phasing boss
 * can die inside a wall, next to a sealed pocket.
 */
export function findAltarSpot(floor, x, y, reachable = () => true) {
  for (const allowItems of [false, true]) {
    for (let r = 0; r <= SEARCH_RADIUS; r++) {
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
          const tx = x + dx, ty = y + dy;
          if (isFreeFloor(floor, tx, ty, { allowItems }) && reachable(tx, ty)) return { x: tx, y: ty };
        }
      }
    }
  }
  return null;
}

/**
 * Raise an altar offering `choices` near (x, y).
 * @returns {{x:number,y:number}|null} null when no tile could hold it
 */
export function placeRelicAltar(floor, x, y, choices, reachable) {
  if (!floor || !choices?.length) return null;
  const spot = findAltarSpot(floor, x, y, reachable);
  if (!spot) return null;
  const tile = floor.tileAt(spot.x, spot.y);
  tile.interact = {
    kind: RELIC_ALTAR_KIND,
    label: 'Relic Altar',
    used: false,
    relicChoices: [...choices]
  };
  if (tile.explored === false) tile.explored = true;
  floor.touchRender?.();
  return spot;
}

/** FloorEventPanel config for an altar. */
export function relicPanelConfig(interact, player) {
  const ids = (interact?.relicChoices || []).filter((id) => RELICS[id]);
  return {
    title: 'Relic Altar',
    subtitle: 'Take one relic. It lasts the whole run.',
    options: ids.map((id) => ({
      id,
      label: RELICS[id].name,
      detail: hasRelic(player, id) ? 'Already yours' : RELICS[id].detail,
      enabled: !hasRelic(player, id)
    }))
  };
}

/** @returns {boolean} true when the relic was taken */
export function takeRelic(player, id, choices) {
  if (!choices?.includes(id)) return false;
  return grantRelic(player, id);
}
