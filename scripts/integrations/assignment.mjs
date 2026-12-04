/**
 * Actor / scene clock assignment.
 *  - assignClock(): the single write path for actor and scene clock flags (rebases effect durations)
 *  - Token forcing: tokens placed on an enforcing scene move their actor onto the scene's clock
 *  - Robustness: flag changes made elsewhere (scene config form, macros) get the same after-effects
 *  - UI: actor sheet header button + live clock chip, directory context menus + dots, SceneConfig fields
 */
import { MODULE_ID, FLAGS, SETTINGS } from "../constants.mjs";
import { rebaseActorEffects } from "./effects.mjs";

const FLAG_ROOT = `flags.${MODULE_ID}`;
const ENFORCE_VALUES = ["default", "enabled", "disabled"];

const loc = key => game.i18n.localize(key);
const fmt = (key, data) => game.i18n.format(key, data);

/** HTML-escape user-provided text */
export function escapeHtml(value) {
  const str = String(value ?? "");
  if (typeof foundry.utils.escapeHTML === "function") return foundry.utils.escapeHTML(str);
  return str.replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
}

/** null/""/undefined → null */
const normId = v => (v === undefined || v === null || v === "") ? null : String(v);
/** anything but enabled/disabled → "default" */
const normTri = v => (v === "enabled" || v === "disabled") ? v : "default";

/** Serialize forcing work so several tokens of the same actor created at once don't race */
let queue = Promise.resolve();
function enqueue(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(err => console.error(`${MODULE_ID} | assignment`, err));
  return run;
}

/** Accept Token placeables, TokenDocuments, synthetic/world actors and scenes. Returns Actor|Scene|null. */
export function normalizeTarget(doc) {
  const d = doc?.document ?? doc;
  if (!d) return null;
  if (d.documentName === "Token") return d.actor ?? null;
  if (d.documentName === "Actor" || d.documentName === "Scene") return d;
  return null;
}

/* -------------------------------------------- */
/*  Public write path                           */
/* -------------------------------------------- */

/**
 * Assign a clock to actors/tokens/scenes (GM only).
 * @param {object} api
 * @param {Actor|TokenDocument|Token|Scene|Array} doc
 * @param {string|null} clockId          null/"" = default clock
 * @param {object} [options]
 * @param {boolean} [options.rebase=true]       keep remaining effect durations
 * @param {boolean} [options.members=false]     party actors: also assign members
 * @param {string} [options.enforce]            scenes: "default"|"enabled"|"disabled"
 * @param {string} [options.darknessSync]       scenes: "default"|"enabled"|"disabled"
 * @param {boolean} [options.notify=true]       show notifications for moved actors
 */
export async function assignClock(api, doc, clockId, options = {}) {
  if (!game.user.isGM) throw new Error(loc("MULTICLOCK.Error.GMOnly"));
  const id = normId(clockId);
  if (id && !api.store.has(id)) throw new Error(fmt("MULTICLOCK.Assign.Error.UnknownClock", { id }));

  if (Array.isArray(doc) || doc instanceof Set) {
    for (const d of doc) await assignClock(api, d, id, options);
    return;
  }
  const target = normalizeTarget(doc);
  if (!target) {
    if ((doc?.document ?? doc)?.documentName === "Token") return; // token without actor: nothing to do
    throw new Error(loc("MULTICLOCK.Assign.Error.Unsupported"));
  }
  if (target.documentName === "Scene") return assignScene(api, target, id, options);
  return assignActor(api, target, id, options);
}

async function assignActor(api, actor, newId, options = {}) {
  const { rebase = true } = options;
  const oldRaw = normId(actor.getFlag(MODULE_ID, FLAGS.CLOCK));
  const oldResolved = api.resolver.forActor(actor);

  if (oldRaw !== newId) {
    // "" means "default" (also overrides a base actor's flag on a synthetic token actor)
    await actor.update({ [`${FLAG_ROOT}.${FLAGS.CLOCK}`]: newId ?? "" }, { [MODULE_ID]: { assigned: true } });
    const newResolved = api.resolver.forActor(actor);
    if (rebase !== false && oldResolved !== newResolved) await rebaseActorEffects(actor, oldResolved, newResolved, api);
    Hooks.callAll(api.HOOKS.ASSIGNMENT_CHANGED, actor, newId, oldRaw);
  }

  if (actor.type === "party" && options.members) {
    const members = Array.from(actor.members ?? []).filter(m => m && m !== actor);
    for (const member of members) await assignActor(api, member, newId, { ...options, members: false });
  }
}

