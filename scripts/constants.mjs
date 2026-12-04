/**
 * Shared constants for the PF2e Multi-Clock & Calendar module.
 * Nothing in this file may touch Foundry globals at import time.
 */

export const MODULE_ID = "pf2e-multiclock-and-calendar";

/** Prefix used for i18n keys */
export const I18N = "MULTICLOCK";

/** Template root */
export const TEMPLATES = `modules/${MODULE_ID}/templates`;

/** World/user/client settings keys */
export const SETTINGS = Object.freeze({
  /** Object keyed by clock id → ClockData (world, hidden) */
  CLOCKS: "clocks",
  /** Id of the default clock (world, hidden) */
  DEFAULT_CLOCK: "defaultClockId",
  /** Schema version of stored data, for migrations (world, hidden) */
  DATA_VERSION: "dataVersion",
  /** Players may open the clock HUD (world) */
  PLAYERS_CAN_VIEW: "playersCanView",
  /** Players may see every non-hidden clock instead of only clocks relevant to them (world) */
  PLAYERS_SEE_ALL: "playersSeeAllClocks",
  /** Players may advance/rewind the clocks relevant to them (world) */
  PLAYERS_CAN_ADVANCE: "playersCanAdvance",
  /** Hide the PF2e World Clock button and stop PF2e from syncing darkness (world) */
  TAKE_OVER_PF2E: "takeOverPf2eClock",
  /** Default for scenes whose darkness-sync flag is "default" (world) */
  DARKNESS_SYNC_DEFAULT: "darknessSyncDefault",
  /** Scenes with a clock force their tokens' actors onto that clock by default (world) */
  SCENE_ENFORCE_DEFAULT: "sceneEnforceDefault",
  /** Stamp chat messages with the speaker's clock date (world) */
  CHAT_TIMESTAMPS: "chatTimestamps",
  /** Real-time tick interval in seconds (world) */
  REALTIME_INTERVAL: "realtimeInterval",
  /** Open the HUD automatically on load (client) */
  HUD_AUTO_OPEN: "hudAutoOpen",
  /** Clock ids the user collapsed in the HUD (client) */
  HUD_COLLAPSED: "hudCollapsed",
  /** Compact HUD mode (client) */
  HUD_COMPACT: "hudCompact",
  /** Time convention: 12 or 24 (client) */
  TIME_CONVENTION: "timeConvention",
});

/** Document flag keys (all under flags[MODULE_ID]) */
export const FLAGS = Object.freeze({
  /** Actor / Scene: assigned clock id */
  CLOCK: "clockId",
  /** Scene: "default" | "enabled" | "disabled" — whether tokens' actors are forced onto the scene's clock */
  ENFORCE: "enforce",
  /** Scene: "default" | "enabled" | "disabled" — darkness sync with the scene's clock */
  DARKNESS: "darknessSync",
  /** ChatMessage: { clockId, time } */
  STAMP: "stamp",
});

/** Hook names fired by this module (all prefixed with the module id) */
export const HOOKS = Object.freeze({
  /** (clockId, newTime, delta, options) — fired on every client after a clock's time changed */
  TIME_CHANGED: `${MODULE_ID}.timeChanged`,
  /** (clockId, newComponents, oldComponents) — fired on every client when the calendar day changes */
  DAY_CHANGED: `${MODULE_ID}.dayChanged`,
  /** (clocks: Record<string, ClockData>) — fired on every client after clock definitions change */
  CLOCKS_CHANGED: `${MODULE_ID}.clocksChanged`,
  /** (document, newClockId, oldClockId) — fired on the GM client after an actor/scene changes clock */
  ASSIGNMENT_CHANGED: `${MODULE_ID}.assignmentChanged`,
  /** (api) — fired once the module API is ready */
  READY: `${MODULE_ID}.ready`,
});

/** CONFIG.queries name used for player → GM requests */
export const QUERY = `${MODULE_ID}.request`;

/** Time-of-day anchors understood by the API */
export const TIME_OF_DAY = Object.freeze(["dawn", "noon", "dusk", "midnight"]);

/** Current stored-data schema version */
export const DATA_VERSION = 1;
