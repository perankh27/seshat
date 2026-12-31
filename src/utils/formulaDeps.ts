import type { PredicateDef } from "../types";

type Token =
  | { kind: "number"; value: number }
  | { kind: "ident"; value: string }
  | { kind: "op"; value: "+" | "-" | "*" | "/" }
  | { kind: "lparen" }
  | { kind: "rparen" }
  | { kind: "comma" };

type Expr =
  | { kind: "number"; value: number }
  | { kind: "ident"; name: string }
  | { kind: "unary"; inner: Expr }
  | { kind: "binary"; lhs: Expr; rhs: Expr }
  | { kind: "call"; name: string; args: Expr[] };

const DATE_FUNCTIONS = new Set([
  "age",
  "age_text",
  "days_until_anniversary",
  "days_since",
  "days_until",
  "months_since",
  "year",
  "month",
  "month_name",
]);

const BIRTHDAY_ALIASES = new Set([
  "geburtsdatum",
  "geburtstag",
  "birthday",
  "birth-date",
  "date-of-birth",
]);

function normalizeSlugKey(slug: string): string {
  return slug.trim().toLowerCase();
}

function isIdentStart(ch: string): boolean {
  return /[\p{L}_]/u.test(ch);
}

function isIdentContinue(ch: string): boolean {
  return /[\p{L}\p{N}_]/u.test(ch);
}

function tokenize(input: string): Token[] | null {
  const chars = Array.from(input);
  const tokens: Token[] = [];
  let i = 0;

  while (i < chars.length) {
    const ch = chars[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/") {
      tokens.push({ kind: "op", value: ch });
      i += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ kind: "lparen" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen" });
      i += 1;
      continue;
    }
    if (ch === ",") {
      tokens.push({ kind: "comma" });
      i += 1;
      continue;
    }
    if ((ch >= "0" && ch <= "9") || ch === ".") {
      const start = i;
      let seenDot = ch === ".";
      i += 1;
      while (i < chars.length) {
        const c = chars[i];
        if (c >= "0" && c <= "9") {
          i += 1;
        } else if (c === "." && !seenDot) {
          seenDot = true;
          i += 1;
        } else {
          break;
        }
      }
      const num = Number(chars.slice(start, i).join(""));
      if (!Number.isFinite(num)) return null;
      tokens.push({ kind: "number", value: num });
      continue;
    }
    if (isIdentStart(ch)) {
      const start = i;
      i += 1;
      while (i < chars.length) {
        const c = chars[i];
        if (isIdentContinue(c)) {
          i += 1;
        } else if (c === "-" && i + 1 < chars.length && isIdentContinue(chars[i + 1])) {
          i += 1;
        } else {
          break;
        }
      }
      tokens.push({ kind: "ident", value: chars.slice(start, i).join("") });
      continue;
    }
    return null;
  }

  return tokens;
}

function parseFormula(input: string): Expr | null {
  const tokens = tokenize(input.trim());
  if (!tokens || tokens.length === 0) return null;
  let pos = 0;

  const peek = (): Token | undefined => tokens[pos];
  const next = (): Token | undefined => tokens[pos++];

  const parseAddSub = (): Expr | null => {
    let lhs = parseMulDiv();
    if (!lhs) return null;
    while (true) {
      const t = peek();
      if (t?.kind === "op" && (t.value === "+" || t.value === "-")) {
        next();
        const rhs = parseMulDiv();
        if (!rhs) return null;
        lhs = { kind: "binary", lhs, rhs };
      } else {
        break;
      }
    }
    return lhs;
  };

  const parseMulDiv = (): Expr | null => {
    let lhs = parseUnary();
    if (!lhs) return null;
    while (true) {
      const t = peek();
      if (t?.kind === "op" && (t.value === "*" || t.value === "/")) {
        next();
        const rhs = parseUnary();
        if (!rhs) return null;
        lhs = { kind: "binary", lhs, rhs };
      } else {
        break;
      }
    }
    return lhs;
  };

  const parseUnary = (): Expr | null => {
    const t = peek();
    if (t?.kind === "op" && (t.value === "-" || t.value === "+")) {
      next();
      const inner = parseUnary();
      if (!inner) return null;
      return t.value === "-" ? { kind: "unary", inner } : inner;
    }
    return parsePrimary();
  };

  const parsePrimary = (): Expr | null => {
    const t = next();
    if (!t) return null;
    if (t.kind === "number") return { kind: "number", value: t.value };
    if (t.kind === "ident") {
      if (peek()?.kind === "lparen") {
        next();
        const args: Expr[] = [];
        if (peek()?.kind !== "rparen") {
          while (true) {
            const arg = parseAddSub();
            if (!arg) return null;
            args.push(arg);
            const sep = peek();
            if (sep?.kind === "comma") {
              next();
            } else if (sep?.kind === "rparen") {
              break;
            } else {
              return null;
            }
          }
        }
        if (next()?.kind !== "rparen") return null;
        return { kind: "call", name: t.value.toLowerCase(), args };
      }
      return { kind: "ident", name: t.value };
    }
    if (t.kind === "lparen") {
      const inner = parseAddSub();
      if (!inner || next()?.kind !== "rparen") return null;
      return inner;
    }
    return null;
  };

  const ast = parseAddSub();
  if (!ast || pos !== tokens.length) return null;
  return ast;
}