async function assignScene(api, scene, newId, options = {}) {
  const { rebase = true, notify = true } = options;
  const oldRaw = normId(scene.getFlag(MODULE_ID, FLAGS.CLOCK));
  const before = captureTokens(api, scene);

  const update = {};
  if (oldRaw !== newId) update[`${FLAG_ROOT}.${FLAGS.CLOCK}`] = newId ?? "";
  for (const [opt, key] of [["enforce", FLAGS.ENFORCE], ["darknessSync", FLAGS.DARKNESS]]) {
    if (!ENFORCE_VALUES.includes(options[opt])) continue;
    if (normTri(scene.getFlag(MODULE_ID, key)) !== options[opt]) update[`${FLAG_ROOT}.${key}`] = options[opt];
  }
  if (foundry.utils.isEmpty(update)) return;

  await scene.update(update, { [MODULE_ID]: { assigned: true } });
  await applySceneChange(api, scene, before, { rebase, notify });
  if (oldRaw !== newId || (`${FLAG_ROOT}.${FLAGS.ENFORCE}` in update)) {
    Hooks.callAll(api.HOOKS.ASSIGNMENT_CHANGED, scene, newId, oldRaw);
  }
}

/** Map of tokenId → resolved clock of the token's actor */
function captureTokens(api, scene) {
  const out = {};
  for (const token of scene.tokens ?? []) {
    if (token.actor) out[token.id] = api.resolver.forActor(token.actor);
  }
  return out;
}

/**
 * After a scene's clock/enforce flags changed: rebase unlinked token actors whose clock changed,
 * move linked actors onto the scene clock when the scene now enforces it.
 * @param {Record<string,string>} before  tokenId → resolved clock before the change
 */
async function applySceneChange(api, scene, before, { rebase = true, notify = true } = {}) {
  const sceneClock = api.resolver.explicitSceneClock(scene);
  const enforces = api.resolver.sceneEnforces(scene);
  const handled = new Set();
  const moved = [];
  for (const token of scene.tokens ?? []) {
    const actor = token.actor;
    if (!actor) continue;
    if (token.actorLink) {
      if (!enforces || !sceneClock || handled.has(actor.id)) continue;
      handled.add(actor.id);
      if (api.resolver.forActor(actor) === sceneClock) continue;
      await assignActor(api, actor, sceneClock, { rebase });
      moved.push(actor);
    } else if (rebase !== false) {
      const old = before?.[token.id];
      const now = api.resolver.forActor(actor);
      if (old && old !== now) await rebaseActorEffects(actor, old, now, api);
    }
  }
  if (notify && moved.length) {
    ui.notifications.info(fmt("MULTICLOCK.Assign.Notify.SceneMoved", {
      count: moved.length, scene: scene.name, clock: api.store.get(sceneClock)?.name ?? "",
    }));
  }
}

/* -------------------------------------------- */
/*  Install                                     */
/* -------------------------------------------- */

export function installAssignment(api) {
  api.assign = (doc, clockId, options) => assignClock(api, doc, clockId, options);
  installTokenForcing(api);
  installFlagWatchers(api);
  installSheetUi(api);
  installDirectories(api);
  installSceneConfig(api);
}

/* -------------------------------------------- */
/*  Token forcing                               */
/* -------------------------------------------- */

function hasTimedEffects(actor) {
  for (const item of actor.items ?? []) {
    const sys = item._source?.system;
    if (Number.isFinite(sys?.start?.value) && sys?.duration && sys.duration.unit !== "unlimited") return true;
  }
  for (const effect of actor.effects ?? []) {
    const src = effect._source ?? {};
    if (Number.isFinite(src.start?.time) || Number.isFinite(src.duration?.startTime)) return true;
  }
  return false;
}

