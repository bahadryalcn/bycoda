/** A reason written by this package. Only these messages leave the worker. */
export class Refusal extends Error {}
/** Called with the item being evaluated, so the Host can tell a stuck item from slow work. */
export type Progress = (item: number) => void;
