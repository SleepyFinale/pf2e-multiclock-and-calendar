/**
 * A deliberately small Foundry VTT V14 stand-in, enough to import the module, run its init/ready
 * hooks and exercise the store, resolver, effect-duration patches and combat interception in a browser.
 * It is NOT a faithful Foundry implementation; it only mimics the APIs the module touches.
 */

/* ---------------- utils ---------------- */
function deepClone(o) {
  if (o === null || typeof o !== "object") return o;
  if (Array.isArray(o)) return o.map(deepClone);
  if (Object.getPrototypeOf(o) !== Object.prototype) return o; // class instances, functions-holders: keep by reference
  const out = {};
  for (const [k, v] of Object.entries(o)) out[k] = deepClone(v);
  return out;
}
function mergeObject(original, other = {}, { inplace = true, insertKeys = true, insertValues = true, performDeletions = false } = {}) {
  const target = inplace ? original : deepClone(original);
  for (const [k, v] of Object.entries(other)) {
    if (performDeletions && k.startsWith("-=")) { delete target[k.slice(2)]; continue; }
    if (v && typeof v === "object" && !Array.isArray(v) && target[k] && typeof target[k] === "object" && !Array.isArray(target[k])) {
      mergeObject(target[k], v, { inplace: true, insertKeys, insertValues, performDeletions });
    } else if (insertKeys || k in target) {
      target[k] = deepClone(v);
    }
  }
  return target;
}
function setProperty(obj, path, value) {
  const parts = path.split(".");
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) o = (o[parts[i]] ??= {});
  o[parts.at(-1)] = value;
}
function getProperty(obj, path) {
  return path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
}
function expandObject(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) setProperty(out, k, v);
  return out;
}
function flattenObject(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj ?? {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length) flattenObject(v, key, out);
    else out[key] = v;
  }
  return out;
}
let idCounter = 0;
const randomID = (n = 16) => (`id${(++idCounter).toString(36)}xxxxxxxxxxxxxxxx`).slice(0, n);
function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}
const escapeHTML = (s) => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/* ---------------- Hooks ---------------- */
export const hookLog = [];
const hooks = new Map();
const Hooks = {
  on(name, fn) { if (!hooks.has(name)) hooks.set(name, []); hooks.get(name).push({ fn, once: false }); return fn; },
  once(name, fn) { if (!hooks.has(name)) hooks.set(name, []); hooks.get(name).push({ fn, once: true }); return fn; },
  off(name, fn) { hooks.set(name, (hooks.get(name) ?? []).filter(h => h.fn !== fn)); },
  callAll(name, ...args) {
    hookLog.push(name);
    for (const h of [...(hooks.get(name) ?? [])]) {
      if (h.once) Hooks.off(name, h.fn);
      try { h.fn(...args); } catch (err) { console.error(`hook ${name} failed`, err); Hooks.errors.push({ name, err }); }
    }
    return true;
  },
  call(name, ...args) {
    for (const h of [...(hooks.get(name) ?? [])]) {
      if (h.once) Hooks.off(name, h.fn);
      try { if (h.fn(...args) === false) return false; } catch (err) { console.error(`hook ${name} failed`, err); Hooks.errors.push({ name, err }); }
    }
    return true;
  },
  errors: [],
  _hooks: hooks,
};