function installTokenForcing(api) {
  Hooks.on("createToken", (tokenDoc) => {
    if (!game.user.isActiveGM || !api.store.ready) return;
    enqueue(() => forceToken(api, tokenDoc));
  });
}

async function forceToken(api, tokenDoc) {
  const scene = tokenDoc.parent;
  const actor = tokenDoc.actor;
  if (!scene || !actor) return;

  if (tokenDoc.actorLink) {
    if (!api.resolver.sceneEnforces(scene)) return;
    const sceneClock = api.resolver.explicitSceneClock(scene);
    if (!sceneClock || api.resolver.forActor(actor) === sceneClock) return;
    const conflicts = game.scenes.filter(s => s !== scene
      && api.resolver.sceneEnforces(s)
      && api.resolver.explicitSceneClock(s) !== sceneClock
      && s.tokens.some(t => t.actorLink && t.actorId === actor.id));
    await assignActor(api, actor, sceneClock, { rebase: true });
    const data = { actor: actor.name, scene: scene.name, clock: api.store.get(sceneClock)?.name ?? "" };
    if (conflicts.length) {
      ui.notifications.warn(fmt("MULTICLOCK.Assign.Notify.MovedConflict", { ...data, scenes: conflicts.map(s => s.name).join(", ") }));
    } else {
      ui.notifications.info(fmt("MULTICLOCK.Assign.Notify.Moved", data));
    }
    return;
  }

  // Unlinked: the token actor's effects were stamped in the base actor's clock time
  const base = tokenDoc.baseActor ?? game.actors.get(tokenDoc.actorId);
  if (!base) return;
  // A pasted/duplicated token carries the clock its stamps are already in (flag set by rebaseActorEffects)
  const stamped = tokenDoc.getFlag(MODULE_ID, "stampClock");
  const from = api.store.has(stamped) ? stamped : api.resolver.forActor(base);
  const to = api.resolver.forActor(actor);
  if (!from || !to || from === to || !hasTimedEffects(actor)) return;
  await rebaseActorEffects(actor, from, to, api);
}

/* -------------------------------------------- */
/*  Flag changes made outside assignClock       */
/* -------------------------------------------- */

/**
 * Detect a change of flags[MODULE_ID][key] in update data (nested or flattened, incl. "-=" deletions).
 * @returns {{old: *, value: *}|null}  normalized values, or null when unchanged / untouched
 */
function flagChange(doc, changes, key, norm) {
  const flat = foundry.utils.flattenObject(changes ?? {});
  const path = `${FLAG_ROOT}.${key}`;
  let found = false;
  let value;
  for (const [k, v] of Object.entries(flat)) {
    if (k === `flags.-=${MODULE_ID}` || (k === FLAG_ROOT && (v == null || typeof v === "object"))) { found = true; value = null; }
    else if (k === path) { found = true; value = (v !== null && typeof v === "object") ? null : v; } // deletion operator objects
    else if (k.startsWith(`${path}.`) || k === `${FLAG_ROOT}.-=${key}`) { found = true; value = null; }
  }
  if (!found) return null;
  const old = norm(doc.getFlag(MODULE_ID, key));
  const next = norm(value);
  return old === next ? null : { old, value: next };
}

/** Does update data touch any of this module's flags? */
export function touchesModuleFlags(changes) {
  return Object.keys(foundry.utils.flattenObject(changes ?? {}))
    .some(k => k.startsWith(FLAG_ROOT) || k === `flags.-=${MODULE_ID}`);
}

function stash(options, key, data) {
  options[MODULE_ID] ??= {};
  options[MODULE_ID].before ??= {};
  options[MODULE_ID].before[key] = data;
}