function collectDateSlugs(args: Expr[], out: string[]): void {
  for (const arg of args) {
    if (arg.kind === "ident") {
      const key = normalizeSlugKey(arg.name);
      if (key && !out.includes(key)) out.push(key);
    } else if (arg.kind === "call" && arg.name === "coalesce") {
      collectDateSlugs(arg.args, out);
    }
  }
}

function collectExprIdents(expr: Expr, out: string[]): void {
  if (expr.kind === "ident") {
    const key = normalizeSlugKey(expr.name);
    if (key && !out.includes(key)) out.push(key);
  } else if (expr.kind === "unary") {
    collectExprIdents(expr.inner, out);
  } else if (expr.kind === "binary") {
    collectExprIdents(expr.lhs, out);
    collectExprIdents(expr.rhs, out);
  } else if (expr.kind === "call") {
    for (const a of expr.args) collectExprIdents(a, out);
  }
}

function exprHasConstantFallback(expr: Expr): boolean {
  if (expr.kind === "number") return true;
  if (expr.kind === "unary") return exprHasConstantFallback(expr.inner);
  if (expr.kind === "binary") {
    return exprHasConstantFallback(expr.lhs) && exprHasConstantFallback(expr.rhs);
  }
  if (expr.kind === "call" && expr.name === "coalesce") {
    return expr.args.some(exprHasConstantFallback);
  }
  return false;
}

function collectDependencyGroups(expr: Expr, groups: string[][]): void {
  if (expr.kind === "ident") {
    const key = normalizeSlugKey(expr.name);
    if (key) groups.push([key]);
    return;
  }
  if (expr.kind === "unary") {
    collectDependencyGroups(expr.inner, groups);
    return;
  }
  if (expr.kind === "binary") {
    collectDependencyGroups(expr.lhs, groups);
    collectDependencyGroups(expr.rhs, groups);
    return;
  }
  if (expr.kind === "call") {
    if (DATE_FUNCTIONS.has(expr.name)) {
      const slugs: string[] = [];
      collectDateSlugs(expr.args, slugs);
      if (slugs.length > 0) groups.push(slugs);
      return;
    }
    if (expr.name === "coalesce") {
      if (expr.args.some(exprHasConstantFallback)) return;
      const slugs: string[] = [];
      for (const a of expr.args) collectExprIdents(a, slugs);
      if (slugs.length > 0) groups.push(slugs);
      return;
    }
    for (const a of expr.args) collectDependencyGroups(a, groups);
  }
}

/**
 * Extracts required source-property slug groups from a formula.
 * Each inner array is an OR-group: at least one slug from each group is needed on a type.
 * Examples:
 * - `year(datum)` -> `[["datum"]]`
 * - `year(coalesce(datum, kaufdatum))` -> `[["datum", "kaufdatum"]]`
 * - `round(preis * menge, 2)` -> `[["preis"], ["menge"]]`
 */
export function extractFormulaDependencyGroups(formula: string): string[][] {
  const ast = parseFormula(formula);
  if (!ast) return [];
  const raw: string[][] = [];
  collectDependencyGroups(ast, raw);
  const seen = new Set<string>();
  const deduped: string[][] = [];
  for (const g of raw) {
    const sig = g.join("|");
    if (!seen.has(sig)) {
      seen.add(sig);
      deduped.push(g);
    }
  }
  return deduped;
}

export function getPredicateDefaultTypeIds(pred: PredicateDef): string[] {
  if (pred.defaultForTypeIds && pred.defaultForTypeIds.length > 0) {
    return pred.defaultForTypeIds;
  }
  return pred.defaultForTypeId ? [pred.defaultForTypeId] : [];
}

