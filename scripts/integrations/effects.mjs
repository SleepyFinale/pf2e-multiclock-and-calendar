/**
 * Per-clock effect durations.
 *
 * PF2e (and core ActiveEffects) measure durations against the single global `game.time.worldTime`:
 *   remaining = start + duration − game.time.worldTime
 * To make each actor's effects tick on *its* clock we:
 *  1. Wrap the duration getters/methods so that, while they run, `game.time.worldTime` reports the
 *     owning actor's clock time (a synchronous, re-entrant shadow property on the GameTime instance).
 *  2. Stamp newly created effects with their actor's clock time (shift `system.start.value` from
 *     world time into clock time in preCreate hooks, which run after the documents' own _preCreate).
 *  3. Re-base effect start times when an actor moves to another clock, so remaining durations are kept.
 *  4. Re-prepare actors and run PF2e's expiry when a non-linked clock changes.
 */
import { MODULE_ID } from "../constants.mjs";

let enabled = false;

/* -------------------------------------------- */
/*  World-time shadowing                        */
/* -------------------------------------------- */

/**
 * Run `fn` while `game.time.worldTime` reports `time`. Re-entrant and exception-safe.
 * @template T
 * @param {number} time
 * @param {() => T} fn
 * @returns {T}
 */
export function withWorldTime(time, fn) {
  const gt = game.time;
  const previous = Object.getOwnPropertyDescriptor(gt, "worldTime");
  Object.defineProperty(gt, "worldTime", { value: time, configurable: true, enumerable: false, writable: false });
  try {
    return fn();
  } finally {
    if (previous) Object.defineProperty(gt, "worldTime", previous);
    else delete gt.worldTime;
  }
}

/** Verify shadowing works on this Foundry build */
function selfTest() {
  try {
    const real = game.time.worldTime;
    const probe = real + 123457;
    const seen = withWorldTime(probe, () => game.time.worldTime);
    return seen === probe && game.time.worldTime === real && !Object.hasOwn(game.time, "worldTime");
  } catch (err) {
    console.error(`${MODULE_ID} | world time shadowing self-test failed`, err);
    return false;
  }
}

/* -------------------------------------------- */
/*  Patching helpers                            */
/* -------------------------------------------- */

/** Find the prototype in the chain that owns `key` */
function findOwner(proto, key) {
  let p = proto;
  while (p && p !== Object.prototype) {
    if (Object.hasOwn(p, key)) return p;
    p = Object.getPrototypeOf(p);
  }
  return null;
}

/**
 * Wrap a getter so it runs under the document's clock time.
 * @param {object} proto
 * @param {string} key
 * @param {(doc: any) => string|null} clockFor
 */
function wrapGetter(proto, key, clockFor, api) {
  const owner = findOwner(proto, key);
  if (!owner) return false;
  const desc = Object.getOwnPropertyDescriptor(owner, key);
  if (!desc?.get || desc.get.__multiclock) return false;
  const original = desc.get;
  const wrapped = function () {
    if (!enabled) return original.call(this);
    const time = clockTimeFor(this, clockFor, api);
    if (time === null) return original.call(this);
    return withWorldTime(time, () => original.call(this));
  };
  wrapped.__multiclock = true;
  Object.defineProperty(owner, key, { ...desc, get: wrapped });
  return true;
}

/** Wrap a synchronous method so it runs under the document's clock time. */
function wrapMethod(proto, key, clockFor, api) {
  const owner = findOwner(proto, key);
  if (!owner) return false;
  const original = owner[key];
  if (typeof original !== "function" || original.__multiclock) return false;
  const wrapped = function (...args) {
    if (!enabled) return original.apply(this, args);
    const time = clockTimeFor(this, clockFor, api);
    if (time === null) return original.apply(this, args);
    return withWorldTime(time, () => original.apply(this, args));
  };
  wrapped.__multiclock = true;
  Object.defineProperty(owner, key, { value: wrapped, configurable: true, writable: true, enumerable: false });
  return true;
}

/** Clock time for a document, or null when it equals world time (no shadowing needed) */
function clockTimeFor(doc, clockFor, api) {
  try {
    const id = clockFor(doc);
    if (!id) return null;
    const t = api.store.getTime(id);
    return (t === game.time.worldTime) ? null : t;
  } catch {
    return null;
  }
}