function installFlagWatchers(api) {
  Hooks.on("preUpdateScene", (scene, changes, options) => {
    if (!game.user.isGM || options?.[MODULE_ID]?.assigned) return;
    const clock = flagChange(scene, changes, FLAGS.CLOCK, normId);
    const enforce = flagChange(scene, changes, FLAGS.ENFORCE, normTri);
    if (!clock && !enforce) return;
    stash(options, scene.id, {
      raw: normId(scene.getFlag(MODULE_ID, FLAGS.CLOCK)),
      tokens: captureTokens(api, scene),
    });
  });

  Hooks.on("updateScene", async (scene, changes, options, userId) => {
    const before = options?.[MODULE_ID]?.before?.[scene.id];
    if (!before || userId !== game.user.id || !game.user.isGM) return;
    try {
      await applySceneChange(api, scene, before.tokens, {});
      Hooks.callAll(api.HOOKS.ASSIGNMENT_CHANGED, scene, normId(scene.getFlag(MODULE_ID, FLAGS.CLOCK)), before.raw);
    } catch (err) {
      console.error(`${MODULE_ID} | scene clock change`, err);
    }
  });

  Hooks.on("preUpdateActor", (actor, changes, options) => {
    if (!game.user.isGM || options?.[MODULE_ID]?.assigned) return;
    if (!flagChange(actor, changes, FLAGS.CLOCK, normId)) return;
    stash(options, actor.uuid, {
      raw: normId(actor.getFlag(MODULE_ID, FLAGS.CLOCK)),
      resolved: api.resolver.forActor(actor),
    });
  });

  Hooks.on("updateActor", async (actor, changes, options, userId) => {
    const before = options?.[MODULE_ID]?.before?.[actor.uuid];
    if (!before || userId !== game.user.id || !game.user.isGM) return;
    try {
      const now = api.resolver.forActor(actor);
      if (before.resolved && now && before.resolved !== now) await rebaseActorEffects(actor, before.resolved, now, api);
      Hooks.callAll(api.HOOKS.ASSIGNMENT_CHANGED, actor, normId(actor.getFlag(MODULE_ID, FLAGS.CLOCK)), before.raw);
    } catch (err) {
      console.error(`${MODULE_ID} | actor clock change`, err);
    }
  });
}

/* -------------------------------------------- */
/*  Actor sheets: header button + clock chip    */
/* -------------------------------------------- */

const isActor = doc => doc?.documentName === "Actor";

/** Is this AppV2 the actor's own sheet (not an ownership/config dialog for it)? */
function isActorSheetV2(app) {
  if (!isActor(app?.document)) return false;
  const ActorSheetV2 = foundry.applications.sheets?.ActorSheetV2;
  if (ActorSheetV2 && app instanceof ActorSheetV2) return true;
  try { return app.document.sheet === app; } catch { return false; }
}

function openAssign(api, doc) {
  if (!doc) return;
  if (typeof api.apps.openAssign === "function") api.apps.openAssign(doc);
}

/** Why an actor is on its clock: {key, data} for MULTICLOCK.Assign.Reason.* */
export function actorClockReason(api, actor) {
  const scene = actor?.isToken ? actor.token?.parent : null;
  const sceneClock = scene ? api.resolver.explicitSceneClock(scene) : null;
  if (sceneClock && api.resolver.sceneEnforces(scene)) return { key: "ForcedByScene", data: { scene: scene.name } };
  const raw = normId(actor?.getFlag?.(MODULE_ID, FLAGS.CLOCK));
  if (api.resolver.explicitActorClock(actor)) return { key: "Assigned", data: {} };
  if (raw && raw !== "") return { key: "Missing", data: {} };
  if (sceneClock) return { key: "FromScene", data: { scene: scene.name } };
  return { key: "Default", data: {} };
}

function chipVisibleFor(api, actor, clockId) {
  if (!actor || !actor.isOwner) return false;
  if (api.store.size < 2) return false;
  const clock = api.store.get(clockId);
  if (!clock) return false;
  return game.user.isGM || !clock.hidden;
}