/* ---------------- Applications ---------------- */
class ApplicationV2 {
  static DEFAULT_OPTIONS = {};
  static instances = new Set();
  constructor(options = {}) {
    this.options = foundry.utils.mergeObject(deepClone(this.constructor._mergedDefaults()), options, { inplace: false });
    this.rendered = false;
    this.element = null;
    this.position = { ...(this.options.position ?? {}) };
    this.id = this.options.id ?? randomID();
  }
  static _mergedDefaults() {
    const chain = [];
    let c = this;
    while (c && c !== Object) { if (Object.hasOwn(c, "DEFAULT_OPTIONS")) chain.unshift(c.DEFAULT_OPTIONS); c = Object.getPrototypeOf(c); }
    const out = {};
    for (const d of chain) {
      for (const [k, v] of Object.entries(d)) {
        if (typeof v === "function") out[k] = v;
        else if (k === "actions") out.actions = { ...(out.actions ?? {}), ...v };
        else out[k] = (v && typeof v === "object" && !Array.isArray(v)) ? { ...(out[k] ?? {}), ...v } : v;
      }
    }
    return out;
  }
  get title() { return this.options.window?.title ?? ""; }
  async _prepareContext() { return {}; }
  async _preparePartContext(_partId, context) { return context; }
  async render(options = {}) {
    if (typeof options === "boolean") options = { force: options };
    if (!options.force && !this.rendered) return this;
    this._lastContext = await this._prepareContext(options);
    if (this._preparePartContext && this.constructor.PARTS) {
      for (const partId of Object.keys(this.constructor.PARTS)) {
        await this._preparePartContext(partId, { ...this._lastContext }, options);
      }
    }
    this.rendered = true;
    ApplicationV2.instances.add(this);
    ApplicationV2.renderCount = (ApplicationV2.renderCount ?? 0) + 1;
    return this;
  }
  async close() { this.rendered = false; ApplicationV2.instances.delete(this); return this; }
  setPosition(pos = {}) { Object.assign(this.position, pos); return this.position; }
  _getHeaderControls() { return []; }
  _prepareTabs(group) {
    const cfg = this.constructor.TABS?.[group];
    if (!cfg) return {};
    this.tabGroups ??= {};
    const active = this.tabGroups[group] ??= cfg.initial ?? cfg.tabs[0]?.id;
    return Object.fromEntries(cfg.tabs.map(t => [t.id, { ...t, group, active: t.id === active, cssClass: t.id === active ? "active" : "" }]));
  }
  bringToFront() {}
  get window() { return {}; }
}
const HandlebarsApplicationMixin = (Base) => class extends Base {
  static PARTS = {};
};
class DialogV2 extends ApplicationV2 {
  static async confirm() { return true; }
  static async prompt(config = {}) { return config.ok?.callback ? config.ok.callback() : true; }
  static async wait() { return null; }
  static async input() { return {}; }
}
class FormDataExtended {
  constructor(form) { this.object = {}; }
}

/* ---------------- Settings ---------------- */
class ClientSettings {
  constructor() { this.settings = new Map(); this.values = new Map(); this.menus = new Map(); }
  register(ns, key, data) {
    const k = `${ns}.${key}`;
    this.settings.set(k, data);
    if (!this.values.has(k)) this.values.set(k, deepClone(data.default));
  }
  registerMenu(ns, key, data) { this.menus.set(`${ns}.${key}`, data); }
  get(ns, key) {
    const k = `${ns}.${key}`;
    if (!this.settings.has(k)) throw new Error(`setting ${k} is not registered`);
    return deepClone(this.values.get(k));
  }
  async set(ns, key, value, options = {}) {
    const k = `${ns}.${key}`;
    const cfg = this.settings.get(k);
    if (!cfg) throw new Error(`setting ${k} is not registered`);
    if (cfg.scope === "world" && !game.user.isGM) throw new Error(`player cannot write world setting ${k}`);
    this.values.set(k, deepClone(value));
    await Promise.resolve();
    cfg.onChange?.(deepClone(value), options, game.user.id);
    if (k === "core.time") game.time._onUpdate(value, options);
    return value;
  }
}

