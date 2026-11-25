/**
 * Index math for an infinite carousel. The rendered track is
 *   [last `clones` slides] [all `count` real slides] [first `clones` slides]
 * so a slide can always peek in on both sides. `position` indexes that whole track.
 */

/** Copies placed at each end: two keep both neighbours visible when slides peek in. */
export function cloneCount(count: number): number {
  return count > 1 ? Math.min(2, count) : 0;
}

/** Track position of real slide `index` (0-based). */
export function positionOf(index: number, count: number): number {
  return cloneCount(count) + index;
}

/** Real slide shown at a track position (clones map to the slide they copy). */
export function slideAt(position: number, count: number): number {
  if (count <= 0) return 0;
  return (((position - cloneCount(count)) % count) + count) % count;
}

/**
 * After moving onto a clone, the same slide's real position. Jumping there without animation
 * looks identical, so the loop never runs out of slides.
 */
export function settle(position: number, count: number): number {
  return positionOf(slideAt(position, count), count);
}

/** Next index in a rotation (used by auto-advancing tabs). */
export function rotate(index: number, count: number, step = 1): number {
  return count > 0 ? (((index + step) % count) + count) % count : 0;
}