/** Fill a chip element for an actor (creates children). Returns false if it should not be shown. */
function fillChip(api, chip, actor) {
  const clockId = api.resolver.forActor(actor);
  if (!chipVisibleFor(api, actor, clockId)) return false;
  const snap = api.store.snapshot(clockId);
  if (!snap) return false;
  chip.dataset.clockId = clockId;
  chip.dataset.actorUuid = actor.uuid;
  chip.style.setProperty("--mc-color", snap.color);
  const dot = document.createElement("span");
  dot.className = "mc-chip-dot";
  const name = document.createElement("span");
  name.className = "mc-chip-name";
  name.textContent = snap.name;
  const when = document.createElement("span");
  when.className = "mc-chip-when";
  when.textContent = `${snap.shortDate} ${snap.clockShort}`.trim();
  chip.replaceChildren(dot, name, when);
  const reason = actorClockReason(api, actor);
  const tooltip = [
    fmt("MULTICLOCK.Assign.ChipTooltip", { clock: snap.name, date: snap.date, time: snap.clockShort }),
    fmt(`MULTICLOCK.Assign.Reason.${reason.key}`, reason.data),
  ];
  if (game.user.isGM) tooltip.push(loc("MULTICLOCK.Assign.ChipClickGM"));
  else if (typeof api.apps.openCalendar === "function") tooltip.push(loc("MULTICLOCK.Assign.ChipClick"));
  chip.dataset.tooltipHtml = tooltip.map(escapeHtml).join("<br>");
  chip.setAttribute("aria-label", `${snap.name}: ${snap.date}, ${snap.clockShort}`);
  return true;
}

function buildChip(api, actor) {
  const chip = document.createElement("a");
  chip.className = "mc-sheet-chip";
  chip.dataset.tooltipDirection = "DOWN";
  if (!fillChip(api, chip, actor)) return null;
  chip.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    const current = fromUuidSync(chip.dataset.actorUuid);
    if (game.user.isGM) openAssign(api, current);
    else api.apps.openCalendar?.(chip.dataset.clockId);
  });
  // Don't start a window drag from the chip
  chip.addEventListener("pointerdown", event => event.stopPropagation());
  return chip;
}

/** Insert (or replace) the chip in a window header element */
function decorateSheetHeader(api, root, actor) {
  if (!root || !actor) return;
  const header = root.querySelector(":scope > .window-header") ?? root.querySelector(".window-header");
  if (!header) return;
  header.querySelectorAll(".mc-sheet-chip").forEach(el => el.remove());
  const chip = buildChip(api, actor);
  if (!chip) return;
  const title = header.querySelector(".window-title");
  if (title) title.after(chip);
  else header.prepend(chip);
}

/** Update every chip currently in the DOM (no sheet re-render) */
function refreshChips(api) {
  for (const chip of document.querySelectorAll(".mc-sheet-chip[data-actor-uuid]")) {
    let actor = null;
    try { actor = fromUuidSync(chip.dataset.actorUuid); } catch { actor = null; }
    if (!actor || !fillChip(api, chip, actor)) chip.remove();
  }
}

function installSheetUi(api) {
  // AppV1 (PF2e character/NPC/party/familiar/... sheets)
  Hooks.on("getActorSheetHeaderButtons", (sheet, buttons) => {
    if (!game.user.isGM || !Array.isArray(buttons)) return;
    if (buttons.some(b => b?.class === "multiclock-assign")) return;
    buttons.unshift({
      label: "MULTICLOCK.Assign.HeaderButton",
      class: "multiclock-assign",
      icon: "fa-solid fa-clock",
      onclick: () => openAssign(api, sheet.actor ?? sheet.document),
    });
  });

  // AppV2 actor sheets
  Hooks.on("getHeaderControlsApplicationV2", (app, controls) => {
    if (!game.user.isGM || !Array.isArray(controls) || !isActorSheetV2(app)) return;
    if (controls.some(c => c?.action === "multiclockAssign")) return;
    const handler = () => openAssign(api, app.document);
    // Fallback in case header controls are dispatched through the actions table only
    if (app.options?.actions && !app.options.actions.multiclockAssign) app.options.actions.multiclockAssign = handler;
    controls.push({
      icon: "fa-solid fa-clock",
      label: "MULTICLOCK.Assign.Title",
      action: "multiclockAssign",
      onClick: handler,
      visible: game.user.isGM,
    });
  });

  // Chips
  Hooks.on("renderActorSheet", (app) => {
    if (!api.store.ready) return;
    const el = app.element;
    const root = el instanceof HTMLElement ? el : el?.[0];
    decorateSheetHeader(api, root, app.actor ?? app.document);
  });
  Hooks.on("renderApplicationV2", (app, element) => {
    if (!api.store.ready || !isActorSheetV2(app)) return;
    decorateSheetHeader(api, app.element ?? element, app.document);
  });

  const refresh = foundry.utils.debounce(() => refreshChips(api), 50);
  Hooks.on(api.HOOKS.TIME_CHANGED, refresh);
  Hooks.on(api.HOOKS.CLOCKS_CHANGED, refresh);
  for (const hook of ["updateActor", "updateScene", "updateToken"]) {
    Hooks.on(hook, (doc, changes) => { if (touchesModuleFlags(changes)) refresh(); });
  }
  Hooks.on("updateSetting", setting => {
    if (setting?.key === `${MODULE_ID}.${SETTINGS.SCENE_ENFORCE_DEFAULT}`) refresh();
  });

  Hooks.on(api.HOOKS.ASSIGNMENT_CHANGED, (doc) => {
    refresh();
    if (!isActor(doc)) return;
    const actors = [doc];
    if (doc.type === "party") actors.push(...Array.from(doc.members ?? []));
    for (const actor of actors) {
      for (const app of Object.values(actor?.apps ?? {})) {
        if (app?.rendered) app.render(false);
      }
    }
  });
}