/* ---------------- Time ---------------- */
class GameTime {
  #worldTime = 0;
  get worldTime() { return this.#worldTime; }
  async advance(delta, options) { return game.settings.set("core", "time", this.#worldTime + delta, options); }
  async set(t, options) { return game.settings.set("core", "time", t, options); }
  _onUpdate(value, options) {
    const dt = value - this.#worldTime;
    this.#worldTime = value;
    Hooks.callAll("updateWorldTime", value, dt, options, game.user.id);
  }
}

/* ---------------- Documents ---------------- */
class Collection extends Map {
  find(fn) { for (const v of this.values()) if (fn(v)) return v; return undefined; }
  filter(fn) { return [...this.values()].filter(fn); }
  map(fn) { return [...this.values()].map(fn); }
  some(fn) { return [...this.values()].some(fn); }
  getName(name) { return this.find(d => d.name === name); }
  get contents() { return [...this.values()]; }
  [Symbol.iterator]() { return this.values(); }
}

class BaseDocument {
  static documentName = "Document";
  constructor(data = {}, { parent = null } = {}) {
    this._source = deepClone({ _id: data._id ?? randomID(), flags: {}, ...data });
    this.parent = parent;
    this.apps = {};
  }
  get id() { return this._source._id; }
  get _id() { return this._source._id; }
  get name() { return this._source.name; }
  get flags() { return this._source.flags; }
  get documentName() { return this.constructor.documentName; }
  get uuid() { return `${this.documentName}.${this.id}`; }
  getFlag(scope, key) { return getProperty(this._source.flags, `${scope}.${key}`); }
  async setFlag(scope, key, value) { return this.update({ [`flags.${scope}.${key}`]: value }); }
  async unsetFlag(scope, key) { return this.update({ [`flags.${scope}.-=${key}`]: null }); }
  updateSource(changes) {
    for (const [k, v] of Object.entries(flattenObject(changes))) {
      const m = k.match(/^(.*)\.-=(\w+)$/);
      if (m) { const parent = getProperty(this._source, m[1]); if (parent) delete parent[m[2]]; }
      else setProperty(this._source, k, deepClone(v));
    }
    return changes;
  }
  toObject() { return deepClone(this._source); }
  async update(changes, options = {}) {
    const name = this.documentName;
    const allowed = Hooks.call(`preUpdate${name}`, this, changes, options, game.user.id);
    if (allowed === false) return this;
    this.updateSource(changes);
    this.reset?.();
    Hooks.callAll(`update${name}`, this, changes, options, game.user.id);
    return this;
  }
  testUserPermission(user, level) { return user?.isGM || !!this._source.ownership?.[user?.id]; }
  get hasPlayerOwner() { return Object.keys(this._source.ownership ?? {}).length > 0; }
}

class Scene extends BaseDocument {
  static documentName = "Scene";
  static async updateDocuments(updates, options = {}) {
    for (const u of updates) { const { _id, ...rest } = u; await game.scenes.get(_id)?.update(expandObject(rest), options); }
    return updates;
  }
  constructor(data, ctx) {
    super({ environment: { darknessLevel: 0, darknessLock: false }, ...data }, ctx);
    this.tokens = new Collection();
  }
  get environment() { return this._source.environment; }
  get active() { return !!this._source.active; }
}
class Item extends BaseDocument {
  static documentName = "Item";
  get system() { return this._source.system ?? {}; }
  get actor() { return this.parent instanceof Actor ? this.parent : null; }
  get type() { return this._source.type; }
}
class ActiveEffect extends BaseDocument {
  static documentName = "ActiveEffect";
  _prepareDuration() {
    const start = this._source.start?.time ?? game.time.worldTime;
    const secs = this._source.duration?.seconds ?? 0;
    return { remaining: secs - (game.time.worldTime - start) };
  }
}
class Actor extends BaseDocument {
  static documentName = "Actor";
  constructor(data, ctx) {
    super({ type: "character", ...data }, ctx);
    this.items = new Collection();
    this.effects = new Collection();
    this.token = null;
    this.resetCount = 0;
  }
  get type() { return this._source.type; }
  get isToken() { return !!this.token; }
  get sheet() { return null; }
  reset() { this.resetCount++; }
  async createEmbeddedDocuments(type, datas, options = {}) {
    const created = [];
    for (const data of datas) {
      const cls = type === "Item" ? (CONFIG.PF2E.Item.documentClasses[data.type] ?? Item) : ActiveEffect;
      const doc = new cls(data, { parent: this });
      if (doc._preCreate) await doc._preCreate(data, options, game.user);
      if (Hooks.call(`preCreate${type}`, doc, data, options, game.user.id) === false) continue;
      (type === "Item" ? this.items : this.effects).set(doc.id, doc);
      Hooks.callAll(`create${type}`, doc, options, game.user.id);
      created.push(doc);
    }
    return created;
  }
  async updateEmbeddedDocuments(type, updates, options = {}) {
    const coll = type === "Item" ? this.items : this.effects;
    for (const u of updates) {
      const doc = coll.get(u._id);
      const { _id, ...rest } = u;
      doc?.updateSource(expandObject(rest));
    }
    return updates;
  }
}

/** PF2e-like effect item: remaining = start + duration − game.time.worldTime */
class AbstractEffectPF2e extends Item {
  get remainingDuration() {
    const start = this.system.start?.value ?? 0;
    const duration = (this.system.duration?.value ?? 0) * 60;
    const remaining = start + duration - game.time.worldTime;
    return { remaining, expired: remaining <= 0 };
  }
}
class EffectPF2e extends AbstractEffectPF2e {
  async _preCreate() {
    if (this.parent) this._source.system.start = { value: game.time.worldTime, initiative: null };
  }
}
class AfflictionPF2e extends AbstractEffectPF2e {
  get remainingStageDuration() { return this.remainingDuration; }
}

class TokenDocument extends BaseDocument {
  static documentName = "Token";
  get actorLink() { return !!this._source.actorLink; }
  get actorId() { return this._source.actorId; }
  get baseActor() { return game.actors.get(this.actorId); }
}

class Combat extends BaseDocument {
  static documentName = "Combat";
  get scene() { return game.scenes.get(this._source.scene); }
  get combatants() { return new Collection(); }
  get started() { return !!this._source.started; }
}

class User extends BaseDocument {
  static documentName = "User";
  get isGM() { return !!this._source.isGM; }
  get isActiveGM() { return this.isGM && this === game.users.activeGM; }
  get character() { return this._source.character ? game.actors.get(this._source.character) : null; }
  async query(name, data, options) { return CONFIG.queries[name]?.(data, { user: game.user }); }
}

class ChatMessage extends BaseDocument {
  static documentName = "ChatMessage";
  static created = [];
  static get implementation() { return ChatMessage; }
  static async create(data) { const m = new ChatMessage(data); ChatMessage.created.push(m); return m; }
  static async createDocuments(datas) { return Promise.all(datas.map(d => ChatMessage.create(d))); }
  static getWhisperRecipients() { return game.users.filter(u => u.isGM); }
  get speaker() { return this._source.speaker ?? {}; }
}

/* ---------------- install globals ---------------- */
export function installStub({ isGM = true } = {}) {
  const gm = new User({ name: "GM", isGM: true, _id: "gmUser" });
  const player = new User({ name: "Player", isGM: false, _id: "playerUser" });
  const users = new Collection([[gm.id, gm], [player.id, player]]);
  Object.defineProperty(users, "activeGM", { get: () => gm });

  globalThis.foundry = {
    utils: { deepClone, mergeObject, setProperty, getProperty, hasProperty: (o, p) => getProperty(o, p) !== undefined, isEmpty: o => !o || (typeof o === 'object' && !Object.keys(o).length), diffObject: (a, b) => b, expandObject, flattenObject, randomID, debounce, escapeHTML, saveDataToFile: () => {}, isNewerVersion: () => false },
    applications: {
      api: { ApplicationV2, HandlebarsApplicationMixin, DialogV2, DocumentSheetV2: ApplicationV2 },
      handlebars: { renderTemplate: async () => "", loadTemplates: async () => [] },
      ux: { FormDataExtended, TextEditor: { implementation: { enrichHTML: async s => s } } },
      sheets: {},
    },
    data: { fields: {} },
    documents: {},
  };
  globalThis.Hooks = Hooks;
  globalThis.Actor = Actor;
  globalThis.Item = Item;
  globalThis.Scene = Scene;
  globalThis.ChatMessage = ChatMessage;
  globalThis.TokenDocument = TokenDocument;
  globalThis.Handlebars = { registerHelper() {}, SafeString: class { constructor(s) { this.s = s; } toString() { return this.s; } } };
  globalThis.CONFIG = {
    queries: {},
    time: { roundTime: 6, turnTime: 0 },
    PF2E: { Item: { documentClasses: { effect: EffectPF2e, affliction: AfflictionPF2e } } },
    ActiveEffect: { documentClass: ActiveEffect },
    Scene: { documentClass: Scene },
    ChatMessage: { documentClass: ChatMessage },
    TextEditor: { enrichers: [] },
  };
  globalThis.ui = {
    notifications: { info: (...a) => console.info("notify", ...a), warn: (...a) => console.warn("notify", ...a), error: (...a) => console.error("notify", ...a) },
    controls: { render() {} },
    actors: { render() {} },
    scenes: { render() {} },
    chat: { render() {} },
  };
  globalThis.canvas = { ready: false, scene: null, tokens: { placeables: [] } };
  const settings = new ClientSettings();
  settings.register("core", "time", { scope: "world", default: 0 });
  const modules = new Map([["pf2e-multiclock-and-calendar", { id: "pf2e-multiclock-and-calendar", active: true }]]);
  globalThis.game = {
    system: { id: "pf2e" },
    user: isGM ? gm : player,
    users,
    settings,
    time: new GameTime(),
    i18n: {
      lang: "en",
      has: () => false,
      localize: k => k,
      format: (k, d) => `${k} ${JSON.stringify(d)}`,
    },
    modules,
    actors: new Collection(),
    scenes: new Collection(),
    combats: new Collection(),
    keybindings: { register() {} },
    release: { generation: 14, build: 371 },
    paused: false,
    pf2e: {
      effectTracker: { effects: [], refreshCount: 0, refresh() { this.refreshCount++; } },
      effectPanel: { refresh() {} },
      worldClock: { syncDarkness: async () => "synced", rendered: false },
    },
  };
  settings.register("pf2e", "worldClock", { scope: "world", default: { dateTheme: "AR", worldCreatedOn: "2025-03-01T00:00:00.000Z" } });
  return { gm, player, Hooks, Actor, Item, Scene, TokenDocument, Combat, ActiveEffect, ChatMessage, ApplicationV2 };
}
