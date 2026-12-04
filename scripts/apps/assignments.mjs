/**
 * Assignments overview (GM): which actors and scenes use which clock, with inline and bulk changes.
 */
import { MODULE_ID, FLAGS, SETTINGS, TEMPLATES } from "../constants.mjs";
import { actorClockReason, touchesModuleFlags } from "../integrations/assignment.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

const loc = key => game.i18n.localize(key);
const fmt = (key, data) => game.i18n.format(key, data);
const normTri = v => (v === "enabled" || v === "disabled") ? v : "default";

/** Actor type groups offered by the type filter */
const TYPE_GROUPS = ["character", "npc", "party", "familiar"];
const typeGroup = type => (TYPE_GROUPS.includes(type) ? type : "other");

const FALLBACK_IMG = "icons/svg/mystery-man.svg";
const SCENE_IMG = "icons/svg/village.svg";

export class AssignmentsApp extends HandlebarsApplicationMixin(ApplicationV2) {
  constructor({ api, ...options } = {}) {
    super(options);
    this.api = api ?? game.modules.get(MODULE_ID).api;
  }

  static DEFAULT_OPTIONS = {
    id: "multiclock-assignments",
    classes: ["multiclock", "mc-assignments"],
    window: { title: "MULTICLOCK.Assignments.Title", icon: "fa-solid fa-people-arrows", resizable: true },
    position: { width: 780, height: 620 },
    actions: {
      switchTab: AssignmentsApp.#onSwitchTab,
      bulkApply: AssignmentsApp.#onBulkApply,
      openDialog: AssignmentsApp.#onOpenDialog,
      openSheet: AssignmentsApp.#onOpenSheet,
      openManager: AssignmentsApp.#onOpenManager,
      clearFilters: AssignmentsApp.#onClearFilters,
    },
  };

  static PARTS = {
    body: {
      template: `${TEMPLATES}/assignment/assignments.hbs`,
      scrollable: [".mc-asg-pane[data-pane='actors'] .mc-asg-scroll", ".mc-asg-pane[data-pane='scenes'] .mc-asg-scroll"],
    },
  };

  /** Active tab: "actors" | "scenes" */
  #tab = "actors";

