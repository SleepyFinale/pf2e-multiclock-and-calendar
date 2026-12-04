/**
 * Scene darkness follows the scene's clock.
 *
 * A scene is synced when its `darknessSync` flag is "enabled", or when it is "default" and both the world
 * setting and the clock's own `darknessSync` are on. Scenes with a core darkness lock are never touched.
 * Only the active GM writes; time changes of a clock are debounced and applied to all of its scenes in a
 * single Scene.updateDocuments batch.
 */
import { MODULE_ID, SETTINGS, FLAGS } from "../constants.mjs";

/** @type {object|null} */
let API = null;

/** Per-clock trailing debounce: clockId → {timer, delta} */
const pending = new Map();
const DEBOUNCE_MS = 100;
/** Minimum darkness difference worth writing */
const EPSILON = 0.01;

/** Signature of the parts of each clock that affect darkness, to detect relevant definition changes */
let lastSignatures = new Map();
let lastDefaultId = null;

/**
 * Is darkness sync on for this scene?
 * @param {Scene} scene
 */
export function syncEnabled(scene) {
  if (!scene || !API) return false;
  if (scene.environment?.darknessLock) return false;
  const clockId = API.resolver.forScene(scene);
  const clock = API.store.get(clockId);
  if (!clock) return false;
  const flag = scene.getFlag?.(MODULE_ID, FLAGS.DARKNESS) ?? "default";
  if (flag === "enabled") return true;
  if (flag === "disabled") return false;
  // Respect a per-scene choice the GM made in PF2e's own scene settings before this module took over
  const sys = ["pf2e", "sf2e"].includes(game.system?.id) ? game.system.id : null;
  const sysFlag = sys ? scene.flags?.[sys]?.syncDarkness : null;
  if (sysFlag === "enabled") return !!clock.darknessSync;
  if (sysFlag === "disabled") return false;
  return !!game.settings.get(MODULE_ID, SETTINGS.DARKNESS_SYNC_DEFAULT) && !!clock.darknessSync;
}

/** Animation length (ms) for a darkness change of `change` (0–1) */
function animationFor(change) {
  return Math.round(Math.min(10000, 500 + (Math.abs(change) * 8000)));
}

/** Target darkness for a scene, or null when the scene is not synced */
function targetFor(scene) {
  if (!syncEnabled(scene)) return null;
  const clockId = API.resolver.forScene(scene);
  const engine = API.store.engine(clockId);
  if (!engine) return null;
  return engine.darknessAt(API.store.getTime(clockId));
}

function currentDarkness(scene) {
  return Number(scene.environment?.darknessLevel ?? 0) || 0;
}

/**
 * Sync one scene's darkness to its clock now (GM only).
 * @param {Scene} scene
 * @param {{animate?: boolean|number}} [options]  true = duration scaled to the change; a number = duration in ms
 * @returns {Promise<Scene|null>}
 */
export async function syncScene(scene, { animate = false } = {}) {
  if (!API || !scene || !game.user.isGM || !API.store.ready) return null;
  const target = targetFor(scene);
  if (target === null) return null;
  const change = Math.abs(currentDarkness(scene) - target);
  if (change < EPSILON) return null;
  const ms = (typeof animate === "number") ? Math.max(0, animate) : (animate ? animationFor(change) : 0);
  const options = ms > 0 ? { animateDarkness: ms } : {};
  try {
    return await scene.update({ "environment.darknessLevel": target }, options);
  } catch (err) {
    console.error(`${MODULE_ID} | darkness sync failed for scene ${scene.id}`, err);
    return null;
  }
}

/**
 * Sync every scene using a clock, in one batch.
 * @param {string} clockId
 * @param {{delta?: number|null}} [options]  Time delta of the change; null = no animation
 */
