/**
 * Shared Handlebars helpers (all prefixed "mc").
 */
export function registerHelpers() {
  const H = globalThis.Handlebars;
  if (!H) return;
  /** Zero-pad a number: {{mcPad value 2}} */
  H.registerHelper("mcPad", (value, width) => String(value ?? "").padStart(Number(width) || 2, "0"));
  /** 1-based display of a 0-based index: {{mcPlusOne index}} */
  H.registerHelper("mcPlusOne", value => Number(value) + 1);
  /** Numeric range array for {{#each (mcRange n)}} */
  H.registerHelper("mcRange", (n) => Array.from({ length: Math.max(0, Number(n) || 0) }, (_, i) => i));
  /** Strict equality usable in subexpressions: (mcEq a b) */
  H.registerHelper("mcEq", (a, b) => a === b);
  /** Inline CSS custom property for a clock color: style="{{mcColor color}}" */
  H.registerHelper("mcColor", color => new H.SafeString(`--mc-color: ${String(color ?? "").replace(/[^#a-zA-Z0-9(),.%\s-]/g, "")}`));
}