/* -------------------------------------------- */
/*  Directories                                 */
/* -------------------------------------------- */

function contextEntry(api, collectionName) {
  const getDoc = li => {
    const el = li instanceof HTMLElement ? li : li?.[0];
    const id = el?.dataset?.entryId ?? el?.dataset?.documentId;
    return id ? game[collectionName]?.get(id) ?? null : null;
  };
  const entry = {
    label: "MULTICLOCK.Assign.Menu",
    icon: "fa-solid fa-clock",
    visible: li => game.user.isGM && !!getDoc(li),
    onClick: (_event, li) => openAssign(api, getDoc(li)),
  };
  if ((game.release?.generation ?? 14) < 14) {
    Object.assign(entry, {
      name: entry.label,
      icon: '<i class="fa-solid fa-clock"></i>',
      condition: entry.visible,
      callback: li => entry.onClick(null, li),
    });
  }
  return entry;
}

function decorateDirectory(api, root, collection, explicitFn) {
  if (!root || !game.user.isGM || !api.store.ready) return;
  root.querySelectorAll(".mc-dir-dot").forEach(el => el.remove());
  const defaultId = api.store.defaultId;
  for (const li of root.querySelectorAll(".directory-item[data-entry-id], .directory-item[data-document-id]")) {
    const doc = collection?.get(li.dataset.entryId ?? li.dataset.documentId);
    if (!doc) continue;
    const id = explicitFn(doc);
    if (!id || id === defaultId) continue;
    const clock = api.store.get(id);
    if (!clock) continue;
    const dot = document.createElement("span");
    dot.className = "mc-dir-dot";
    dot.style.setProperty("--mc-color", clock.color);
    dot.dataset.tooltipText = fmt("MULTICLOCK.Assign.DirectoryTooltip", { clock: clock.name });
    dot.setAttribute("aria-label", dot.dataset.tooltipText);
    const host = li.querySelector(":scope > .entry-name, :scope > .document-name, :scope > header .entry-name, .entry-name")
      ?? li;
    host.append(dot);
  }
}

function installDirectories(api) {
  Hooks.on("getActorContextOptions", (_app, items) => {
    if (Array.isArray(items)) items.push(contextEntry(api, "actors"));
  });
  Hooks.on("getSceneContextOptions", (_app, items) => {
    if (Array.isArray(items)) items.push(contextEntry(api, "scenes"));
  });

  const decorateActors = root => decorateDirectory(api, root, game.actors, a => api.resolver.explicitActorClock(a));
  const decorateScenes = root => decorateDirectory(api, root, game.scenes, s => api.resolver.explicitSceneClock(s));
  const asElement = el => (el instanceof HTMLElement ? el : el?.[0]);

  Hooks.on("renderActorDirectory", (app, element) => decorateActors(asElement(element) ?? asElement(app.element)));
  Hooks.on("renderSceneDirectory", (app, element) => decorateScenes(asElement(element) ?? asElement(app.element)));

  // Re-decorate in place instead of re-rendering whole directories (clocksChanged also fires on time ticks)
  const redecorate = foundry.utils.debounce(() => {
    if (!game.user.isGM) return;
    if (ui.actors?.rendered) decorateActors(asElement(ui.actors.element));
    if (ui.scenes?.rendered) decorateScenes(asElement(ui.scenes.element));
  }, 100);
  Hooks.on(api.HOOKS.CLOCKS_CHANGED, redecorate);
  Hooks.on(api.HOOKS.ASSIGNMENT_CHANGED, redecorate);
}