/* -------------------------------------------- */
/*  Install                                     */
/* -------------------------------------------- */

/**
 * Install duration patches. Call in `ready` (after the system registered its document classes).
 * @param {object} api  The module API ({store, resolver})
 */
export function installEffectTime(api) {
  if (!selfTest()) {
    ui.notifications?.error("MULTICLOCK.Error.EffectsUnsupported", { localize: true, permanent: true });
    return;
  }
  const forItem = doc => api.resolver.forItem(doc);
  const forAE = doc => api.resolver.forActiveEffect(doc);
  const patched = [];

  // PF2e effect-like items (effects, conditions, afflictions)
  const itemClasses = CONFIG.PF2E?.Item?.documentClasses ?? {};
  const effectClass = itemClasses.effect;
  if (effectClass) {
    if (wrapGetter(effectClass.prototype, "remainingDuration", forItem, api)) patched.push("AbstractEffectPF2e#remainingDuration");
  }
  const afflictionClass = itemClasses.affliction;
  if (afflictionClass) {
    if (wrapGetter(afflictionClass.prototype, "remainingStageDuration", forItem, api)) patched.push("AfflictionPF2e#remainingStageDuration");
  }

  // Core ActiveEffect durations (names differ between Foundry generations; wrap whatever exists)
  const aeProto = CONFIG.ActiveEffect?.documentClass?.prototype;
  if (aeProto) {
    for (const key of ["_prepareDuration", "_prepareTimeBasedDuration", "_requiresDurationUpdate", "updateDuration"]) {
      if (wrapMethod(aeProto, key, forAE, api)) patched.push(`ActiveEffect#${key}`);
    }
  }

  enabled = true;
  console.log(`${MODULE_ID} | per-clock effect durations installed:`, patched.join(", ") || "(nothing to patch)");

  Hooks.on("preCreateItem", (item, data) => stampItem(item, data, api));
  Hooks.on("preCreateActiveEffect", (effect, data) => stampActiveEffect(effect, data, api));
}

/* -------------------------------------------- */
/*  Stamping new effects                        */
/* -------------------------------------------- */

function stampItem(item, data, api) {
  if (!enabled) return;
  const actor = item.parent instanceof Actor ? item.parent : null;
  if (!actor) return;
  const start = item._source?.system?.start;
  const dataStart = data?.system?.start;
  const value = Number.isFinite(start?.value) ? start.value : (Number.isFinite(dataStart?.value) ? dataStart.value : null);
  if (value === null) return;
  const shift = api.store.getTime(api.resolver.forActor(actor)) - game.time.worldTime;
  if (!shift) return;
  const shifted = value + shift;
  item.updateSource({ "system.start.value": shifted });
  if (dataStart && typeof dataStart === "object") dataStart.value = shifted;
}

function stampActiveEffect(effect, data, api) {
  if (!enabled) return;
  const wt = game.time.worldTime;
  const shift = api.store.getTime(api.resolver.forActiveEffect(effect)) - wt;
  if (!shift) return;
  const src = effect._source ?? {};
  // Foundry v14: start.time; v13: duration.startTime. Only shift fresh stamps (== world time now).
  if (src.start && src.start.time === wt) {
    effect.updateSource({ "start.time": wt + shift });
    if (data?.start) data.start.time = wt + shift;
  } else if (src.duration && src.duration.startTime === wt) {
    effect.updateSource({ "duration.startTime": wt + shift });
    if (data?.duration) data.duration.startTime = wt + shift;
  }
}

/* -------------------------------------------- */
/*  Re-basing on clock reassignment             */
/* -------------------------------------------- */

/**
 * Shift every timed effect stamp on an actor by `delta` seconds. GM only.
 * @param {Actor} actor
 * @param {number} delta
 */
