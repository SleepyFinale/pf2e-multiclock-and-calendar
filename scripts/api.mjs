/**
 * Public API, exposed as `game.modules.get("pf2e-multiclock-and-calendar").api` and `globalThis.MultiClock`.
 *
 * Examples (macros):
 *   const mc = game.modules.get("pf2e-multiclock-and-calendar").api;
 *   const id = mc.clockIdFor(canvas.scene);
 *   await mc.advance(id, { hours: 8 });                 // calendar-aware units
 *   await mc.advance(id, -600);                         // rewind 10 minutes
 *   await mc.toTimeOfDay(id, "dawn");
 *   await mc.setTime(id, { year: 4725, month: 3, day: 12, hour: 9 });
 *   mc.snapshot(id).date                                // "Oathday, 12th of Gozran, 4725 AR"
 *   await mc.assign(game.actors.getName("Valeros"), id);
 */
import { MODULE_ID, HOOKS, FLAGS } from "./constants.mjs";
import { CalendarEngine, normalizeCalendar } from "./calendar/engine.mjs";
import { PRESETS, getPreset, buildUniformCalendar } from "./calendar/presets.mjs";
import { ClockStore } from "./data/store.mjs";
import { ClockResolver } from "./data/resolver.mjs";
import { withWorldTime, collectTimedActors, rebaseActorEffects, shiftActorEffects } from "./integrations/effects.mjs";

export function createApi() {
  const store = new ClockStore();
  const resolver = new ClockResolver(store);

  /**
   * Before an operation that changes which clock actors resolve to (default change, deletion),
   * predict each actor's clock afterwards and re-base its effects so remaining durations are kept.
   * Effects are shifted *before* the operation is saved, so PF2e never sees them as expired.
   */
  async function rebaseForResolutionChange(spec) {
    if (!game.user.isGM) return;
    const actors = collectTimedActors();
    const before = new Map(actors.map(a => [a, resolver.forActor(a)]));
    const after = store.preview(spec, () => new Map(actors.map(a => [a, resolver.forActor(a)])));
    for (const actor of actors) {
      const from = before.get(actor);
      const to = after.get(actor);
      if (from && to && from !== to) await rebaseActorEffects(actor, from, to, api);
    }
  }

  const api = {
    MODULE_ID,
    HOOKS,
    FLAGS,
    store,
    resolver,
    CalendarEngine,
    normalizeCalendar,
    presets: PRESETS,
    getPreset,
    buildUniformCalendar,
    withWorldTime,

    /** Filled in by app modules at init: openHud, toggleHud, renderHud, openManager, openEditor, openCalendar, openSetDate, openAssign, openAssignments */
    apps: {},

    /** Filled in by integrations/assignment.mjs: assign(document, clockId|null, options) */
    assign: async () => { throw new Error("Assignment not initialized"); },

    /* ---------- Reading ---------- */

    get clocks() { return store.clocks; },
    getClock: id => store.get(id),
    getDefaultClock: () => store.defaultClock,
    get defaultClockId() { return store.defaultId; },
    getTime: id => store.getTime(id ?? store.defaultId),
    getComponents: id => store.getComponents(id ?? store.defaultId),
    getEngine: id => store.engine(id ?? store.defaultId),
    snapshot: (id, options) => store.snapshot(id ?? store.defaultId, options),

    /** Formatted date for a clock (now, or at `time`) */
    formatDate(id, time) {
      id ??= store.defaultId;
      const engine = store.engine(id);
      return engine ? engine.formatDate(time ?? store.getTime(id)) : "";
    },
    /** Formatted time for a clock (now, or at `time`) */
    formatTime(id, time, options) {
      id ??= store.defaultId;
      const engine = store.engine(id);
      return engine ? engine.formatTime(time ?? store.getTime(id), options) : "";
    },

    /** Clock id for any Scene/Actor/Token/Item/ActiveEffect/Combat/ChatMessage */
    clockIdFor: doc => resolver.forDocument(doc),
    clockFor: doc => store.get(resolver.forDocument(doc)),
    visibleClockIds: user => resolver.visibleClockIds(user),
    primaryClockId: user => resolver.primaryClockId(user),

    /* ---------- Time ---------- */

    advance: (id, delta, options) => store.advance(id, delta, options),
    setTime: (id, time, options) => store.setTime(id, time, options),
    toTimeOfDay: (id, anchor, mode, options) => store.toTimeOfDay(id, anchor, mode, options),
    canAdvance: (id, user) => store.canAdvance(id, user),

    /* ---------- Definitions (GM) ---------- */

    createClock: (data, options) => store.create(data, options),
    updateClock: (id, changes) => store.update(id, changes),

    /** Replace a clock's calendar; effects on its actors are shifted so their remaining durations are kept */
    async setCalendar(id, calendar, options = {}) {
      if (game.user.isGM && store.has(id)) {
        const shift = store.previewCalendarTime(id, calendar, options) - store.getTime(id);
        if (shift) {
          for (const actor of collectTimedActors()) {
            if (resolver.forActor(actor) === id) await shiftActorEffects(actor, shift);
          }
        }
      }
      return store.setCalendar(id, calendar, options);
    },

    /** Delete a clock; actors and scenes on it fall back to the default clock (effects re-based) */
    async deleteClock(id) {
      if (!store.has(id)) return;
      const nextDefault = (store.defaultId === id) ? (store.clocks.find(c => c.id !== id)?.id) : store.defaultId;
      await rebaseForResolutionChange({ defaultId: nextDefault, exclude: [id] });
      return store.delete(id);
    },
    duplicateClock: id => store.duplicate(id),

    /** Make a clock the default; unassigned actors move to it (effects re-based) */
    async setDefaultClock(id) {
      if (!store.has(id)) throw new Error(`Unknown clock ${id}`);
      if (store.defaultId !== id) await rebaseForResolutionChange({ defaultId: id });
      return store.setDefault(id);
    },

    /**
     * Before disabling the module: move every effect's start time back into Foundry world time,
     * so PF2e computes the same remaining durations without this module. GM only.
     */
    async resetEffectsToWorldTime() {
      if (!game.user.isGM) throw new Error(game.i18n.localize("MULTICLOCK.Error.GMOnly"));
      let count = 0;
      for (const actor of collectTimedActors()) {
        const shift = game.time.worldTime - store.getTime(resolver.forActor(actor));
        if (shift) { await shiftActorEffects(actor, shift); count++; }
      }
      return count;
    },
    setLinked: (id, linked) => store.setLinked(id, linked),
    reorderClocks: ids => store.reorder(ids),
  };
  return api;
}
