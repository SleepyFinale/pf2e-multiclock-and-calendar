/**
 * "Assign Clock" dialog for one or many actors / tokens / scenes.
 */
import { MODULE_ID, FLAGS, SETTINGS, TEMPLATES } from "../constants.mjs";
import { normalizeTarget, actorClockReason } from "../integrations/assignment.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/** Select value meaning "leave unchanged" (several targets with different values) */
const KEEP = "__keep__";

const loc = key => game.i18n.localize(key);
const fmt = (key, data) => game.i18n.format(key, data);
const normTri = v => (v === "enabled" || v === "disabled") ? v : "default";

function actorTypeLabel(actor) {
  const key = CONFIG.Actor?.typeLabels?.[actor.type];
  const label = key ? loc(key) : (actor.type ?? "");
  return actor.isToken ? `${label} (${loc("MULTICLOCK.Assign.Token")})` : label;
}

/** Explicit (valid) clock id of a target, "" when on the default */
function explicitOf(api, doc) {
  return (doc.documentName === "Scene" ? api.resolver.explicitSceneClock(doc) : api.resolver.explicitActorClock(doc)) ?? "";
}

/** Common value of a list, or KEEP when they differ */
const common = values => (values.every(v => v === values[0]) ? values[0] : KEEP);

export class AssignClockDialog extends HandlebarsApplicationMixin(ApplicationV2) {
  /**
   * @param {object} options
   * @param {Array<Actor|Scene|TokenDocument|Token>} options.documents
   * @param {object} [options.api]
   */
  constructor({ documents = [], api, ...options } = {}) {
    super(options);
    this.api = api ?? game.modules.get(MODULE_ID).api;
    const seen = new Set();
    this.documents = (Array.isArray(documents) ? documents : [documents])
      .map(normalizeTarget)
      .filter(d => d && !seen.has(d.uuid) && seen.add(d.uuid));
  }

