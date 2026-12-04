import type { FightRosterEntry } from '../statsStore';

/** Bumped whenever a frame's internal shape changes. A viewer that sees a
 *  version it does not know disables slicing rather than guessing.
 *
 *  v2: frames carry a `reviveDetail` section. A v1 sidecar merged by a v2
 *  viewer would leave the revive accumulator empty, which must not be
 *  presented as "nobody was revived".
 *
 *  v3: the revive accumulator's per-utility `byCaster` map changed from a bare
 *  revive count to `{ casts, revives }`, and utility rows carry a skill icon. A
 *  v2 frame merged by a v3 viewer would add numbers to objects.
 *
 *  v4: the revive accumulator's Illusion of Life outcomes gained
 *  `diedUnderIol`. A v3 frame merged by a v4 viewer would add undefined and
 *  render NaN.
 *
 *  v5: frames carry a `rotationTimeline` section. A v4 sidecar merged by a
 *  v5 viewer would leave the rotation accumulator empty, and `finalize()`
 *  would then emit `rotationTimelineDrilldown = { fights: [], recorded: false }`
 *  — which the Rotation section renders as "needs a re-parse", even though
 *  those logs do have rotation data; only the sidecar predates the feature. */
export const SLICE_SIDECAR_VERSION = 5;

/** The tray's view of a fight. Deliberately the Phase A roster shape, so
 *  `FightSliceTray` renders sidecar fights with no changes at all. */
export type SliceFightEntry = FightRosterEntry;

/**
 * Pre-finalize aggregator state for exactly one fight, Map/Set-encoded.
 * Opaque by design: only `IncrementalAggregator.exportFrame` writes it and
 * only `IncrementalAggregator.mergeFrame` reads it.
 */
export interface SliceFrame {
    [section: string]: unknown;
}

export interface SliceSidecar {
    version: number;
    /** Hash of the settings the frames were built under. A viewer whose report
     *  disagrees disables slicing rather than rendering wrong numbers. */
    settingsHash: string;
    /** Frozen publish order. Ordinal addressing is stable because of this. */
    fights: SliceFightEntry[];
    /** `frames[i]` is the frame for `fights[i]`. */
    frames: SliceFrame[];
}

/** A frame in its decoded form: Map/Set-bearing and structured-clone-safe, so
 *  it can be stored in IndexedDB as is. */
export type FrameState = Record<string, unknown>;