  /** Filter state, kept across re-renders */
  #filters = {
    actors: { search: "", type: "all", assigned: false },
    scenes: { search: "", assigned: false },
  };

  /** Checked row ids per tab */
  #selected = { actors: new Set(), scenes: new Set() };

  /** Shared options for writes */
  #opts = { rebase: true, members: true };

  #busy = false;
  #hookIds = [];
  #clockSignature = "";

  /* -------------------------------------------- */
  /*  Context                                     */
  /* -------------------------------------------- */

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const api = this.api;
    const clocks = api.store.clocks;
    this.#clockSignature = this.#signature();

    const defaultName = api.store.defaultClock?.name ?? "—";
    const clockOptions = [
      { value: "", label: fmt("MULTICLOCK.Assign.DefaultOption", { name: defaultName }) },
      ...clocks.map(c => ({ value: c.id, label: c.name })),
    ];
    const triOptions = worldDefault => [
      { value: "default", label: fmt("MULTICLOCK.Assign.Option.Default", { value: loc(worldDefault ? "MULTICLOCK.Assign.Option.Enabled" : "MULTICLOCK.Assign.Option.Disabled") }) },
      { value: "enabled", label: loc("MULTICLOCK.Assign.Option.Enabled") },
      { value: "disabled", label: loc("MULTICLOCK.Assign.Option.Disabled") },
    ];

    const actors = this.#actorRows();
    const scenes = this.#sceneRows();

    // Drop selections of documents that no longer exist
    for (const [tab, rows] of [["actors", actors], ["scenes", scenes]]) {
      const ids = new Set(rows.map(r => r.id));
      for (const id of this.#selected[tab]) if (!ids.has(id)) this.#selected[tab].delete(id);
    }

    const typeCounts = { all: actors.length, character: 0, npc: 0, party: 0, familiar: 0, other: 0 };
    for (const row of actors) typeCounts[row.typeGroup] += 1;
    const typeOptions = ["all", ...TYPE_GROUPS, "other"].map(value => ({
      value,
      label: `${loc(`MULTICLOCK.Assignments.Type.${value}`)} (${typeCounts[value]})`,
    }));

    return Object.assign(context, {
      tab: this.#tab,
      isActors: this.#tab === "actors",
      isScenes: this.#tab === "scenes",
      hasClocks: clocks.length > 0,
      canOpenManager: typeof api.apps.openManager === "function",
      clockOptions,
      enforceOptions: triOptions(!!game.settings.get(MODULE_ID, SETTINGS.SCENE_ENFORCE_DEFAULT)),
      darknessOptions: triOptions(!!game.settings.get(MODULE_ID, SETTINGS.DARKNESS_SYNC_DEFAULT)),
      typeOptions,
      filters: this.#filters,
      opts: this.#opts,
      actors,
      scenes,
      actorCount: actors.length,
      sceneCount: scenes.length,
      assignedActors: actors.filter(r => r.explicitId).length,
      assignedScenes: scenes.filter(r => r.explicitId).length,
      legend: clocks.map(c => ({
        name: c.name,
        color: c.color,
        isDefault: c.id === api.store.defaultId,
        actors: actors.filter(r => r.effectiveId === c.id).length,
        scenes: scenes.filter(r => r.effectiveId === c.id).length,
      })),
    });
  }

  /** Clock definitions that matter for this window (time ticks don't) */
  #signature() {
    const api = this.api;
    return JSON.stringify([api.store.defaultId, api.store.clocks.map(c => [c.id, c.name, c.color])]);
  }

  #clockChip(id) {
    const clock = this.api.store.get(id);
    return { id, name: clock?.name ?? "—", color: clock?.color ?? "" };
  }

  #actorRows() {
    const api = this.api;
    const rows = [];
    for (const actor of game.actors ?? []) {
      const explicitId = api.resolver.explicitActorClock(actor) ?? "";
      const raw = actor.getFlag(MODULE_ID, FLAGS.CLOCK);
      const effectiveId = api.resolver.forActor(actor);
      const reason = actorClockReason(api, actor);
      const typeKey = CONFIG.Actor?.typeLabels?.[actor.type];
      const isParty = actor.type === "party";
      rows.push({
        id: actor.id,
        uuid: actor.uuid,
        name: actor.name,
        search: (actor.name ?? "").toLocaleLowerCase(),
        img: actor.img || FALLBACK_IMG,
        typeGroup: typeGroup(actor.type),
        typeLabel: typeKey ? loc(typeKey) : (actor.type ?? ""),
        isParty,
        members: isParty ? fmt("MULTICLOCK.Assign.MemberCount", { count: Array.from(actor.members ?? []).length }) : null,
        explicitId,
        missing: !explicitId && !!raw,
        effectiveId,
        effective: this.#clockChip(effectiveId),
        reason: fmt(`MULTICLOCK.Assign.Reason.${reason.key}`, reason.data),
        selected: this.#selected.actors.has(actor.id),
      });
    }
    return rows.sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang));
  }

  #sceneRows() {
    const api = this.api;
    const viewers = new Map();
    for (const user of game.users ?? []) {
      if (!user.active || !user.viewedScene) continue;
      if (!viewers.has(user.viewedScene)) viewers.set(user.viewedScene, []);
      viewers.get(user.viewedScene).push(user.name);
    }
    const rows = [];
    for (const scene of game.scenes ?? []) {
      const explicitId = api.resolver.explicitSceneClock(scene) ?? "";
      const raw = scene.getFlag(MODULE_ID, FLAGS.CLOCK);
      const effectiveId = api.resolver.forScene(scene);
      const sceneViewers = viewers.get(scene.id) ?? [];
      const enforcing = api.resolver.sceneEnforces(scene);
      const reasonKey = explicitId ? "Assigned" : (raw ? "Missing" : "Default");
      rows.push({
        id: scene.id,
        uuid: scene.uuid,
        name: scene.navName || scene.name,
        search: `${scene.name ?? ""} ${scene.navName ?? ""}`.toLocaleLowerCase(),
        img: scene.thumb || SCENE_IMG,
        explicitId,
        missing: !explicitId && !!raw,
        enforce: normTri(scene.getFlag(MODULE_ID, FLAGS.ENFORCE)),
        darkness: normTri(scene.getFlag(MODULE_ID, FLAGS.DARKNESS)),
        enforcing,
        effectiveId,
        effective: this.#clockChip(effectiveId),
        reason: loc(`MULTICLOCK.Assign.Reason.${reasonKey}`) + (enforcing ? ` · ${loc("MULTICLOCK.Assign.Enforcing")}` : ""),
        active: !!scene.active,
        viewed: sceneViewers.length > 0,
        viewersHint: sceneViewers.length ? fmt("MULTICLOCK.Assignments.ViewedBy", { names: sceneViewers.join(", ") }) : "",
        selected: this.#selected.scenes.has(scene.id),
      });
    }
    return rows.sort((a, b) => (Number(b.active) - Number(a.active)) || a.name.localeCompare(b.name, game.i18n.lang));
  }

  /* -------------------------------------------- */
  /*  Rendering                                   */
  /* -------------------------------------------- */

  async _onFirstRender(context, options) {
    await super._onFirstRender(context, options);
    const el = this.element;
    el.addEventListener("change", event => this.#onChange(event));
    el.addEventListener("input", event => {
      if (event.target.matches?.("input[data-filter='search']")) this.#onFilterInput(event.target);
    });
    this.#installHooks();
  }

  async _onRender(context, options) {
    await super._onRender(context, options);
    this.#applyFilters();
    this.#toggleBusy(this.#busy);
  }

  async _onClose(options) {
    await super._onClose(options);
    for (const [hook, id] of this.#hookIds) Hooks.off(hook, id);
    this.#hookIds = [];
  }

  #installHooks() {
    if (this.#hookIds.length) return;
    const api = this.api;
    const refresh = foundry.utils.debounce(() => { if (this.rendered) this.render(); }, 150);
    const on = (hook, fn) => this.#hookIds.push([hook, Hooks.on(hook, fn)]);

    on(api.HOOKS.ASSIGNMENT_CHANGED, refresh);
    on(api.HOOKS.CLOCKS_CHANGED, () => {
      // clocksChanged also fires on time ticks of unlinked clocks: only re-render when it matters here
      if (this.#signature() !== this.#clockSignature) refresh();
    });
    const docKeys = ["name", "img", "thumb", "navName", "active", "type", "ownership"];
    const relevant = changes => touchesModuleFlags(changes) || docKeys.some(k => k in (changes ?? {}))
      || ("system" in (changes ?? {}) && foundry.utils.hasProperty(changes, "system.details.members"));
    on("updateActor", (actor, changes) => { if (!actor.isToken && relevant(changes)) refresh(); });
    on("updateScene", (_scene, changes) => { if (relevant(changes)) refresh(); });
    for (const hook of ["createActor", "deleteActor", "createScene", "deleteScene"]) on(hook, refresh);
    on("updateUser", (_user, changes) => { if ("viewedScene" in (changes ?? {})) refresh(); });
    on("userConnected", refresh);
    on("updateSetting", setting => {
      const keys = [SETTINGS.SCENE_ENFORCE_DEFAULT, SETTINGS.DARKNESS_SYNC_DEFAULT, SETTINGS.DEFAULT_CLOCK].map(k => `${MODULE_ID}.${k}`);
      if (keys.includes(setting?.key)) refresh();
    });
  }

  /** Show/hide rows according to the filters (no re-render, keeps focus) */
  #applyFilters() {
    const root = this.element;
    if (!root) return;
    for (const tab of ["actors", "scenes"]) {
      const pane = root.querySelector(`.mc-asg-pane[data-pane="${tab}"]`);
      if (!pane) continue;
      const f = this.#filters[tab];
      const needle = f.search.trim().toLocaleLowerCase();
      let shown = 0;
      for (const row of pane.querySelectorAll(".mc-asg-row[data-id]")) {
        const visible = (!needle || row.dataset.search.includes(needle))
          && (!f.assigned || row.dataset.assigned === "1")
          && (tab !== "actors" || f.type === "all" || row.dataset.type === f.type);
        row.hidden = !visible;
        if (visible) shown += 1;
      }
      const none = pane.querySelector(".mc-asg-nomatch");
      if (none) none.hidden = shown > 0 || !pane.querySelector(".mc-asg-row[data-id]");
      this.#updateSelectionUi(tab);
    }
  }

  /** Visible rows of a tab */
  #visibleRows(tab) {
    const pane = this.element?.querySelector(`.mc-asg-pane[data-pane="${tab}"]`);
    return pane ? [...pane.querySelectorAll(".mc-asg-row[data-id]")].filter(r => !r.hidden) : [];
  }

  /** Ids that bulk actions apply to: checked and currently visible */
  #targetIds(tab) {
    return this.#visibleRows(tab).map(r => r.dataset.id).filter(id => this.#selected[tab].has(id));
  }

  #updateSelectionUi(tab) {
    const pane = this.element?.querySelector(`.mc-asg-pane[data-pane="${tab}"]`);
    if (!pane) return;
    const visible = this.#visibleRows(tab);
    const checked = visible.filter(r => this.#selected[tab].has(r.dataset.id)).length;
    const all = pane.querySelector("input[data-select-all]");
    if (all) {
      all.checked = visible.length > 0 && checked === visible.length;
      all.indeterminate = checked > 0 && checked < visible.length;
      all.disabled = visible.length === 0;
    }
    const count = pane.querySelector(".mc-asg-selcount");
    if (count) count.textContent = fmt("MULTICLOCK.Assignments.Selected", { count: checked });
    const apply = pane.querySelector("button[data-action='bulkApply']");
    if (apply) apply.disabled = this.#busy || checked === 0;
  }

  #toggleBusy(busy) {
    this.#busy = busy;
    this.element?.classList.toggle("is-busy", busy);
    for (const tab of ["actors", "scenes"]) this.#updateSelectionUi(tab);
  }

  /* -------------------------------------------- */
  /*  Events                                      */
  /* -------------------------------------------- */

  #onFilterInput(input) {
    const tab = input.closest(".mc-asg-pane")?.dataset.pane;
    if (!tab) return;
    this.#filters[tab].search = input.value ?? "";
    this.#applyFilters();
  }

  async #onChange(event) {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const tab = target.closest(".mc-asg-pane")?.dataset.pane;

    // Filters
    if (target.dataset.filter && tab) {
      const f = this.#filters[tab];
      if (target.dataset.filter === "search") f.search = target.value ?? "";
      else if (target.dataset.filter === "type") f.type = target.value || "all";
      else if (target.dataset.filter === "assigned") f.assigned = !!target.checked;
      this.#applyFilters();
      return;
    }
    // Write options
    if (target.dataset.opt) {
      this.#opts[target.dataset.opt] = !!target.checked;
      return;
    }
    // Selection
    if (target.matches("input[data-select-all]") && tab) {
      for (const row of this.#visibleRows(tab)) {
        if (target.checked) this.#selected[tab].add(row.dataset.id);
        else this.#selected[tab].delete(row.dataset.id);
        const box = row.querySelector("input[data-select]");
        if (box) box.checked = target.checked;
      }
      this.#updateSelectionUi(tab);
      return;
    }
    if (target.matches("input[data-select]") && tab) {
      const id = target.closest(".mc-asg-row")?.dataset.id;
      if (id) {
        if (target.checked) this.#selected[tab].add(id);
        else this.#selected[tab].delete(id);
      }
      this.#updateSelectionUi(tab);
      return;
    }
    // Inline assignment
    const field = target.dataset.field;
    if (!field || !tab) return;
    const id = target.closest(".mc-asg-row")?.dataset.id;
    const doc = tab === "actors" ? game.actors.get(id) : game.scenes.get(id);
    if (!doc) return;
    const value = target.value;
    if (tab === "actors") {
      if (field !== "clock") return;
      await this.#run(() => this.api.assign(doc, value || null, { ...this.#opts }));
      return;
    }
    const current = this.api.resolver.explicitSceneClock(doc);
    if (field === "clock") await this.#run(() => this.api.assign(doc, value || null, { rebase: this.#opts.rebase }));
    else if (field === "enforce") await this.#run(() => this.api.assign(doc, current, { rebase: this.#opts.rebase, enforce: normTri(value) }));
    else if (field === "darkness") await this.#run(() => this.api.assign(doc, current, { rebase: this.#opts.rebase, darknessSync: normTri(value) }));
  }

  /** Run a write with a busy state and error reporting, then refresh */
  async #run(fn) {
    if (this.#busy) return false;
    this.#toggleBusy(true);
    try {
      await fn();
      return true;
    } catch (err) {
      console.error(`${MODULE_ID} | assignments`, err);
      ui.notifications.error(err?.message ?? String(err));
      return false;
    } finally {
      this.#toggleBusy(false);
      if (this.rendered) this.render();
    }
  }

  /** @this {AssignmentsApp} */
  static #onSwitchTab(_event, target) {
    const tab = target.dataset.tab;
    if (!["actors", "scenes"].includes(tab) || tab === this.#tab) return;
    this.#tab = tab;
    const root = this.element;
    root.querySelectorAll(".mc-asg-tab[data-tab]").forEach(btn => {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", String(active));
    });
    root.querySelectorAll(".mc-asg-pane[data-pane]").forEach(pane => pane.classList.toggle("active", pane.dataset.pane === tab));
  }

  /** @this {AssignmentsApp} */
  static async #onBulkApply(_event, target) {
    const pane = target.closest(".mc-asg-pane");
    const tab = pane?.dataset.pane;
    if (!tab) return;
    const ids = this.#targetIds(tab);
    if (!ids.length) {
      ui.notifications.warn(loc("MULTICLOCK.Assign.Notify.NoTargets"));
      return;
    }
    const collection = tab === "actors" ? game.actors : game.scenes;
    const docs = ids.map(id => collection.get(id)).filter(Boolean);
    const clockId = pane.querySelector("select[data-bulk='clock']")?.value || null;
    const options = tab === "actors" ? { ...this.#opts } : { rebase: this.#opts.rebase };
    const ok = await this.#run(() => this.api.assign(docs, clockId, options));
    if (!ok) return;
    const name = clockId ? (this.api.store.get(clockId)?.name ?? "") : fmt("MULTICLOCK.Assign.DefaultOption", { name: this.api.store.defaultClock?.name ?? "—" });
    ui.notifications.info(fmt("MULTICLOCK.Assign.Notify.Assigned", { count: docs.length, clock: name }));
    this.#selected[tab].clear();
    if (this.rendered) this.render();
  }

  /** @this {AssignmentsApp} */
  static #onOpenDialog(_event, target) {
    const row = target.closest(".mc-asg-row");
    const tab = target.closest(".mc-asg-pane")?.dataset.pane;
    const doc = tab === "actors" ? game.actors.get(row?.dataset.id) : game.scenes.get(row?.dataset.id);
    if (doc) this.api.apps.openAssign?.(doc);
  }

  /** @this {AssignmentsApp} */
  static #onOpenSheet(_event, target) {
    const row = target.closest(".mc-asg-row");
    const tab = target.closest(".mc-asg-pane")?.dataset.pane;
    const doc = tab === "actors" ? game.actors.get(row?.dataset.id) : game.scenes.get(row?.dataset.id);
    doc?.sheet?.render(true);
  }

  /** @this {AssignmentsApp} */
  static #onOpenManager() {
    this.api.apps.openManager?.();
  }

  /** @this {AssignmentsApp} */
  static #onClearFilters(_event, target) {
    const pane = target.closest(".mc-asg-pane");
    const tab = pane?.dataset.pane;
    if (!tab) return;
    const f = this.#filters[tab];
    f.search = "";
    f.assigned = false;
    if ("type" in f) f.type = "all";
    const search = pane.querySelector("input[data-filter='search']");
    if (search) search.value = "";
    const type = pane.querySelector("select[data-filter='type']");
    if (type) type.value = "all";
    const assigned = pane.querySelector("input[data-filter='assigned']");
    if (assigned) assigned.checked = false;
    this.#applyFilters();
  }
}

/** Fill api.apps.openAssignments() */
export function registerAssignments(api) {
  let app = null;
  api.apps.openAssignments = () => {
    if (!game.user.isGM) {
      ui.notifications.warn(loc("MULTICLOCK.Error.GMOnly"));
      return null;
    }
    app ??= new AssignmentsApp({ api });
    const wasOpen = app.rendered;
    app.render({ force: true }).then(() => {
      if (!wasOpen) return;
      if (app.minimized) app.maximize?.();
      app.bringToFront?.();
    }).catch(err => console.error(`${MODULE_ID} | assignments`, err));
    return app;
  };
}
