/**
 * End-to-end smoke test of the module against the Foundry stub (tests/smoke/foundry-stub.mjs).
 * Open tests/smoke/index.html over http.
 */
import { installStub, hookLog } from "./foundry-stub.mjs";

const results = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function test(name, fn) {
  try { await fn(); results.push({ name, ok: true }); }
  catch (err) { console.error(name, err); results.push({ name, ok: false, error: `${err?.message ?? err}\n${err?.stack ?? ""}` }); }
}
function eq(actual, expected, msg = "") {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${msg} expected ${e} got ${a}`);
}
function ok(cond, msg) { if (!cond) throw new Error(msg ?? "assertion failed"); }

const stub = installStub({ isGM: true });
let api;
const MODULE_ID = "pf2e-multiclock-and-calendar";
const events = [];

await test("module imports and init runs", async () => {
  await import("../../scripts/main.mjs");
  Hooks.callAll("init");
  Hooks.callAll("i18nInit");
  Hooks.callAll("setup");
  api = game.modules.get(MODULE_ID).api;
  ok(api, "api missing");
  ok(CONFIG.queries[`${MODULE_ID}.request`], "query not registered");
  Hooks.on(api.HOOKS.TIME_CHANGED, (id, time, delta, options) => events.push({ id, time, delta, options }));
});

await test("ready seeds a linked clock from the PF2e World Clock", async () => {
  Hooks.callAll("ready");
  await sleep(50);
  eq(api.store.size, 1);
  const clock = api.getDefaultClock();
  ok(clock.linked, "first clock should be linked");
  const s = api.snapshot(clock.id);
  eq(s.date, "Starday, 1st of Pharast, 4725 AR"); // 2025-03-01 was a Saturday
  eq(s.clock, "00:00:00");
});

let A, B;
await test("create an independent second clock", async () => {
  A = api.defaultClockId;
  const b = await api.createClock({ name: "Party B" }, { preset: "thirteen-moons", date: { year: 812, month: 4, day: 3, hour: 9 } });
  B = b.id;
  eq(api.store.size, 2);
  ok(!api.getClock(B).linked);
  eq(api.defaultClockId, A, "default unchanged");
  ok(api.snapshot(B).date.includes("812"), api.snapshot(B).date);
});

await test("advancing B does not move A or core world time", async () => {
  events.length = 0;
  const a0 = api.getTime(A), b0 = api.getTime(B), w0 = game.time.worldTime;
  await api.advance(B, 3600);
  eq(api.getTime(B), b0 + 3600);
  eq(api.getTime(A), a0);
  eq(game.time.worldTime, w0);
  eq(events.map(e => [e.id, e.delta]), [[B, 3600]]);
});

await test("advancing linked A moves core world time only", async () => {
  events.length = 0;
  const b0 = api.getTime(B), w0 = game.time.worldTime;
  await api.advance(A, { minutes: 10 });
  eq(game.time.worldTime, w0 + 600);
  eq(api.getTime(B), b0);
  eq(events.map(e => [e.id, e.delta]), [[A, 600]]);
});

let actor;
await test("effects tick on their actor's clock", async () => {
  actor = new stub.Actor({ name: "Valeros" });
  game.actors.set(actor.id, actor);
  await api.assign(actor, B);
  eq(api.clockIdFor(actor), B);
  const [effect] = await actor.createEmbeddedDocuments("Item", [{ type: "effect", name: "Bless", system: { duration: { value: 10, unit: "minutes" } } }]);
  eq(effect.system.start.value, api.getTime(B), "stamped in clock B time");
  eq(effect.remainingDuration.remaining, 600);
  await api.advance(A, 3600);
  eq(effect.remainingDuration.remaining, 600, "A advancing doesn't affect B's effects");
  await api.advance(B, 300);
  eq(effect.remainingDuration.remaining, 300);
  ok(!Object.hasOwn(game.time, "worldTime"), "world time shadow leaked");
});

await test("re-assigning keeps remaining duration (rebase)", async () => {
  const effect = actor.items.contents[0];
  await api.assign(actor, A);
  eq(api.clockIdFor(actor), A);
  eq(effect.remainingDuration.remaining, 300);
});

await test("combat on a B scene advances B instead of core time", async () => {
  await api.assign(actor, B);
  const scene = new stub.Scene({ name: "Ruins" });
  game.scenes.set(scene.id, scene);
  await api.assign(scene, B);
  const combat = new stub.Combat({ scene: scene.id });
  const options = { direction: 1, worldTime: { delta: 6 } };
  const b0 = api.getTime(B), w0 = game.time.worldTime;
  Hooks.call("preUpdateCombat", combat, { round: 2 }, options, game.user.id);
  await sleep(20);
  eq(options.worldTime.delta, 0, "core delta zeroed");
  eq(api.getTime(B), b0 + 6);
  eq(game.time.worldTime, w0);
});

await test("combat on the linked clock leaves core time alone", async () => {
  const scene = new stub.Scene({ name: "Town" });
  game.scenes.set(scene.id, scene);
  const combat = new stub.Combat({ scene: scene.id });
  const options = { direction: 1, worldTime: { delta: 6 } };
  Hooks.call("preUpdateCombat", combat, { round: 2 }, options, game.user.id);
  eq(options.worldTime.delta, 6);
});

await test("toTimeOfDay dawn/noon", async () => {
  await api.toTimeOfDay(A, "noon");
  eq(api.snapshot(A).components.hour, 12);
  await api.toTimeOfDay(B, "dawn");
  const s = api.snapshot(B);
  eq(s.components.secondsOfDay, s.daylight.dawn);
});

await test("linking B unlinks A and preserves both times", async () => {
  const a0 = api.getTime(A), b0 = api.getTime(B);
  await api.setLinked(B, true);
  ok(api.getClock(B).linked && !api.getClock(A).linked);
  eq(api.getTime(A), a0);
  eq(api.getTime(B), b0);
  await api.advance(B, 60);
  eq(api.getTime(A), a0);
  eq(api.getTime(B), b0 + 60);
  await api.setLinked(A, true);
});

await test("setCalendar keeps the date", async () => {
  const before = api.snapshot(B).components;
  const cal = structuredClone(api.getClock(B).calendar);
  cal.time.hoursPerDay = 20;
  await api.setCalendar(B, cal);
  const after = api.snapshot(B).components;
  eq([after.year, after.month, after.day], [before.year, before.month, before.day]);
});

await test("switching a clock's years to count down keeps its date; advancing a year goes down", async () => {
  const before = api.snapshot(B).components;
  const aBefore = api.getTime(A);
  const ev = await api.addEvent(B, { title: "Five years ago", year: before.year - 5, month: before.month, day: 1, repeat: "none" });
  const evId = ev?.id ?? api.getClock(B).events.at(-1).id;
  const evYear = () => api.getClock(B).events.find(e => e.id === evId).year;
  const cal = structuredClone(api.getClock(B).calendar);
  cal.years = { ...cal.years, direction: "down" };
  await api.setCalendar(B, cal);
  const after = api.snapshot(B).components;
  eq([after.year, after.month, after.day, after.hour], [before.year, before.month, before.day, before.hour]);
  eq(evYear(), before.year + 5, "event still 5 years in the past");
  await api.advance(B, { years: 1 });
  const later = api.snapshot(B).components;
  eq([later.year, later.month, later.day], [before.year - 1, before.month, before.day]);
  eq(api.getTime(A), aBefore, "other clock untouched");
  // Switch back so later tests see a normal calendar
  cal.years = { ...cal.years, direction: "up" };
  await api.setCalendar(B, cal);
  eq(api.snapshot(B).components.year, before.year - 1);
  eq(evYear(), before.year - 7, "event now 6 years in the past");
  await api.removeEvent(B, evId);
});

await test("snapshot fields present", async () => {
  const s = api.snapshot(B);
  for (const k of ["date", "clock", "period", "darkness", "moons", "daylight", "season"]) ok(k in s, k);
});

await test("PF2e darkness sync is suppressed when taking over", async () => {
  eq(await game.pf2e.worldClock.syncDarkness(), undefined);
});

await test("all apps open without throwing", async () => {
  const open = [
    ["openHud", []], ["openManager", []], ["openEditor", [B]], ["openCalendar", [B]], ["openSetDate", [B]],
    ["openAssign", [actor]], ["openAssignments", []],
  ];
  for (const [fn, args] of open) {
    ok(typeof api.apps[fn] === "function", `api.apps.${fn} missing`);
    await api.apps[fn](...args);
  }
  await sleep(100);
});

await test("no hook handler threw", async () => {
  eq(Hooks.errors.map(e => `${e.name}: ${e.err?.message}`), []);
});

export default results;
export { hookLog };
