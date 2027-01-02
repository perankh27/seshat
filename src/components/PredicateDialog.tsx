import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { AlertTriangle, Plus, Sparkles, Trash2, X } from "lucide-react";
import { useI18n } from "../i18n";
import type {
  CreatePredicateInput,
  EntityRefBadge,
  PredicateDef,
  SelectOption,
  TemporalMode,
  UpdatePredicateInput,
  ValueType,
} from "../types";
import { SELECT_COLOR_PALETTE } from "../utils/valueTypes";
import {
  analyzeFormulaDependenciesForTypes,
  getPredicateDefaultTypeIds,
} from "../utils/formulaDeps";
import { EmojiPicker } from "./EmojiPicker";
import { ModalDialog } from "./ModalDialog";
import { resolveWorkspaceModel } from "../utils/workspaceModel";

interface PredicateDialogProps {
  open: boolean;
  editing: PredicateDef | null;
  types: EntityRefBadge[];
  allPredicates?: PredicateDef[];
  initialDefaultTypeId?: string;
  initialTargetTypeId?: string;
  initialValueType?: ValueType;
  onClose: () => void;
  onCreate: (input: CreatePredicateInput) => Promise<void>;
  onUpdate: (input: UpdatePredicateInput) => Promise<void>;
  onDelete: (predicateId: string) => Promise<void>;
}

type FormulaPreset =
  | "age"
  | "age_text"
  | "days_until_anniversary"
  | "days_since"
  | "days_until"
  | "year"
  | "month"
  | "month_name"
  | "custom";

const DATE_PRESETS: FormulaPreset[] = [
  "age",
  "age_text",
  "days_until_anniversary",
  "days_since",
  "days_until",
  "year",
  "month",
  "month_name",
];

function parsePresetFromFormula(formula: string): {
  preset: FormulaPreset;
  slug: string;
  slugs: string[];
} {
  const trimmed = formula.trim();
  const single = trimmed.match(
    /^(age|age_text|days_until_anniversary|days_since|days_until|year|month|month_name)\(([a-zA-Z0-9_-]+)\)$/,
  );
  if (single) {
    return { preset: single[1] as FormulaPreset, slug: single[2], slugs: [single[2]] };
  }
  const coal = trimmed.match(
    /^(age|age_text|days_until_anniversary|days_since|days_until|year|month|month_name)\(coalesce\(([^)]+)\)\)$/,
  );
  if (coal) {
    const slugs = coal[2]
      .split(",")
      .map((s) => s.trim())
      .filter((s) => /^[a-zA-Z0-9_-]+$/.test(s));
    if (slugs.length >= 2) {
      return { preset: coal[1] as FormulaPreset, slug: slugs[0], slugs };
    }
  }
  return { preset: "custom", slug: "", slugs: [] };
}

function buildDatePresetFormula(preset: FormulaPreset, slugs: string[]): string {
  const clean = Array.from(new Set(slugs.map((s) => s.trim()).filter(Boolean)));
  if (clean.length === 0) return `${preset}(geburtsdatum)`;
  if (clean.length === 1) return `${preset}(${clean[0]})`;
  return `${preset}(coalesce(${clean.join(", ")}))`;
}

function pickDefaultDateSlug(preds: PredicateDef[]): string {
  const bday = preds.find((p) =>
    ["geburtsdatum", "geburtstag", "birthday", "birth-date"].includes(p.slug.toLowerCase()),
  );
  if (bday) return bday.slug;
  const anyDate = preds.find((p) => p.valueType === "date" && !p.formula);
  return anyDate?.slug ?? "geburtsdatum";
}