export function findPredicateByFormulaSlug(
  slug: string,
  allPredicates: PredicateDef[],
): PredicateDef | undefined {
  const key = normalizeSlugKey(slug);
  if (!key) return undefined;
  const underscored = key.replace(/-/g, "_");
  const hyphenated = key.replace(/_/g, "-");

  const exact = allPredicates.find((p) => {
    const ps = normalizeSlugKey(p.slug);
    return ps === key || ps === underscored || ps === hyphenated;
  });
  if (exact) return exact;

  if (BIRTHDAY_ALIASES.has(key)) {
    return allPredicates.find((p) => BIRTHDAY_ALIASES.has(normalizeSlugKey(p.slug)));
  }
  return undefined;
}

export interface MissingDepGroup {
  slugs: string[];
  candidates: PredicateDef[];
  unresolvedSlugs: string[];
}

export interface TypeFormulaDepAnalysis {
  missingGroups: MissingDepGroup[];
  /** Unambiguous single source predicates that can be auto-added to this type */
  autoAddPredicates: PredicateDef[];
  /** Multi-option (e.g. coalesce) groups where the user can pick one candidate */
  choiceGroups: MissingDepGroup[];
}

export function analyzeFormulaDependenciesForType(
  formula: string | null | undefined,
  typeId: string,
  allPredicates: PredicateDef[],
  excludePredicateId?: string,
): TypeFormulaDepAnalysis {
  const trimmed = formula?.trim() ?? "";
  if (!trimmed) {
    return { missingGroups: [], autoAddPredicates: [], choiceGroups: [] };
  }
  const groups = extractFormulaDependencyGroups(trimmed);
  const missingGroups: MissingDepGroup[] = [];
  const autoAddMap = new Map<string, PredicateDef>();
  const choiceGroups: MissingDepGroup[] = [];

  for (const slugs of groups) {
    const candidates: PredicateDef[] = [];
    const unresolvedSlugs: string[] = [];
    for (const s of slugs) {
      const pred = findPredicateByFormulaSlug(s, allPredicates);
      if (pred && pred.id !== excludePredicateId) {
        if (!candidates.some((c) => c.id === pred.id)) {
          candidates.push(pred);
        }
      } else if (!pred) {
        unresolvedSlugs.push(s);
      }
    }

    const satisfied = candidates.some((c) =>
      getPredicateDefaultTypeIds(c).includes(typeId),
    );
    if (satisfied) continue;

    const missing: MissingDepGroup = { slugs, candidates, unresolvedSlugs };
    missingGroups.push(missing);

    if (candidates.length === 1 && unresolvedSlugs.length === 0) {
      autoAddMap.set(candidates[0].id, candidates[0]);
    } else if (candidates.length > 0) {
      choiceGroups.push(missing);
    }
  }

  return {
    missingGroups,
    autoAddPredicates: Array.from(autoAddMap.values()),
    choiceGroups,
  };
}

export interface MultiTypeFormulaDepAnalysis {
  byType: Array<{ typeId: string; analysis: TypeFormulaDepAnalysis }>;
  /** Unambiguous source predicates and the list of typeIds where they are missing */
  autoFixByPred: Array<{ pred: PredicateDef; missingTypeIds: string[] }>;
}

export function analyzeFormulaDependenciesForTypes(
  formula: string | null | undefined,
  typeIds: string[],
  allPredicates: PredicateDef[],
  excludePredicateId?: string,
): MultiTypeFormulaDepAnalysis {
  const byType: Array<{ typeId: string; analysis: TypeFormulaDepAnalysis }> = [];
  const fixMap = new Map<string, { pred: PredicateDef; missingTypeIds: string[] }>();

  for (const typeId of typeIds) {
    const analysis = analyzeFormulaDependenciesForType(
      formula,
      typeId,
      allPredicates,
      excludePredicateId,
    );
    if (analysis.missingGroups.length > 0) {
      byType.push({ typeId, analysis });
      for (const pred of analysis.autoAddPredicates) {
        const entry = fixMap.get(pred.id) ?? { pred, missingTypeIds: [] };
        if (!entry.missingTypeIds.includes(typeId)) {
          entry.missingTypeIds.push(typeId);
        }
        fixMap.set(pred.id, entry);
      }
    }
  }

  return {
    byType,
    autoFixByPred: Array.from(fixMap.values()),
  };
}
