/**
 * Real-time clocks: clocks with `realtime.enabled` advance by `realtime.rate` clock seconds per real second.
 *
 * Runs only on the active GM. Every REALTIME_INTERVAL seconds the elapsed real time (measured with
 * performance.now(), capped at 5 intervals so a sleeping tab doesn't cause a huge jump) is converted to clock
 * time; fractions are carried over so slow rates don't lose time. Nothing advances while the game is paused,
 * or (with `pauseInCombat`) while a started combat uses the clock.
 */
import { MODULE_ID, SETTINGS } from "../constants.mjs";

/** @type {object|null} */
let API = null;

let handle = null;
let intervalSeconds = 0;
let lastTick = 0;
/** clockId → fractional clock seconds not yet applied */
const carry = new Map();
/** clockIds with a write in flight */
const inFlight = new Set();

function readInterval() {
  let value = 10;
  try {
    value = Number(game.settings.get(MODULE_ID, SETTINGS.REALTIME_INTERVAL));
  } catch { /* setting not registered */ }
  return Math.min(600, Math.max(1, Number.isFinite(value) ? value : 10));
}

function start() {
  stop();
  intervalSeconds = readInterval();
  lastTick = performance.now();
  handle = setInterval(tick, intervalSeconds * 1000);
}

function stop() {
  if (handle) clearInterval(handle);
  handle = null;
  carry.clear();
}

/** Start or stop depending on whether this client is the active GM */
function evaluate() {
  if (!API?.store.ready) return;
  if (game.user.isActiveGM) {
    if (!handle) start();
  } else if (handle) {
    stop();
  }
}

function combatPaused(clockId) {
  for (const combat of game.combats ?? []) {
    if (combat.started && API.resolver.forCombat(combat) === clockId) return true;
  }
  return false;
}

function tick() {
  const now = performance.now();
  const elapsed = Math.min((now - lastTick) / 1000, intervalSeconds * 5);
  lastTick = now;

  if (!game.user.isActiveGM) return stop();
  // The interval setting changed: reschedule (this tick's elapsed time is still applied)
  if (readInterval() !== intervalSeconds) {
    if (handle) clearInterval(handle);
    intervalSeconds = readInterval();
    handle = setInterval(tick, intervalSeconds * 1000);
  }
  if (game.paused || !API.store.ready || !(elapsed > 0)) return;

  for (const clock of API.store.clocks) {
    const rt = clock.realtime;
    if (!rt?.enabled || !(rt.rate > 0)) {
      carry.delete(clock.id);
      continue;
    }
    if (rt.pauseInCombat && combatPaused(clock.id)) continue;
    const total = (elapsed * rt.rate) + (carry.get(clock.id) ?? 0);
    const whole = Math.trunc(total);
    carry.set(clock.id, total - whole);
    if (whole < 1) continue;
    if (inFlight.has(clock.id)) {
      // Previous write still pending: keep the time for the next tick
      carry.set(clock.id, total);
      continue;
    }
    inFlight.add(clock.id);
    API.advance(clock.id, whole, { reason: "realtime" })
      .catch(err => console.error(`${MODULE_ID} | real-time advance failed for ${clock.name}`, err))
      .finally(() => inFlight.delete(clock.id));
  }
}

/** @param {object} api */
export function installRealtime(api) {
  API = api;
  Hooks.on(api.HOOKS.READY, evaluate);
  Hooks.on("userConnected", () => evaluate());
  Hooks.on("updateUser", (_user, changes) => {
    if (changes && ("role" in changes || "active" in changes)) evaluate();
  });
  // Paused → unpaused must not credit the paused span
  Hooks.on("pauseGame", paused => {
    if (!paused) lastTick = performance.now();
  });
}