export function PredicateDialog({
  open,
  editing,
  types,
  allPredicates = [],
  initialDefaultTypeId = "",
  initialTargetTypeId = "",
  initialValueType,
  onClose,
  onCreate,
  onUpdate,
  onDelete,
}: PredicateDialogProps) {
  const { tx } = useI18n();
  const [title, setTitle] = useState("");
  const [icon, setIcon] = useState("⚡");
  const [valueType, setValueType] = useState<ValueType>("number");
  const [temporalMode, setTemporalMode] = useState<TemporalMode>("timeseries");
  const [unit, setUnit] = useState("");
  const [defaultTypeIds, setDefaultTypeIds] = useState<string[]>([]);
  const [targetTypeIds, setTargetTypeIds] = useState<string[]>([]);
  const [inverseLabel, setInverseLabel] = useState("");
  const [cardinality, setCardinality] = useState<"one" | "many">("one");
  const [showAsTab, setShowAsTab] = useState(true);
  const [hideWhenEmpty, setHideWhenEmpty] = useState(false);
  const [selectOptions, setSelectOptions] = useState<SelectOption[]>([]);
  const [newOptLabel, setNewOptLabel] = useState("");
  const [newOptColor, setNewOptColor] = useState<string>(SELECT_COLOR_PALETTE[0]);
  const [isComputed, setIsComputed] = useState(false);
  const [formulaPreset, setFormulaPreset] = useState<FormulaPreset>("age");
  const [sourceSlug, setSourceSlug] = useState("geburtsdatum");
  const [formula, setFormula] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [fixingDepId, setFixingDepId] = useState<string | null>(null);
  const initKeyRef = useRef<string>("");

  const manualPredicates = useMemo(
    () => allPredicates.filter((p) => p.id !== editing?.id && !p.formula?.trim()),
    [allPredicates, editing],
  );

  const datePredicates = useMemo(
    () => manualPredicates.filter((p) => p.valueType === "date" || p.valueType === "datetime"),
    [manualPredicates],
  );

  const formulaRefPredicates = useMemo(
    () =>
      allPredicates.filter(
        (p) =>
          p.id !== editing?.id &&
          (p.valueType === "number" ||
            p.valueType === "rating" ||
            p.valueType === "date" ||
            p.valueType === "datetime"),
      ),
    [allPredicates, editing],
  );

  useEffect(() => {
    if (!open) {
      initKeyRef.current = "";
      return;
    }
    const initKey = `${editing?.id ?? "new"}:${initialDefaultTypeId}:${initialTargetTypeId}:${initialValueType ?? ""}`;
    if (initKeyRef.current === initKey) return;
    initKeyRef.current = initKey;
    setError(null);
    if (editing) {
      setTitle(editing.title);
      setIcon(editing.icon);
      setValueType(editing.valueType);
      setTemporalMode(editing.temporalMode);
      setUnit(editing.unit ?? "");
      const existingIds =
        editing.defaultForTypeIds && editing.defaultForTypeIds.length > 0
          ? editing.defaultForTypeIds
          : editing.defaultForTypeId
            ? [editing.defaultForTypeId]
            : [];
      setDefaultTypeIds(existingIds);
      const existingTargets =
        editing.targetTypeIds && editing.targetTypeIds.length > 0
          ? editing.targetTypeIds
          : editing.targetTypeId
            ? [editing.targetTypeId]
            : [];
      setTargetTypeIds(existingTargets);
      setInverseLabel(editing.inverseLabel ?? "");
      setCardinality(editing.cardinality === "many" ? "many" : "one");
      setShowAsTab(Boolean(editing.showAsTab));
      setHideWhenEmpty(Boolean(editing.hideWhenEmpty));
      setSelectOptions(editing.options ?? []);
      setNewOptLabel("");
      setNewOptColor(SELECT_COLOR_PALETTE[(editing.options?.length ?? 0) % SELECT_COLOR_PALETTE.length]);

      const existingFormula = editing.formula?.trim() ?? "";
      if (existingFormula) {
        setIsComputed(true);
        setFormula(existingFormula);
        const parsed = parsePresetFromFormula(existingFormula);
        setFormulaPreset(parsed.preset);
        setSourceSlug(parsed.slug || pickDefaultDateSlug(allPredicates));
      } else {
        setIsComputed(false);
        setFormula("");
        setFormulaPreset("age");
        setSourceSlug(pickDefaultDateSlug(allPredicates));
      }
    } else {
      const startValueType: ValueType = initialValueType ?? (initialTargetTypeId ? "entity_ref" : "number");
      setTitle("");
      setIcon(startValueType === "entity_ref" ? "🔗" : "⚡");
      setValueType(startValueType);
      setTemporalMode(startValueType === "entity_ref" ? "snapshot" : "timeseries");
      setUnit("");
      setDefaultTypeIds(initialDefaultTypeId ? [initialDefaultTypeId] : []);
      setTargetTypeIds(initialTargetTypeId ? [initialTargetTypeId] : []);
      setInverseLabel("");
      setCardinality("one");
      setShowAsTab(startValueType === "entity_ref");
      setHideWhenEmpty(false);
      setSelectOptions([]);
      setNewOptLabel("");
      setNewOptColor(SELECT_COLOR_PALETTE[0]);
      setIsComputed(false);
      setFormulaPreset("age");
      setSourceSlug(pickDefaultDateSlug(allPredicates));
      setFormula("");
    }
  }, [open, editing, initialDefaultTypeId, initialTargetTypeId, initialValueType, allPredicates]);

  const applyPreset = (preset: FormulaPreset, slugValue: string, autoFillMeta: boolean) => {
    setFormulaPreset(preset);
    if (preset === "custom") {
      return;
    }
    const slug = slugValue.trim() || "geburtsdatum";
    setSourceSlug(slug);
    setFormula(`${preset}(${slug})`);
    setTemporalMode("snapshot");

    if (preset === "age_text" || preset === "month_name") {
      setValueType("text");
      if (autoFillMeta) setUnit("");
    } else {
      setValueType("number");
      if (autoFillMeta) {
        if (preset === "age") setUnit(tx("Jahre", "years"));
        else if (preset === "year" || preset === "month") setUnit("");
        else setUnit(tx("Tage", "days"));
      }
    }

    if (autoFillMeta && !editing && !title.trim()) {
      if (preset === "age" || preset === "age_text") {
        setTitle(tx("Alter", "Age"));
        setIcon("🎂");
      } else if (preset === "days_until_anniversary") {
        setTitle(tx("Nächster Geburtstag", "Next birthday"));
        setIcon("⏳");
      } else if (preset === "days_since") {
        setTitle(tx("Tage seit", "Days since"));
        setIcon("📅");
      } else if (preset === "days_until") {
        setTitle(tx("Tage bis", "Days until"));
        setIcon("⏳");
      }
    }
  };

  const handleToggleComputed = (checked: boolean) => {
    setIsComputed(checked);
    setError(null);
    if (checked) {
      setTemporalMode("snapshot");
      if (!formula.trim()) {
        const slug = pickDefaultDateSlug(allPredicates);
        applyPreset("age", slug, !editing);
      }
    }
  };

  const toggleDefaultType = (typeId: string) => {
    setDefaultTypeIds((prev) =>
      prev.includes(typeId) ? prev.filter((id) => id !== typeId) : [...prev, typeId],
    );
  };

  const toggleTargetType = (typeId: string) => {
    setTargetTypeIds((prev) =>
      prev.includes(typeId) ? prev.filter((id) => id !== typeId) : [...prev, typeId],
    );
  };

  const workspaceModel = useMemo(() => resolveWorkspaceModel(types), [types]);

  const parsedCurrentFormula = useMemo(() => parsePresetFromFormula(formula), [formula]);

  const depAnalysis = useMemo(() => {
    if (!isComputed || !formula.trim() || defaultTypeIds.length === 0) {
      return { byType: [], autoFixByPred: [] };
    }
    return analyzeFormulaDependenciesForTypes(
      formula,
      defaultTypeIds,
      allPredicates,
      editing?.id,
    );
  }, [isComputed, formula, defaultTypeIds, allPredicates, editing?.id]);

  const handleAddSourceToTypes = async (sourcePred: PredicateDef, addTypeIds: string[]) => {
    if (fixingDepId || addTypeIds.length === 0) return;
    setFixingDepId(`${sourcePred.id}:${addTypeIds.join(",")}`);
    setError(null);
    try {
      const nextIds = Array.from(new Set([...getPredicateDefaultTypeIds(sourcePred), ...addTypeIds]));
      await onUpdate({ id: sourcePred.id, defaultForTypeIds: nextIds });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setFixingDepId(null);
    }
  };

  const handleAddFallbackDateSlug = (extraSlug: string) => {
    if (!DATE_PRESETS.includes(formulaPreset)) return;
    const baseSlugs =
      parsedCurrentFormula.slugs.length > 0
        ? parsedCurrentFormula.slugs
        : [sourceSlug.trim() || "geburtsdatum"];
    const nextSlugs = baseSlugs.includes(extraSlug) ? baseSlugs : [...baseSlugs, extraSlug];
    setFormula(buildDatePresetFormula(formulaPreset, nextSlugs));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || saving) return;
    if (isComputed && !formula.trim()) {
      setError(tx("Bitte eine Formel auswählen oder eingeben.", "Please select or enter a formula."));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const isRel = valueType === "entity_ref" && !isComputed;
      const isSelectType = (valueType === "select" || valueType === "multi_select") && !isComputed;
      const effectiveMode: TemporalMode = isComputed
        ? "snapshot"
        : isRel && cardinality === "many"
          ? "snapshot"
          : temporalMode;
      if (editing) {
        await onUpdate({
          id: editing.id,
          title: title.trim(),
          icon: icon.trim() || "⚡",
          valueType,
          temporalMode: effectiveMode,
          unit: unit.trim(),
          defaultForTypeIds: defaultTypeIds,
          targetTypeIds: isRel ? targetTypeIds : [],
          formula: isComputed ? formula.trim() : "",
          inverseLabel: isRel ? inverseLabel.trim() : "",
          cardinality: isRel ? cardinality : "",
          showAsTab: !isComputed ? showAsTab : false,
          hideWhenEmpty,
          options: isSelectType ? selectOptions : [],
        });
      } else {
        await onCreate({
          title: title.trim(),
          icon: icon.trim() || "⚡",
          valueType,
          temporalMode: effectiveMode,
          unit: unit.trim() || undefined,
          defaultForTypeIds: defaultTypeIds,
          targetTypeIds: isRel ? targetTypeIds : undefined,
          formula: isComputed ? formula.trim() : undefined,
          inverseLabel: isRel && inverseLabel.trim() ? inverseLabel.trim() : undefined,
          cardinality: isRel ? cardinality : undefined,
          showAsTab: !isComputed ? showAsTab : undefined,
          hideWhenEmpty: hideWhenEmpty || undefined,
          options: isSelectType && selectOptions.length > 0 ? selectOptions : undefined,
        });
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const isDatePreset = DATE_PRESETS.includes(formulaPreset);

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={editing ? tx("Eigenschaft bearbeiten", "Edit property") : tx("Neue Eigenschaft definieren", "Define new property")}
    >
      <form onSubmit={handleSubmit}>
        <div className="dialog-body">
          {error && (
            <div className="sync-banner" data-kind="err" style={{ marginBlockEnd: "0.75rem" }}>
              <span>{error}</span>
            </div>
          )}

          {/* Dynamic / Computed Property Toggle & Builder */}
          <div className="formula-builder-box">
            <label className="formula-toggle-row">
              <input
                type="checkbox"
                checked={isComputed}
                onChange={(e) => handleToggleComputed(e.target.checked)}
              />
              <span className="formula-toggle-title">
                <Sparkles size={14} />
                {tx("Dynamisch berechnet (ƒx Formel)", "Dynamically computed (ƒx formula)")}
              </span>
            </label>
            <p className="formula-toggle-hint">
              {tx(
                "Berechnet den Wert automatisch aus anderen Eigenschaften desselben Objekts (z. B. Alter aus Geburtsdatum) — immer aktuell, ohne manuelle Eingabe.",
                "Automatically computes the value from other properties of the same object (e.g. age from birthday) — always up to date, read-only.",
              )}
            </p>

            {isComputed && (
              <div className="formula-builder-fields">
                <div className="field">
                  <label htmlFor="pred-formula-preset">{tx("Vorlage", "Preset")}</label>
                  <select
                    id="pred-formula-preset"
                    className="select"
                    value={formulaPreset}
                    onChange={(e) => {
                      const next = e.target.value as FormulaPreset;
                      applyPreset(next, sourceSlug, true);
                    }}
                  >
                    <option value="age">{tx("🎂 Alter in Jahren (aus Datum)", "🎂 Age in years (from date)")}</option>
                    <option value="age_text">{tx("🎂 Alter als Text (Jahre & Monate)", "🎂 Age as text (years & months)")}</option>
                    <option value="days_until_anniversary">{tx("⏳ Tage bis nächster Geburtstag / Jahrestag", "⏳ Days until next birthday / anniversary")}</option>
                    <option value="days_since">{tx("📅 Tage seit Datum", "📅 Days since date")}</option>
                    <option value="days_until">{tx("⏳ Tage bis Datum", "⏳ Days until date")}</option>
                    <option value="year">{tx("🗓️ Jahr (aus Datum)", "🗓️ Year (from date)")}</option>
                    <option value="month">{tx("📆 Monat als Zahl (1–12, aus Datum)", "📆 Month number (1–12, from date)")}</option>
                    <option value="month_name">{tx("📆 Monatsname (aus Datum)", "📆 Month name (from date)")}</option>
                    <option value="custom">{tx("🧮 Eigene Rechenformel", "🧮 Custom math formula")}</option>
                  </select>
                </div>

                {isDatePreset && (
                  <div className="field">
                    <label htmlFor="pred-formula-source">{tx("Quell-Eigenschaft (Datum)", "Source property (date)")}</label>
                    {datePredicates.length > 0 ? (
                      <select
                        id="pred-formula-source"
                        className="select"
                        value={
                          datePredicates.some((p) => p.slug === sourceSlug)
                            ? sourceSlug
                            : "__custom__"
                        }
                        onChange={(e) => {
                          if (e.target.value === "__custom__") return;
                          const nextPrimary = e.target.value;
                          setSourceSlug(nextPrimary);
                          const tail = parsedCurrentFormula.slugs.slice(1).filter((s) => s !== nextPrimary);
                          if (tail.length > 0) {
                            setFormula(buildDatePresetFormula(formulaPreset, [nextPrimary, ...tail]));
                          } else {
                            applyPreset(formulaPreset, nextPrimary, false);
                          }
                        }}
                      >
                        {datePredicates.map((p) => (
                          <option key={p.id} value={p.slug}>
                            {p.icon} {p.title} (.{p.slug})
                          </option>
                        ))}
                        {!datePredicates.some((p) => p.slug === sourceSlug) && (
                          <option value="__custom__">.{sourceSlug}</option>
                        )}
                      </select>
                    ) : (
                      <input
                        id="pred-formula-source"
                        className="input"
                        value={sourceSlug}
                        onChange={(e) => applyPreset(formulaPreset, e.target.value, false)}
                        placeholder="geburtsdatum"
                      />
                    )}
                  </div>
                )}

                {isDatePreset && datePredicates.length > 1 && (
                  <div className="field field-full">
                    <label>
                      {tx(
                        "Weitere Datums-Fallbacks für andere Typen ergänzen (coalesce)",
                        "Add fallback date properties for other types (coalesce)",
                      )}
                    </label>
                    <div className="formula-slug-chips">
                      {datePredicates
                        .filter((p) => !parsedCurrentFormula.slugs.includes(p.slug))
                        .slice(0, 12)
                        .map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            className="pill pill-toggle"
                            title={tx(
                              `Als Fallback in coalesce(...) ergänzen (.${p.slug})`,
                              `Add as fallback in coalesce(...) (.${p.slug})`,
                            )}
                            onClick={() => handleAddFallbackDateSlug(p.slug)}
                          >
                            <span>+ {p.icon}</span>
                            <span>{p.title}</span>
                          </button>
                        ))}
                    </div>
                  </div>
                )}

                <div className="field field-full">
                  <label htmlFor="pred-formula-expr">{tx("Formel", "Formula")}</label>
                  <input
                    id="pred-formula-expr"
                    className="input formula-code-input"
                    value={formula}
                    onChange={(e) => {
                      setFormula(e.target.value);
                      const parsed = parsePresetFromFormula(e.target.value);
                      setFormulaPreset(parsed.preset);
                      if (parsed.slug) setSourceSlug(parsed.slug);
                    }}
                    placeholder="age(geburtsdatum)"
                    spellCheck={false}
                    required={isComputed}
                  />
                  <span className="formula-syntax-hint">
                    {tx(
                      "Funktionen: age(slug), age_text(slug), days_until_anniversary(slug), days_since(slug), days_until(slug), year(slug), month(slug), month_name(slug), coalesce(a, b, …), round(x, 2), abs(x), min(a, b), max(a, b) sowie + - * /",
                      "Functions: age(slug), age_text(slug), days_until_anniversary(slug), days_since(slug), days_until(slug), year(slug), month(slug), month_name(slug), coalesce(a, b, …), round(x, 2), abs(x), min(a, b), max(a, b) plus + - * /",
                    )}
                  </span>
                </div>

                {formulaPreset === "custom" && formulaRefPredicates.length > 0 && (
                  <div className="field field-full">
                    <label>{tx("Eigenschaften einfügen (Klick)", "Insert property slug (click)")}</label>
                    <div className="formula-slug-chips">
                      {formulaRefPredicates.slice(0, 16).map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          className="pill pill-toggle"
                          title={`${p.title} (.${p.slug})`}
                          onClick={() =>
                            setFormula((prev) =>
                              prev.trim() ? `${prev.trim()} ${p.slug}` : p.slug,
                            )
                          }
                        >
                          <span>{p.icon}</span>
                          <span>{p.slug}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="form-grid">
            <div className="field field-full">
              <label htmlFor="pred-title">{tx("Name der Eigenschaft", "Property name")}</label>
              <input
                id="pred-title"
                className="input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={
                  isComputed
                    ? tx("z. B. Alter, Tage bis Geburtstag, Gesamtpreis…", "e.g. Age, Days until birthday, Total price…")
                    : tx("z. B. Gewicht, Blutdruck, Futter, Kosten…", "e.g. Weight, Blood pressure, Food, Cost…")
                }
                required
                autoFocus
              />
            </div>
            <div className="field field-full">
              <label>{tx("Icon", "Icon")}</label>
              <EmojiPicker value={icon} onChange={setIcon} />
            </div>
            <div className="field">
              <label htmlFor="pred-unit">{tx("Einheit (optional)", "Unit (optional)")}</label>
              <input
                id="pred-unit"
                className="input"
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                placeholder={isComputed ? tx("Jahre, Tage, €…", "years, days, €…") : "kg, g, min, €, km…"}
              />
            </div>
            <div className="field">
              <label htmlFor="pred-type">{tx("Wertetyp", "Value type")}</label>
              <select
                id="pred-type"
                className="select"
                value={valueType}
                onChange={(e) => setValueType(e.target.value as ValueType)}
              >
                <option value="number">{tx("Zahl (z. B. 41, 11.4)", "Number (e.g. 41, 11.4)")}</option>
                <option value="text">{tx("Text", "Text")}</option>
                {!isComputed && <option value="date">{tx("Datum (JJJJ-MM-TT)", "Date (YYYY-MM-DD)")}</option>}
                {!isComputed && <option value="time">{tx("Uhrzeit (HH:MM)", "Time (HH:MM)")}</option>}
                {!isComputed && <option value="datetime">{tx("Datum & Uhrzeit", "Date & Time")}</option>}
                <option value="boolean">{tx("Ja / Nein", "Yes / No")}</option>
                {!isComputed && <option value="select">{tx("Auswahl (farbige Optionen)", "Select (colored options)")}</option>}
                {!isComputed && <option value="multi_select">{tx("Mehrfachauswahl (Tags)", "Multi-Select (tags)")}</option>}
                {!isComputed && <option value="url">{tx("Link / URL", "Link / URL")}</option>}
                {!isComputed && <option value="email">{tx("E-Mail", "Email")}</option>}
                {!isComputed && <option value="phone">{tx("Telefon", "Phone")}</option>}
                {!isComputed && <option value="rating">{tx("Bewertung (1–5 ★)", "Rating (1–5 ★)")}</option>}
                {!isComputed && <option value="entity_ref">{tx("Objekt-Verweis (Relation)", "Object reference (Relation)")}</option>}
              </select>
            </div>
            {!isComputed && (
              <div className="field field-full">
                <label htmlFor="pred-mode">{tx("Zeitliches Verhalten", "Temporal behavior")}</label>
                <select
                  id="pred-mode"
                  className="select"
                  value={temporalMode}
                  onChange={(e) => setTemporalMode(e.target.value as TemporalMode)}
                >
                  <option value="fixed">{tx("Fixwert (einmalig, z. B. Geburtsdatum, Kaufpreis, Seriennummer)", "Fixed value (single, e.g. birthday, price, serial)")}</option>
                  <option value="timeseries">{tx("Zeitreihe (Messwerte mit Trend-Diagramm, z. B. Gewicht)", "Time series (measurements with chart, e.g. weight)")}</option>
                  <option value="cumulative">{tx("Tagessumme (addiert sich pro Tag, z. B. Futter, Wasser, Gassi)", "Daily total (sums per day, e.g. food, water, walk)")}</option>
                  <option value="snapshot">{tx("Zustand (veränderlicher Status mit Historie, z. B. Adresse, Beruf)", "Status (changeable value with history, e.g. address, job)")}</option>
                  <option value="event">{tx("Ereignis (einzelne Vorfälle in der Timeline)", "Event (discrete occurrences in the timeline)")}</option>
                </select>
              </div>
            )}
            {!isComputed && (valueType === "select" || valueType === "multi_select") && (
              <div className="field field-full">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.4rem", flexWrap: "wrap" }}>
                  <label>{tx("Farbige Auswahl-Optionen", "Colored select options")}</label>
                  <div style={{ display: "flex", gap: "0.25rem", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        setSelectOptions([
                          { label: tx("Offen", "Open"), color: "#3b82f6" },
                          { label: tx("In Arbeit", "In Progress"), color: "#f59e0b" },
                          { label: tx("Wartet", "Waiting"), color: "#8b5cf6" },
                          { label: tx("Erledigt", "Done"), color: "#10b981" },
                        ])
                      }
                    >
                      {tx("+ Status-Vorlage", "+ Status preset")}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        setSelectOptions([
                          { label: tx("Hoch", "High"), color: "#ef4444" },
                          { label: tx("Mittel", "Medium"), color: "#f59e0b" },
                          { label: tx("Niedrig", "Low"), color: "#64748b" },
                        ])
                      }
                    >
                      {tx("+ Priorität", "+ Priority")}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        setSelectOptions([
                          { label: "E-Mail", color: "#3b82f6" },
                          { label: "WhatsApp", color: "#10b981" },
                          { label: tx("Telefon", "Phone"), color: "#f59e0b" },
                          { label: tx("Brief", "Letter"), color: "#8b5cf6" },
                          { label: tx("Persönlich", "In person"), color: "#06b6d4" },
                        ])
                      }
                    >
                      {tx("+ Kanal", "+ Channel")}
                    </button>
                  </div>
                </div>

                {selectOptions.length > 0 && (
                  <div className="pred-options-list">
                    {selectOptions.map((opt, idx) => (
                      <div key={`${opt.label}-${idx}`} className="pred-option-row">
                        <button
                          type="button"
                          className="pred-option-color-btn"
                          style={{ backgroundColor: opt.color || SELECT_COLOR_PALETTE[idx % SELECT_COLOR_PALETTE.length] }}
                          title={tx("Farbe wechseln", "Cycle color")}
                          onClick={() => {
                            const curIdx = SELECT_COLOR_PALETTE.indexOf(opt.color || "");
                            const nextColor = SELECT_COLOR_PALETTE[(curIdx + 1) % SELECT_COLOR_PALETTE.length];
                            setSelectOptions((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, color: nextColor } : item)),
                            );
                          }}
                        />
                        <input
                          type="text"
                          className="input pred-option-label-input"
                          value={opt.label}
                          onChange={(e) => {
                            const nextLabel = e.target.value;
                            setSelectOptions((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, label: nextLabel } : item)),
                            );
                          }}
                        />
                        <button
                          type="button"
                          className="icon-btn"
                          onClick={() => setSelectOptions((prev) => prev.filter((_, i) => i !== idx))}
                          title={tx("Option entfernen", "Remove option")}
                          aria-label={tx("Option entfernen", "Remove option")}
                        >
                          <X size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="pred-option-add-row">
                  <button
                    type="button"
                    className="pred-option-color-btn"
                    style={{ backgroundColor: newOptColor }}
                    title={tx("Farbe für neue Option wählen", "Pick color for new option")}
                    onClick={() => {
                      const curIdx = SELECT_COLOR_PALETTE.indexOf(newOptColor);
                      setNewOptColor(SELECT_COLOR_PALETTE[(curIdx + 1) % SELECT_COLOR_PALETTE.length]);
                    }}
                  />
                  <input
                    type="text"
                    className="input"
                    value={newOptLabel}
                    onChange={(e) => setNewOptLabel(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && newOptLabel.trim()) {
                        e.preventDefault();
                        const trimmed = newOptLabel.trim();
                        if (!selectOptions.some((o) => o.label.toLowerCase() === trimmed.toLowerCase())) {
                          const nextList = [...selectOptions, { label: trimmed, color: newOptColor }];
                          setSelectOptions(nextList);
                          setNewOptColor(SELECT_COLOR_PALETTE[nextList.length % SELECT_COLOR_PALETTE.length]);
                        }
                        setNewOptLabel("");
                      }
                    }}
                    placeholder={tx("Neue Option eingeben + Enter…", "New option + Enter…")}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={!newOptLabel.trim()}
                    onClick={() => {
                      const trimmed = newOptLabel.trim();
                      if (!trimmed) return;
                      if (!selectOptions.some((o) => o.label.toLowerCase() === trimmed.toLowerCase())) {
                        const nextList = [...selectOptions, { label: trimmed, color: newOptColor }];
                        setSelectOptions(nextList);
                        setNewOptColor(SELECT_COLOR_PALETTE[nextList.length % SELECT_COLOR_PALETTE.length]);
                      }
                      setNewOptLabel("");
                    }}
                  >
                    <Plus size={13} />
                    <span>{tx("Hinzufügen", "Add")}</span>
                  </button>
                </div>
              </div>
            )}
            {!isComputed && valueType === "entity_ref" && (
              <div className="field field-full">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.4rem", flexWrap: "wrap" }}>
                  <label>{tx("Ziel-Typen für Verknüpfung (leer = alle Objekte)", "Target types for relation (empty = all objects)")}</label>
                  <div style={{ display: "flex", gap: "0.3rem" }}>
                    {workspaceModel.contactTypeIds.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setTargetTypeIds(workspaceModel.contactTypeIds)}
                        title={tx("Alle Kontakt-Typen (z. B. Person, Firma) übernehmen", "Select all contact types (e.g. Person, Company)")}
                      >
                        {tx("👤 Alle Kontakt-Typen", "👤 All contact types")}
                      </button>
                    )}
                    {targetTypeIds.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setTargetTypeIds([])}
                      >
                        {tx("Alle erlauben", "Allow all")}
                      </button>
                    )}
                  </div>
                </div>
                {types.length === 0 ? (
                  <span style={{ fontSize: "0.8rem", color: "var(--text-faint)" }}>
                    {tx("Noch keine Typen angelegt.", "No types created yet.")}
                  </span>
                ) : (
                  <div className="type-pills">
                    {types.map((t) => {
                      const active = targetTypeIds.includes(t.id);
                      return (
                        <button
                          key={t.id}
                          type="button"
                          className={active ? "pill pill-active" : "pill pill-toggle"}
                          onClick={() => toggleTargetType(t.id)}
                        >
                          <span>{t.icon}</span>
                          <span>{t.title}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="form-grid" style={{ marginBlockStart: "0.65rem" }}>
                  <div className="field">
                    <label htmlFor="pred-inverse-label">
                      {tx("Inverses Label (Rückrichtung, optional)", "Inverse label (reverse direction, optional)")}
                    </label>
                    <input
                      id="pred-inverse-label"
                      className="input"
                      value={inverseLabel}
                      onChange={(e) => setInverseLabel(e.target.value)}
                      placeholder={tx("z. B. ist Besitzer von, Hunde, Projekte…", "e.g. owns, dogs, projects…")}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="pred-cardinality">{tx("Kardinalität", "Cardinality")}</label>
                    <select
                      id="pred-cardinality"
                      className="select"
                      value={cardinality}
                      onChange={(e) => setCardinality(e.target.value === "many" ? "many" : "one")}
                    >
                      <option value="one">{tx("1:1 / N:1 — Einzelverweis (z. B. Hund → Besitzer)", "1:1 / N:1 — Single link (e.g. Dog → Owner)")}</option>
                      <option value="many">{tx("1:N / M:N — Mehrfachverknüpfung (mehrere Ziele)", "1:N / M:N — Multi-link (multiple targets)")}</option>
                    </select>
                  </div>
                </div>
              </div>
            )}
            {!isComputed && (
              <div className="field field-full">
                <label className="type-role-check" style={{ margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={showAsTab}
                    onChange={(e) => setShowAsTab(e.target.checked)}
                  />
                  <span>
                    <strong>
                      {valueType === "entity_ref"
                        ? tx("Als eigenen Tab auf Quell- & Ziel-Objekten anzeigen", "Show as dedicated tab on source & target objects")
                        : tx("Verlauf als eigenen Tab auf Objekten anzeigen", "Show property history as a dedicated tab on objects")}
                    </strong>
                    <small>
                      {valueType === "entity_ref"
                        ? tx(
                            "Blendet verknüpfte Objekte direkt als eigenen Tab (mit aufklappbaren Live-Karten & Direkt-Verknüpfen) ein — genau wie Journal → Kommunikation.",
                            "Shows linked objects as their own tab (with expandable live cards & quick linking) — just like Journal → Communication.",
                          )
                        : tx(
                            "Zeigt eine chronologische Liste & Schnelleingabe dieser Eigenschaft als eigenen Tab direkt am Objekt (z. B. Beobachtungen oder Futtermenge).",
                            "Shows a chronological list & quick entry for this property as its own tab directly on objects (e.g. Observations or Food amount).",
                          )}
                    </small>
                  </span>
                </label>
              </div>
            )}
            <div className="field field-full">
              <label className="type-role-check" style={{ margin: 0 }}>
                <input
                  type="checkbox"
                  checked={hideWhenEmpty}
                  onChange={(e) => setHideWhenEmpty(e.target.checked)}
                />
                <span>
                  <strong>
                    {tx(
                      "Bei leerem Wert auf Objekten ausblenden",
                      "Hide on objects while empty",
                    )}
                  </strong>
                  <small>
                    {tx(
                      "Blendet diese Eigenschaft auf Objekten und beim Neuanlegen aus, solange kein Wert gesetzt ist (z. B. Sterbedatum, Kündigungsdatum). Über „+ Eigenschaft erfassen“ oder die Suche bleibt sie jederzeit hinzufügbar.",
                      'Hides this property on objects and in the creation dialog while unset (e.g. Date of death, Cancellation date). Always remains available via "+ Record property" or search.',
                    )}
                  </small>
                </span>
              </label>
            </div>
            <div className="field field-full">
              <label>{tx("Standard-Eigenschaft für Typen (Mehrfachauswahl möglich)", "Default property for types (multi-select)")}</label>
              {types.length === 0 ? (
                <span style={{ fontSize: "0.8rem", color: "var(--text-faint)" }}>
                  {tx("Noch keine Typen angelegt.", "No types created yet.")}
                </span>
              ) : (
                <div className="type-pills">
                  {types.map((t) => {
                    const active = defaultTypeIds.includes(t.id);
                    return (
                      <button
                        key={t.id}
                        type="button"
                        className={active ? "pill pill-active" : "pill pill-toggle"}
                        onClick={() => toggleDefaultType(t.id)}
                      >
                        <span>{t.icon}</span>
                        <span>{t.title}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {isComputed && depAnalysis.byType.length > 0 && (
                <div className="formula-dep-notice" data-kind="warn">
                  <div className="formula-dep-notice-head">
                    <AlertTriangle size={14} />
                    <strong>
                      {tx(
                        "Fehlende Quell-Eigenschaft bei zugewiesenen Typen",
                        "Missing source property on assigned types",
                      )}
                    </strong>
                  </div>
                  <ul className="formula-dep-list">
                    {depAnalysis.byType.map(({ typeId, analysis }) => {
                      const t = types.find((x) => x.id === typeId);
                      if (!t) return null;
                      return (
                        <li key={typeId} className="formula-dep-item">
                          <span>
                            <strong>
                              {t.icon} {t.title}:
                            </strong>{" "}
                            {analysis.missingGroups
                              .map((g) => {
                                if (g.candidates.length > 0) {
                                  const names = g.candidates.map((c) => `${c.icon} ${c.title}`);
                                  return names.length === 1
                                    ? tx(`fehlt ${names[0]}`, `missing ${names[0]}`)
                                    : tx(
                                        `fehlt eine von: ${names.join(" / ")}`,
                                        `needs one of: ${names.join(" / ")}`,
                                      );
                                }
                                return tx(
                                  `unbekannter Slug: .${g.unresolvedSlugs.join(", .")}`,
                                  `unknown slug: .${g.unresolvedSlugs.join(", .")}`,
                                );
                              })
                              .join("; ")}
                          </span>
                          {analysis.choiceGroups.length > 0 && (
                            <span className="formula-dep-actions">
                              {analysis.choiceGroups.flatMap((g) => g.candidates).map((cand) => (
                                <button
                                  key={`${typeId}-${cand.id}`}
                                  type="button"
                                  className="btn btn-sm"
                                  disabled={Boolean(fixingDepId)}
                                  onClick={() => handleAddSourceToTypes(cand, [typeId])}
                                >
                                  + {cand.icon} {cand.title}
                                </button>
                              ))}
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  {depAnalysis.autoFixByPred.length > 0 && (
                    <div className="formula-dep-actions" style={{ marginBlockStart: "0.45rem" }}>
                      {depAnalysis.autoFixByPred.map(({ pred, missingTypeIds }) => (
                        <button
                          key={pred.id}
                          type="button"
                          className="btn btn-sm"
                          disabled={Boolean(fixingDepId)}
                          onClick={() => handleAddSourceToTypes(pred, missingTypeIds)}
                        >
                          <Sparkles size={12} />
                          {tx(
                            `${pred.icon} ${pred.title} bei ${missingTypeIds.length === 1 ? "diesem Typ" : `allen ${missingTypeIds.length} Typen`} ergänzen`,
                            `Add ${pred.icon} ${pred.title} to ${missingTypeIds.length === 1 ? "this type" : `all ${missingTypeIds.length} types`}`,
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                  <p className="formula-dep-footnote">
                    {tx(
                      "Hinweis: Bestehende gespeicherte Werte auf Alt-Objekten ohne Quell-Datum bleiben automatisch als Fallback sichtbar.",
                      "Note: Existing stored values on legacy objects without a source date remain visible automatically as a fallback.",
                    )}
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="dialog-footer">
          {editing && (
            <button
              type="button"
              className="btn btn-danger-solid"
              style={{ marginInlineEnd: "auto" }}
              onClick={async () => {
                const id = editing.id;
                onClose();
                await onDelete(id);
              }}
            >
              <Trash2 size={14} />
              {tx("Löschen", "Delete")}
            </button>
          )}
          <button type="button" className="btn" onClick={onClose}>
            {tx("Abbrechen", "Cancel")}
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving || !title.trim()}>
            {editing ? tx("Änderungen speichern", "Save changes") : tx("Eigenschaft anlegen", "Create property")}
          </button>
        </div>
      </form>
    </ModalDialog>
  );
}