async function syncClockScenes(clockId, { delta = null } = {}) {
  if (!API?.store.ready || !game.user.isActiveGM) return;
  const engine = API.store.engine(clockId);
  if (!engine) return;
  const target = engine.darknessAt(API.store.getTime(clockId));
  const updates = [];
  let maxChange = 0;
  for (const scene of game.scenes ?? []) {
    if (API.resolver.forScene(scene) !== clockId) continue;
    if (!syncEnabled(scene)) continue;
    const change = Math.abs(currentDarkness(scene) - target);
    if (change < EPSILON) continue;
    maxChange = Math.max(maxChange, change);
    updates.push({ _id: scene.id, "environment.darknessLevel": target });
  }
  if (!updates.length) return;
  const bigJump = (delta === null) || (Math.abs(delta) >= engine.secondsPerDay);
  const options = bigJump ? {} : { animateDarkness: animationFor(maxChange) };
  try {
    await CONFIG.Scene.documentClass.updateDocuments(updates, options);
  } catch (err) {
    console.error(`${MODULE_ID} | darkness sync failed for clock ${clockId}`, err);
  }
}

/** Debounced per-clock sync; deltas of a burst are summed */
function schedule(clockId, delta) {
  const entry = pending.get(clockId) ?? { timer: null, delta: 0, animate: true };
  if (delta === null) entry.animate = false;
  else entry.delta += delta;
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    pending.delete(clockId);
    syncClockScenes(clockId, { delta: entry.animate ? entry.delta : null });
  }, DEBOUNCE_MS);
  pending.set(clockId, entry);
}

/** Sync all clocks' scenes without animation */
function scheduleAll() {
  for (const clock of API.store.clocks) schedule(clock.id, null);
}

function signature(clock) {
  return JSON.stringify([clock.darknessSync, clock.calendar?.time, clock.calendar?.daylight, clock.calendar?.months]);
}

function onClocksChanged() {
  if (!game.user.isActiveGM || !API.store.ready) return;
  const next = new Map(API.store.clocks.map(c => [c.id, signature(c)]));
  const defaultId = API.store.defaultId;
  if (defaultId !== lastDefaultId) {
    // Scenes without their own clock moved to another clock
    lastDefaultId = defaultId;
    lastSignatures = next;
    scheduleAll();
    return;
  }
  for (const [id, sig] of next) {
    if (lastSignatures.get(id) !== sig) schedule(id, null);
  }
  lastSignatures = next;
}

function flagsTouched(changes) {
  const flags = changes?.flags?.[MODULE_ID];
  if (!flags || typeof flags !== "object") return false;
  return Object.keys(flags).some(k => k.replace(/^-=/, "") === FLAGS.CLOCK || k.replace(/^-=/, "") === FLAGS.DARKNESS);
}

/** @param {object} api */
export function installDarkness(api) {
  API = api;

  Hooks.on(api.HOOKS.TIME_CHANGED, (clockId, _time, delta) => {
    if (!game.user.isActiveGM) return;
    schedule(clockId, Number(delta) || 0);
  });

  Hooks.on(api.HOOKS.CLOCKS_CHANGED, onClocksChanged);

  Hooks.on(api.HOOKS.READY, () => {
    lastSignatures = new Map(api.store.clocks.map(c => [c.id, signature(c)]));
    lastDefaultId = api.store.defaultId;
    if (game.user.isActiveGM) scheduleAll();
    else if (game.user.isGM && canvas?.scene) syncScene(canvas.scene);
  });

  // A GM viewing a scene brings it up to date immediately
  Hooks.on("canvasReady", cnv => {
    if (!game.user.isGM || !api.store.ready) return;
    const scene = cnv?.scene ?? canvas?.scene;
    if (scene) syncScene(scene);
  });

  Hooks.on("updateScene", (scene, changes) => {
    if (!game.user.isActiveGM || !api.store.ready) return;
    const activated = changes?.active === true;
    const unlocked = changes?.environment?.darknessLock === false;
    if (activated || unlocked || flagsTouched(changes)) syncScene(scene);
  });

  // The world default changed: re-evaluate every scene
  const onSetting = setting => {
    if (setting?.key !== `${MODULE_ID}.${SETTINGS.DARKNESS_SYNC_DEFAULT}`) return;
    if (game.user.isActiveGM && api.store.ready) scheduleAll();
  };
  Hooks.on("updateSetting", onSetting);
  Hooks.on("createSetting", onSetting);
}
