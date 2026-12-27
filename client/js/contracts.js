/**
 * Shared client-side contract constants & helpers between Renderer and Interaction.
 * Both modules import from this file to guarantee interface alignment.
 */

export const HERO_IDS = ['ruirui_1', 'ruirui_2', 'yangyang_1'];
export const SKILL_SLOTS = ['Q', 'W', 'E'];

export const EVENT_TYPES = {
  DAMAGE: 'damage',
  VFX: 'vfx',
};

/**
 * Clamp a numeric value between min and max.
 * @param {number} val
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

/**
 * Linear interpolation helper for smooth 60fps rendering between 30Hz snapshots.
 * @param {number} a
 * @param {number} b
 * @param {number} t
 * @returns {number}
 */
export function lerp(a, b, t) {
  return a + (b - a) * t;
}

/**
 * Shortest-angle interpolation for facing radians.
 * @param {number} a
 * @param {number} b
 * @param {number} t
 * @returns {number}
 */
export function lerpAngle(a, b, t) {
  let diff = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}