/* -------------------------------------------- */
/*  Scene configuration                         */
/* -------------------------------------------- */

function triOptions(current, worldDefault) {
  const def = fmt("MULTICLOCK.Assign.Option.Default", {
    value: loc(worldDefault ? "MULTICLOCK.Assign.Option.Enabled" : "MULTICLOCK.Assign.Option.Disabled"),
  });
  return [
    ["default", def],
    ["enabled", loc("MULTICLOCK.Assign.Option.Enabled")],
    ["disabled", loc("MULTICLOCK.Assign.Option.Disabled")],
  ].map(([value, label]) => `<option value="${value}"${value === current ? " selected" : ""}>${escapeHtml(label)}</option>`).join("");
}

function installSceneConfig(api) {
  Hooks.on("renderSceneConfig", (app, element) => {
    if (!game.user.isGM) return;
    const root = element instanceof HTMLElement ? element : (element?.[0] ?? app.element);
    const scene = app.document;
    if (!root || scene?.documentName !== "Scene") return;
    const tab = root.querySelector('.tab[data-tab="basics"]') ?? root.querySelector(".tab");
    if (!tab || tab.querySelector(".mc-scene-config")) return;

    const current = api.resolver.explicitSceneClock(scene) ?? "";
    const defaultName = api.store.defaultClock?.name ?? "—";
    const clockOptions = [`<option value="">${escapeHtml(fmt("MULTICLOCK.Assign.DefaultOption", { name: defaultName }))}</option>`]
      .concat(api.store.clocks.map(c =>
        `<option value="${escapeHtml(c.id)}"${c.id === current ? " selected" : ""}>${escapeHtml(c.name)}</option>`))
      .join("");
    const enforce = normTri(scene.getFlag(MODULE_ID, FLAGS.ENFORCE));
    const darkness = normTri(scene.getFlag(MODULE_ID, FLAGS.DARKNESS));
    const enforceDefault = !!game.settings.get(MODULE_ID, SETTINGS.SCENE_ENFORCE_DEFAULT);
    const darknessDefault = !!game.settings.get(MODULE_ID, SETTINGS.DARKNESS_SYNC_DEFAULT);

    const fieldset = document.createElement("fieldset");
    fieldset.className = "mc-scene-config";
    fieldset.innerHTML = `
      <legend><i class="fa-solid fa-clock"></i> ${escapeHtml(loc("MULTICLOCK.SceneConfig.Legend"))}</legend>
      <div class="form-group">
        <label>${escapeHtml(loc("MULTICLOCK.SceneConfig.Clock"))}</label>
        <div class="form-fields"><select name="${FLAG_ROOT}.${FLAGS.CLOCK}">${clockOptions}</select></div>
        <p class="hint">${escapeHtml(loc("MULTICLOCK.SceneConfig.ClockHint"))}</p>
      </div>
      <div class="form-group">
        <label>${escapeHtml(loc("MULTICLOCK.SceneConfig.Enforce"))}</label>
        <div class="form-fields"><select name="${FLAG_ROOT}.${FLAGS.ENFORCE}">${triOptions(enforce, enforceDefault)}</select></div>
        <p class="hint">${escapeHtml(loc("MULTICLOCK.SceneConfig.EnforceHint"))}</p>
      </div>
      <div class="form-group">
        <label>${escapeHtml(loc("MULTICLOCK.SceneConfig.Darkness"))}</label>
        <div class="form-fields"><select name="${FLAG_ROOT}.${FLAGS.DARKNESS}">${triOptions(darkness, darknessDefault)}</select></div>
        <p class="hint">${escapeHtml(loc("MULTICLOCK.SceneConfig.DarknessHint"))}</p>
      </div>`;
    tab.append(fieldset);
  });
}
