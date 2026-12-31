/**
 * Parts of the journey (0..1) that more than one file has to agree on. Kept apart from the scenes themselves: those
 * bring three.js along, which the page only loads later.
 */

/**
 * The solar system between the galaxy and Earth (space.ts). It is drawn from where its largest things are a few dozen
 * pixels wide: any earlier it cost a whole screen's worth of work, on top of the galaxy, for specks.
 */
export const SPACE_FROM = 0.21, SPACE_TO = 0.5;
