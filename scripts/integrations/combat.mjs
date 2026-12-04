/**
 * Combat time: Foundry advances core world time when rounds/turns change (the server applies the
 * `worldTime.delta` update option; PF2e sets CONFIG.time.roundTime = 6). That would move the
 * *linked* clock no matter which scene the fight is on. We intercept the update on the client that
 * initiates it:
 *  - combat on the linked clock → leave it alone (core advances world time = that clock)
 *  - combat on any other clock  → zero the core delta and advance that clock instead, scaled to
 *    its own round length (secondsPerRound / CONFIG.time.roundTime).
 */
import { MODULE_ID } from "../constants.mjs";

export function installCombatTime(api) {
  Hooks.on("preUpdateCombat", (combat, changed, options) => {
    const wt = options?.worldTime;
    if (!wt || !Number.isFinite(wt.delta) || wt.delta === 0) return;
    if (options[MODULE_ID]?.handled) return;
    const clockId = api.resolver.forCombat(combat);
    const clock = api.store.get(clockId);
    if (!clock) return;

    // Scale core round time to the clock's own round length
    const coreRound = Number(CONFIG.time.roundTime) || 0;
    const engine = api.store.engine(clockId);
    const clockRound = engine?.secondsPerRound ?? coreRound;
    const scaled = (coreRound > 0 && clockRound !== coreRound)
      ? Math.round((wt.delta / coreRound) * clockRound)
      : wt.delta;

    options[MODULE_ID] = { handled: true, clockId, delta: scaled };
    if (clock.linked && scaled === wt.delta) return; // core advances world time == linked clock

    wt.delta = 0;
    if (!scaled) return;
    const advance = () => api.store.advance(clockId, scaled, { reason: "combat", combatId: combat.id })
      .catch(err => console.error(`${MODULE_ID} | failed to advance clock for combat`, err));
    // Players cannot write world settings: the store routes their request to the GM.
    // Players need permission to advance, so ask the GM directly for combat-driven changes.
    if (game.user.isGM) advance();
    else requestCombatAdvance(api, clockId, scaled, combat);
  });
}

/** Player-initiated turn/round change: ask the active GM to advance the combat's clock */
function requestCombatAdvance(api, clockId, delta, combat) {
  const gm = game.users.activeGM;
  if (!gm) return;
  gm.query(`${MODULE_ID}.combat`, { clockId, delta, combatId: combat.id }, { timeout: 15000 })
    .catch(err => console.warn(`${MODULE_ID} | combat time request failed`, err));
}

/** GM-side handler for player-initiated combat time */
export function registerCombatQuery(api) {
  CONFIG.queries ??= {};
  CONFIG.queries[`${MODULE_ID}.combat`] = async (data) => {
    if (!game.user.isActiveGM) return null;
    const combat = game.combats.get(data?.combatId);
    if (!combat || !api.store.has(data.clockId)) return null;
    // Only honor deltas that match the combat's clock and a sane magnitude (≤ 1 hour per change)
    if (api.resolver.forCombat(combat) !== data.clockId) return null;
    const delta = Number(data.delta);
    if (!Number.isFinite(delta) || Math.abs(delta) > 3600) return null;
    return api.store.advance(data.clockId, delta, { reason: "combat", combatId: combat.id });
  };
}