export async function shiftActorEffects(actor, delta) {
  if (!actor || !game.user.isGM || !delta) return;
  const itemUpdates = [];
  for (const item of actor.items ?? []) {
    const start = item._source?.system?.start;
    if (start && Number.isFinite(start.value)) {
      itemUpdates.push({ _id: item.id, "system.start.value": start.value + delta });
    }
  }
  const aeUpdates = [];
  for (const effect of actor.effects ?? []) {
    const src = effect._source ?? {};
    if (Number.isFinite(src.start?.time)) aeUpdates.push({ _id: effect.id, "start.time": src.start.time + delta });
    else if (Number.isFinite(src.duration?.startTime)) aeUpdates.push({ _id: effect.id, "duration.startTime": src.duration.startTime + delta });
  }
  const opts = { [MODULE_ID]: { rebase: true }, render: false };
  if (itemUpdates.length) await actor.updateEmbeddedDocuments("Item", itemUpdates, opts);
  if (aeUpdates.length) await actor.updateEmbeddedDocuments("ActiveEffect", aeUpdates, opts);
}

/** Does the actor carry any time-stamped effect? */
export function hasTimedStamps(actor) {
  for (const item of actor?.items ?? []) if (Number.isFinite(item._source?.system?.start?.value)) return true;
  for (const effect of actor?.effects ?? []) {
    const src = effect._source ?? {};
    if (Number.isFinite(src.start?.time) || Number.isFinite(src.duration?.startTime)) return true;
  }
  return false;
}

/** Every actor in the world that has timed effects: world actors plus unlinked token actors on all scenes */
export function collectTimedActors() {
  const out = [];
  for (const actor of game.actors ?? []) if (hasTimedStamps(actor)) out.push(actor);
  for (const scene of game.scenes ?? []) {
    for (const token of scene.tokens ?? []) {
      if (token.actorLink) continue;
      const actor = token.actor;
      if (actor && hasTimedStamps(actor)) out.push(actor);
    }
  }
  return out;
}

/**
 * Shift timed effects on an actor by the difference between two clocks so their remaining
 * durations are preserved when the actor moves from `fromId` to `toId`. GM only.
 * For synthetic (unlinked token) actors the clock their stamps are in is remembered on the token
 * (flag `stampClock`), so copies/pastes of the token are not re-based twice.
 */
export async function rebaseActorEffects(actor, fromId, toId, api) {
  if (!actor || !game.user.isGM || !fromId || !toId || fromId === toId) return;
  const delta = api.store.getTime(toId) - api.store.getTime(fromId);
  await shiftActorEffects(actor, delta);
  const token = actor.isToken ? actor.token : null;
  if (token && token.getFlag?.(MODULE_ID, "stampClock") !== toId) {
    await token.update({ [`flags.${MODULE_ID}.stampClock`]: toId }, { [MODULE_ID]: { assigned: true } });
  }
}

/* -------------------------------------------- */
/*  Expiry refresh on clock changes             */
/* -------------------------------------------- */

/**
 * Re-prepare actors on a clock and let PF2e expire/remove effects. Runs on every client
 * (PF2e only deletes from the actor's primary updater).
 * @param {string} clockId
 * @param {object} api
 */
export function refreshClockActors(clockId, api) {
  const actors = new Set();
  const tracker = game.pf2e?.effectTracker;
  const consider = actor => { if (actor && api.resolver.forActor(actor) === clockId) actors.add(actor); };
  if (tracker?.effects) for (const e of tracker.effects) consider(e.actor);
  if (!tracker) {
    for (const actor of game.actors ?? []) if (actor.effects?.size || actor.items?.some?.(i => i.system?.start)) consider(actor);
    for (const token of canvas?.scene?.tokens ?? []) if (!token.actorLink) consider(token.actor);
  }
  for (const actor of actors) {
    try {
      // Like PF2e on world-time changes: re-prepare only. Expired effects get deleted by the tracker,
      // which re-renders sheets through the normal document update (re-rendering here would wipe
      // what players are typing on every real-time tick).
      actor.reset();
    } catch (err) {
      console.warn(`${MODULE_ID} | failed to refresh actor ${actor?.name}`, err);
    }
  }
  if (tracker) {
    try { tracker.refresh(); } catch (err) { console.warn(`${MODULE_ID} | effect tracker refresh failed`, err); }
  }
  try { game.pf2e?.effectPanel?.refresh?.(); } catch { /* ignore */ }
  canvas?.tokens?.placeables?.forEach(t => { if (actors.has(t.actor)) t.renderFlags?.set({ refreshEffects: true }); });
}