  static DEFAULT_OPTIONS = {
    classes: ["multiclock", "mc-assign-dialog"],
    tag: "form",
    window: { title: "MULTICLOCK.Assign.Title", icon: "fa-solid fa-clock", contentClasses: ["standard-form"] },
    position: { width: 480, height: "auto" },
    form: { handler: AssignClockDialog.#onSubmit, closeOnSubmit: true, submitOnChange: false },
  };

  static PARTS = {
    form: { template: `${TEMPLATES}/assignment/assign-dialog.hbs`, scrollable: [".mc-assign-targets"] },
    footer: { template: "templates/generic/form-footer.hbs" },
  };

  get title() {
    if (this.documents.length === 1) return fmt("MULTICLOCK.Assign.TitleOne", { name: this.documents[0].name });
    if (this.documents.length > 1) return fmt("MULTICLOCK.Assign.TitleMany", { count: this.documents.length });
    return loc("MULTICLOCK.Assign.Title");
  }

  /** Targets that still exist */
  get liveDocuments() {
    return this.documents.filter(d => {
      if (d.isToken) return !!d.token?.parent?.tokens?.has(d.token.id);
      return !!d.collection?.has?.(d.id) || !d.collection;
    });
  }

  async _prepareContext(options) {
    const context = await super._prepareContext(options);
    const api = this.api;
    const docs = this.liveDocuments;
    const actors = docs.filter(d => d.documentName === "Actor");
    const scenes = docs.filter(d => d.documentName === "Scene");

    const targets = docs.map(doc => this.#targetContext(doc));

    const clockValue = docs.length ? common(docs.map(d => explicitOf(api, d))) : "";
    const clockOptions = [];
    if (clockValue === KEEP) clockOptions.push({ value: KEEP, label: loc("MULTICLOCK.Assign.Keep") });
    clockOptions.push({ value: "", label: fmt("MULTICLOCK.Assign.DefaultOption", { name: api.store.defaultClock?.name ?? "—" }) });
    for (const c of api.store.clocks) clockOptions.push({ value: c.id, label: c.name });

    const triOptions = (value, worldDefault) => {
      const opts = [];
      if (value === KEEP) opts.push({ value: KEEP, label: loc("MULTICLOCK.Assign.Keep") });
      opts.push(
        { value: "default", label: fmt("MULTICLOCK.Assign.Option.Default", { value: loc(worldDefault ? "MULTICLOCK.Assign.Option.Enabled" : "MULTICLOCK.Assign.Option.Disabled") }) },
        { value: "enabled", label: loc("MULTICLOCK.Assign.Option.Enabled") },
        { value: "disabled", label: loc("MULTICLOCK.Assign.Option.Disabled") },
      );
      return opts;
    };
    const enforceValue = scenes.length ? common(scenes.map(s => normTri(s.getFlag(MODULE_ID, FLAGS.ENFORCE)))) : "default";
    const darknessValue = scenes.length ? common(scenes.map(s => normTri(s.getFlag(MODULE_ID, FLAGS.DARKNESS)))) : "default";

    return Object.assign(context, {
      appId: this.id,
      targets,
      empty: !docs.length,
      many: docs.length > 1,
      noClocks: api.store.size === 0,
      clockOptions,
      clockValue,
      hasActors: actors.length > 0,
      hasScenes: scenes.length > 0,
      hasParty: actors.some(a => a.type === "party"),
      enforceOptions: triOptions(enforceValue, !!game.settings.get(MODULE_ID, SETTINGS.SCENE_ENFORCE_DEFAULT)),
      enforceValue,
      darknessOptions: triOptions(darknessValue, !!game.settings.get(MODULE_ID, SETTINGS.DARKNESS_SYNC_DEFAULT)),
      darknessValue,
      buttons: [{ type: "submit", icon: "fa-solid fa-check", label: "MULTICLOCK.Assign.Submit", disabled: !docs.length }],
    });
  }

  #targetContext(doc) {
    const api = this.api;
    const isScene = doc.documentName === "Scene";
    const effectiveId = isScene ? api.resolver.forScene(doc) : api.resolver.forActor(doc);
    const clock = api.store.get(effectiveId);
    let reason;
    if (isScene) {
      const raw = doc.getFlag(MODULE_ID, FLAGS.CLOCK);
      const key = api.resolver.explicitSceneClock(doc) ? "Assigned" : (raw ? "Missing" : "Default");
      reason = loc(`MULTICLOCK.Assign.Reason.${key}`);
      if (api.resolver.sceneEnforces(doc)) reason += ` · ${loc("MULTICLOCK.Assign.Enforcing")}`;
    } else {
      const r = actorClockReason(api, doc);
      reason = fmt(`MULTICLOCK.Assign.Reason.${r.key}`, r.data);
    }
    const members = (!isScene && doc.type === "party")
      ? fmt("MULTICLOCK.Assign.MemberCount", { count: Array.from(doc.members ?? []).length })
      : null;
    return {
      uuid: doc.uuid,
      name: doc.name,
      img: (isScene ? (doc.thumb || doc.background?.src) : doc.img) || "icons/svg/mystery-man.svg",
      typeLabel: isScene ? loc("DOCUMENT.Scene") : actorTypeLabel(doc),
      members,
      effective: { name: clock?.name ?? "—", color: clock?.color ?? "" },
      reason,
    };
  }

  /**
   * @this {AssignClockDialog}
   */
  static async #onSubmit(event, form, formData) {
    const api = this.api;
    const data = formData.object;
    const docs = this.liveDocuments;
    if (!docs.length) {
      ui.notifications.warn(loc("MULTICLOCK.Assign.Notify.NoTargets"));
      return;
    }
    const clockChoice = data.clockId ?? KEEP;
    const base = { rebase: data.rebase !== false, members: !!data.members };
    try {
      for (const doc of docs) {
        const clockId = clockChoice === KEEP ? (explicitOf(api, doc) || null) : (clockChoice || null);
        const opts = { ...base };
        if (doc.documentName === "Scene") {
          if (data.enforce && data.enforce !== KEEP) opts.enforce = data.enforce;
          if (data.darknessSync && data.darknessSync !== KEEP) opts.darknessSync = data.darknessSync;
        }
        await api.assign(doc, clockId, opts);
      }
      if (clockChoice === KEEP) {
        ui.notifications.info(loc("MULTICLOCK.Assign.Notify.Updated"));
      } else {
        const name = clockChoice ? (api.store.get(clockChoice)?.name ?? "") : fmt("MULTICLOCK.Assign.DefaultOption", { name: api.store.defaultClock?.name ?? "—" });
        ui.notifications.info(fmt("MULTICLOCK.Assign.Notify.Assigned", { count: docs.length, clock: name }));
      }
    } catch (err) {
      console.error(`${MODULE_ID} | assign`, err);
      ui.notifications.error(err?.message ?? String(err));
    }
  }
}

/** Fill api.apps.openAssign(docOrDocs) */
export function registerAssignDialog(api) {
  api.apps.openAssign = (docOrDocs) => {
    if (!game.user.isGM) {
      ui.notifications.warn(loc("MULTICLOCK.Error.GMOnly"));
      return null;
    }
    const list = (Array.isArray(docOrDocs) ? docOrDocs : [docOrDocs]).map(normalizeTarget).filter(Boolean);
    if (!list.length) {
      ui.notifications.warn(loc("MULTICLOCK.Assign.Notify.NoTargets"));
      return null;
    }
    if (list.length === 1) {
      const existing = [...(foundry.applications.instances?.values?.() ?? [])]
        .find(app => app instanceof AssignClockDialog && app.documents.length === 1 && app.documents[0].uuid === list[0].uuid);
      if (existing) {
        existing.render({ force: true });
        existing.bringToFront?.();
        return existing;
      }
    }
    const app = new AssignClockDialog({ documents: list, api });
    app.render({ force: true });
    return app;
  };
}
