import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Download, Pencil, Plus, Trash2 } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type {
  EntityListItem,
  EntityRefBadge,
  PropertySummary,
  RecordFactInput,
  SeriesPoint,
  UpdateFactInput,
} from "../types";
import {
  downloadTextFile,
  formatDateTime,
  formatFactValue,
  formatNumber,
  formatShortDate,
  parseNumericFactInput,
  temporalModeLabel,
  toLocalDateTimeInputValue,
  toLocalDayKey,
} from "../utils/format";
import {
  htmlInputTypeForValueType,
  nowLocalDateTimeValue,
  nowTimeHHMM,
  valueTypePlaceholder,
} from "../utils/valueTypes";
import { EntityPicker } from "./EntityPicker";
import { FactEditInlineForm } from "./FactEditInlineForm";
import { ModalDialog } from "./ModalDialog";
import { RatingStarsInput } from "./RatingStarsInput";
import { SelectValueInput } from "./SelectValueInput";

type ChartRangeKey = "30d" | "90d" | "1y" | "all";
type ChartDisplayMode = "line" | "bar" | "delta";

const CHART_MODE_KEY = "seshat_chart_mode_v1";

function loadChartMode(predId: string, defaultMode: ChartDisplayMode): ChartDisplayMode {
  try {
    const raw = localStorage.getItem(CHART_MODE_KEY);
    if (!raw) return defaultMode;
    const map = JSON.parse(raw) as Record<string, string>;
    const saved = map[predId];
    if (saved === "line" || saved === "bar" || saved === "delta") return saved;
  } catch {
    // ignore
  }
  return defaultMode;
}

function saveChartMode(predId: string, mode: ChartDisplayMode): void {
  try {
    const raw = localStorage.getItem(CHART_MODE_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    map[predId] = mode;
    localStorage.setItem(CHART_MODE_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

interface TimeSeriesDialogProps {
  open: boolean;
  subjectId: string;
  subjectTitle: string;
  summary: PropertySummary | null;
  allSummaries?: PropertySummary[];
  allEntities?: EntityListItem[];
  allTypes?: EntityRefBadge[];
  onClose: () => void;
  onRecordFact: (input: RecordFactInput) => Promise<void>;
  onUpdateFact?: (input: UpdateFactInput) => Promise<void>;
  onRetractFact: (factId: string) => Promise<void>;
  onToggleShowAsTab?: (predicateId: string, next: boolean) => Promise<void>;
}

export function TimeSeriesDialog({
  open,
  subjectId,
  subjectTitle,
  summary,
  allSummaries = [],
  allEntities = [],
  allTypes = [],
  onClose,
  onRecordFact,
  onUpdateFact,
  onRetractFact,
  onToggleShowAsTab,
}: TimeSeriesDialogProps) {
  const { tx } = useI18n();
  const [valueInput, setValueInput] = useState("");
  const [boolInput, setBoolInput] = useState("true");
  const [entityRefId, setEntityRefId] = useState("");
  const [observedInput, setObservedInput] = useState(() => toLocalDateTimeInputValue());
  const [noteInput, setNoteInput] = useState("");
  const [hovered, setHovered] = useState<SeriesPoint | null>(null);
  const [saving, setSaving] = useState(false);
  const [editingFactId, setEditingFactId] = useState<string | null>(null);
  const [togglingTab, setTogglingTab] = useState(false);
  const [chartRange, setChartRange] = useState<ChartRangeKey>("all");
  const [chartMode, setChartMode] = useState<ChartDisplayMode>("line");
  const [comparePredId, setComparePredId] = useState<string>("");

  const summaryPredicateId = summary?.predicate.id ?? "";
  const summaryTemporalMode = summary?.predicate.temporalMode ?? "timeseries";
  useEffect(() => {
    if (!open) return;
    setObservedInput(toLocalDateTimeInputValue());
    setValueInput("");
    setEntityRefId("");
    setNoteInput("");
    setHovered(null);
    setEditingFactId(null);
    setChartRange("all");
    setComparePredId("");
    const defMode: ChartDisplayMode = summaryTemporalMode === "cumulative" ? "bar" : "line";
    setChartMode(summaryPredicateId ? loadChartMode(summaryPredicateId, defMode) : defMode);
  }, [open, summaryPredicateId, summaryTemporalMode, subjectId]);

  const filteredPoints = useMemo(() => {
    const pts = summary?.sparkline ?? [];
    if (chartRange === "all" || pts.length === 0) return pts;
    const days = chartRange === "30d" ? 30 : chartRange === "90d" ? 90 : 365;
    const cutoff = Date.now() - days * 86_400_000;
    const subset = pts.filter((p) => {
      const ms = new Date(p.observedAt).getTime();
      return !Number.isNaN(ms) && ms >= cutoff;
    });
    return subset.length > 0 ? subset : pts;
  }, [summary?.sparkline, chartRange]);

  const deltaStats = useMemo(() => {
    if (filteredPoints.length < 2) {
      return {
        points: [] as SeriesPoint[],
        totalDelta: 0,
        dailyAvg: null as number | null,
        yearlyProj: null as number | null,
        lastDelta: null as number | null,
        lastDays: null as number | null,
      };
    }
    const deltaPts: SeriesPoint[] = [];
    let totalDelta = 0;
    let totalDays = 0;
    let lastDelta: number | null = null;
    let lastDays: number | null = null;
    for (let i = 1; i < filteredPoints.length; i += 1) {
      const prev = filteredPoints[i - 1];
      const cur = filteredPoints[i];
      const diff = cur.value - prev.value;
      if (diff < 0) continue; // skip meter reset
      const prevMs = new Date(prev.observedAt).getTime();
      const curMs = new Date(cur.observedAt).getTime();
      const spanDays =
        !Number.isNaN(prevMs) && !Number.isNaN(curMs) && curMs > prevMs
          ? Math.max(0.04, (curMs - prevMs) / 86_400_000)
          : 1;
      totalDelta += diff;
      totalDays += spanDays;
      lastDelta = diff;
      lastDays = spanDays;
      const perDay = diff / spanDays;
      deltaPts.push({
        factId: cur.factId,
        observedAt: cur.observedAt,
        value: diff,
        note: `${Math.round(spanDays)} ${tx("Tage", "d")} · Ø ${formatNumber(perDay)}/${tx("Tag", "d")}`,
      });
    }
    const dailyAvg = totalDays > 0 ? totalDelta / totalDays : null;
    const yearlyProj = dailyAvg !== null ? dailyAvg * 365 : null;
    return { points: deltaPts, totalDelta, dailyAvg, yearlyProj, lastDelta, lastDays };
  }, [filteredPoints, tx]);

  const rangeStats = useMemo(() => {
    if (filteredPoints.length === 0) return null;
    const vals = filteredPoints.map((p) => p.value);
    const sum = vals.reduce((a, b) => a + b, 0);
    return {
      current: vals[vals.length - 1],
      avg: sum / vals.length,
      min: Math.min(...vals),
      max: Math.max(...vals),
      sum,
    };
  }, [filteredPoints]);

  const comparableSummaries = useMemo(
    () =>
      allSummaries.filter(
        (s) =>
          s.predicate.id !== summaryPredicateId &&
          (s.predicate.valueType === "number" || s.predicate.valueType === "rating") &&
          s.sparkline.length >= 2,
      ),
    [allSummaries, summaryPredicateId],
  );

  const compareSummary = useMemo(
    () => comparableSummaries.find((s) => s.predicate.id === comparePredId) ?? null,
    [comparableSummaries, comparePredId],
  );

  const comparePoints = useMemo(() => {
    if (!compareSummary) return [];
    const pts = compareSummary.sparkline;
    if (chartRange === "all") return pts;
    const days = chartRange === "30d" ? 30 : chartRange === "90d" ? 90 : 365;
    const cutoff = Date.now() - days * 86_400_000;
    const subset = pts.filter((p) => {
      const ms = new Date(p.observedAt).getTime();
      return !Number.isNaN(ms) && ms >= cutoff;
    });
    return subset.length > 0 ? subset : pts;
  }, [compareSummary, chartRange]);

  if (!summary) return null;
  const { predicate, sparkline, recentFacts } = summary;
  const isNumeric = predicate.valueType === "number";
  const isRating = predicate.valueType === "rating";
  const isText = predicate.valueType === "text";
  const isEntityRef = predicate.valueType === "entity_ref";
  const isBoolean = predicate.valueType === "boolean";
  const isTime = predicate.valueType === "time";
  const isDatetime = predicate.valueType === "datetime";
  const isSelect = predicate.valueType === "select" || predicate.valueType === "multi_select";
  const isComputed = Boolean(predicate.formula?.trim());
  const isFixed = predicate.temporalMode === "fixed";
  const accent = predicate.color || "var(--accent)";

  if (isComputed) {
    const computedDisplay = summary.latestFact
      ? formatFactValue(summary.latestFact, predicate)
      : "—";
    return (
      <ModalDialog
        open={open}
        onClose={onClose}
        title={`${predicate.icon} ${subjectTitle} · ${predicate.title} (ƒx)`}
      >
        <div className="dialog-body">
          <div className="formula-detail-card">
            <div className="formula-detail-value">{computedDisplay}</div>
            <div className="formula-detail-meta">
              <span className="prop-table-formula-badge">ƒx</span>
              <code>{predicate.formula}</code>
            </div>
            <p className="formula-toggle-hint" style={{ marginBlockStart: "0.5rem" }}>
              {tx(
                "Dieser Wert wird dynamisch aus den übrigen Eigenschaften dieses Objekts berechnet und bleibt automatisch aktuell. Um die Formel anzupassen, bearbeite die Eigenschaft unter „Eigenschaften“ oder „Typen“.",
                "This value is dynamically computed from this object's other properties and updates automatically. To change the formula, edit the property under Properties or Types.",
              )}
            </p>
          </div>
        </div>
        <div className="dialog-footer">
          <button type="button" className="btn btn-primary" onClick={onClose}>
            {tx("Schließen", "Close")}
          </button>
        </div>
      </ModalDialog>
    );
  }

  const effectiveTargetTypeIds =
    predicate.targetTypeIds && predicate.targetTypeIds.length > 0
      ? predicate.targetTypeIds
      : predicate.targetTypeId
        ? [predicate.targetTypeId]
        : [];
  const targetTypes = allTypes.filter((t) => effectiveTargetTypeIds.includes(t.id));
  const targetType =
    targetTypes.length > 0 ? { title: targetTypes.map((t) => t.title).join(" / ") } : null;
  const selectableEntities = allEntities.filter((e) => {
    if (e.id === subjectId) return false;
    if (effectiveTargetTypeIds.length > 0) {
      return e.types.some((t) => effectiveTargetTypeIds.includes(t.id));
    }
    return true;
  });

  const canSubmit = isBoolean
    ? true
    : isEntityRef
      ? Boolean(entityRefId)
      : isNumeric
        ? Boolean(valueInput.trim() || noteInput.trim())
        : Boolean(valueInput.trim());

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving || !canSubmit) return;
    setSaving(true);
    try {
      const observedIso = observedInput ? new Date(observedInput).toISOString() : undefined;
      if (isNumeric) {
        const parsed = parseNumericFactInput(valueInput, noteInput, predicate.unit);
        if (parsed.valueNumber === undefined && !parsed.note) return;
        await onRecordFact({
          subjectId,
          predicateId: predicate.id,
          valueNumber: parsed.valueNumber,
          observedAt: observedIso,
          note: parsed.note,
        });
      } else if (isRating) {
        const n = Math.max(1, Math.min(5, Math.round(Number(valueInput) || 0)));
        if (n <= 0) return;
        await onRecordFact({
          subjectId,
          predicateId: predicate.id,
          valueNumber: n,
          observedAt: observedIso,
          note: noteInput.trim() || undefined,
        });
      } else if (isBoolean) {
        await onRecordFact({
          subjectId,
          predicateId: predicate.id,
          valueBool: boolInput === "true",
          observedAt: observedIso,
          note: noteInput.trim() || undefined,
        });
      } else if (isEntityRef) {
        await onRecordFact({
          subjectId,
          predicateId: predicate.id,
          valueEntityId: entityRefId,
          observedAt: observedIso,
          note: noteInput.trim() || undefined,
        });
      } else {
        await onRecordFact({
          subjectId,
          predicateId: predicate.id,
          valueText: valueInput.trim(),
          observedAt: observedIso,
          note: noteInput.trim() || undefined,
        });
      }
      setValueInput("");
      setEntityRefId("");
      setNoteInput("");
      setObservedInput(toLocalDateTimeInputValue());
    } finally {
      setSaving(false);
    }
  };

  const handleExportCsv = async () => {
    const csv = await api.exportFactsCsv(subjectId, predicate.id);
    const today = toLocalDayKey(new Date());
    downloadTextFile(
      `${subjectTitle.toLowerCase()}-${predicate.slug}-${today}.csv`,
      csv,
      "text/csv;charset=utf-8",
    );
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={`${predicate.icon} ${subjectTitle} · ${predicate.title} (${temporalModeLabel(predicate.temporalMode)})`}
    >
      <div className="dialog-body">
        {(isNumeric || isRating) && !isFixed && (
          <div className="stats-strip">
            {chartMode === "delta" ? (
              <>
                <div className="stat-box">
                  <div className="stat-label">{tx("Gesamtverbrauch (Δ)", "Total delta (Δ)")}</div>
                  <div className="stat-val">
                    {deltaStats.points.length > 0
                      ? `+${formatNumber(deltaStats.totalDelta)} ${predicate.unit ?? ""}`
                      : "—"}
                  </div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">{tx("Ø pro Tag", "Avg / day")}</div>
                  <div className="stat-val">
                    {deltaStats.dailyAvg !== null
                      ? `${formatNumber(deltaStats.dailyAvg)} ${predicate.unit ?? ""}`
                      : "—"}
                  </div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">{tx("Hochrechnung / Jahr", "Est. / year")}</div>
                  <div className="stat-val">
                    {deltaStats.yearlyProj !== null
                      ? `${formatNumber(deltaStats.yearlyProj)} ${predicate.unit ?? ""}`
                      : "—"}
                  </div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">{tx("Letzter Abschnitt", "Last interval")}</div>
                  <div className="stat-val">
                    {deltaStats.lastDelta !== null
                      ? `+${formatNumber(deltaStats.lastDelta)} ${predicate.unit ?? ""}`
                      : "—"}
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="stat-box">
                  <div className="stat-label">{tx("Aktuell", "Current")}</div>
                  <div className="stat-val">
                    {rangeStats
                      ? `${formatNumber(rangeStats.current)} ${predicate.unit ?? ""}`
                      : summary.latestFact
                        ? formatFactValue(summary.latestFact, predicate)
                        : "—"}
                  </div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">{tx("Durchschnitt", "Average")}</div>
                  <div className="stat-val">
                    {rangeStats
                      ? `${formatNumber(rangeStats.avg)} ${predicate.unit ?? ""}`
                      : summary.avgValue !== null
                        ? `${formatNumber(summary.avgValue)} ${predicate.unit ?? ""}`
                        : "—"}
                  </div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">{tx("Minimum", "Min")}</div>
                  <div className="stat-val">
                    {rangeStats
                      ? `${formatNumber(rangeStats.min)} ${predicate.unit ?? ""}`
                      : summary.minValue !== null
                        ? `${formatNumber(summary.minValue)} ${predicate.unit ?? ""}`
                        : "—"}
                  </div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">{tx("Maximum", "Max")}</div>
                  <div className="stat-val">
                    {rangeStats
                      ? `${formatNumber(rangeStats.max)} ${predicate.unit ?? ""}`
                      : summary.maxValue !== null
                        ? `${formatNumber(summary.maxValue)} ${predicate.unit ?? ""}`
                        : "—"}
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {(isNumeric || isRating) && !isFixed && sparkline.length > 0 && (
          <div className="chart-panel">
            <div className="chart-controls-bar">
              <div className="seg-control" role="group" aria-label={tx("Darstellung", "Chart style")}>
                <button
                  type="button"
                  className={chartMode === "line" ? "seg-btn seg-btn-active" : "seg-btn"}
                  onClick={() => {
                    setChartMode("line");
                    saveChartMode(predicate.id, "line");
                    setHovered(null);
                  }}
                >
                  {tx("Linie", "Line")}
                </button>
                <button
                  type="button"
                  className={chartMode === "bar" ? "seg-btn seg-btn-active" : "seg-btn"}
                  onClick={() => {
                    setChartMode("bar");
                    saveChartMode(predicate.id, "bar");
                    setHovered(null);
                  }}
                >
                  {tx("Balken", "Bars")}
                </button>
                {sparkline.length >= 2 && (
                  <button
                    type="button"
                    className={chartMode === "delta" ? "seg-btn seg-btn-active" : "seg-btn"}
                    onClick={() => {
                      setChartMode("delta");
                      saveChartMode(predicate.id, "delta");
                      setHovered(null);
                    }}
                    title={tx(
                      "Zähler-Modus: Berechnet automatisch die Differenz (Verbrauch) zwischen aufeinanderfolgenden Messwerten",
                      "Meter mode: Automatically computes delta (consumption) between consecutive readings",
                    )}
                  >
                    {tx("Δ Zähler", "Δ Delta")}
                  </button>
                )}
              </div>

              <div className="seg-control" role="group" aria-label={tx("Zeitraum", "Time range")}>
                {(
                  [
                    ["30d", tx("30T", "30D")],
                    ["90d", tx("90T", "90D")],
                    ["1y", tx("1J", "1Y")],
                    ["all", tx("Alle", "All")],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={chartRange === key ? "seg-btn seg-btn-active" : "seg-btn"}
                    onClick={() => {
                      setChartRange(key);
                      setHovered(null);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {comparableSummaries.length > 0 && chartMode !== "delta" && (
                <select
                  className="select chart-compare-select"
                  value={comparePredId}
                  onChange={(e) => setComparePredId(e.target.value)}
                  aria-label={tx("Mit zweiter Eigenschaft vergleichen", "Compare with another property")}
                >
                  <option value="">{tx("+ Vergleichen…", "+ Compare…")}</option>
                  {comparableSummaries.map((cs) => (
                    <option key={cs.predicate.id} value={cs.predicate.id}>
                      {cs.predicate.icon} {cs.predicate.title}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div style={{ display: "flex", justifyContent: "space-between", marginBlockEnd: "0.45rem", fontSize: "0.8rem", gap: "0.5rem", flexWrap: "wrap" }}>
              <span style={{ color: "var(--text-muted)" }}>
                {chartMode === "delta"
                  ? `${tx("Verbrauch pro Abschnitt", "Consumption per interval")} (${deltaStats.points.length})`
                  : `${predicate.temporalMode === "cumulative" ? tx("Tagessummen", "Daily totals") : tx("Zeitverlauf", "Timeline")} (${filteredPoints.length} ${tx("Punkte", "points")})`}
                {compareSummary && chartMode !== "delta" && (
                  <span style={{ marginInlineStart: "0.5rem", color: "#ec4899", fontWeight: 600 }}>
                    ┄ {compareSummary.predicate.icon} {compareSummary.predicate.title}
                  </span>
                )}
              </span>
              <span style={{ fontWeight: 600 }}>
                {hovered
                  ? `${chartMode === "delta" ? "+" : ""}${formatNumber(hovered.value)} ${predicate.unit ?? ""} · ${formatDateTime(hovered.observedAt)}${hovered.note ? ` · ${hovered.note}` : ""}`
                  : tx("Punkt antippen/überfahren für Details", "Hover or tap a point for details")}
              </span>
            </div>
            {chartMode === "delta" && deltaStats.points.length === 0 ? (
              <div className="empty-state" style={{ padding: "1.2rem" }}>
                {tx(
                  "Mindestens 2 steigende Messwerte im gewählten Zeitraum für die Verbrauchs-Differenz erforderlich.",
                  "Need at least 2 increasing readings in the selected range to compute deltas.",
                )}
              </div>
            ) : (
              <DetailedChart
                points={chartMode === "delta" ? deltaStats.points : filteredPoints}
                displayMode={chartMode}
                color={accent}
                unit={predicate.unit}
                comparePoints={chartMode !== "delta" ? comparePoints : []}
                compareColor="#ec4899"
                onHover={setHovered}
              />
            )}
          </div>
        )}

        <form onSubmit={handleSubmit} className="chart-panel">
          <div className="section-bar" style={{ marginBlockEnd: "0.65rem" }}>
            <div className="section-title">
              {isFixed
                ? recentFacts.length > 0
                  ? tx("Fixwert korrigieren (ersetzt den bisherigen Wert)", "Edit fixed value (replaces current value)")
                  : tx("Fixwert festlegen", "Set fixed value")
                : tx("Neuen Eintrag erfassen (auch rückdatiert)", "Record new entry (supports backdating)")}
            </div>
            {onToggleShowAsTab && !isFixed && (
              <button
                type="button"
                className={predicate.showAsTab ? "pill pill-active" : "pill pill-toggle"}
                disabled={togglingTab}
                onClick={async () => {
                  setTogglingTab(true);
                  try {
                    await onToggleShowAsTab(predicate.id, !predicate.showAsTab);
                  } finally {
                    setTogglingTab(false);
                  }
                }}
                title={
                  predicate.showAsTab
                    ? tx("Verlauf wird als eigener Tab am Objekt angezeigt — klicken zum Deaktivieren", "History is shown as a dedicated object tab — click to disable")
                    : tx("Verlauf dieser Eigenschaft als eigenen Tab direkt am Objekt anzeigen", "Show this property's history as a dedicated tab on objects")
                }
              >
                📑 {predicate.showAsTab ? tx("Als Objekt-Tab aktiv", "Object tab on") : tx("Als Objekt-Tab anzeigen", "Show as object tab")}
              </button>
            )}
          </div>
          <div className="form-grid">
            <div className={isText ? "field field-full" : "field"}>
              <label htmlFor="fact-val">
                {isNumeric
                  ? tx(
                      `Wert${predicate.unit ? ` (${predicate.unit})` : ""} (optional bei Textnotiz)`,
                      `Value${predicate.unit ? ` (${predicate.unit})` : ""} (optional if note entered)`,
                    )
                  : `${tx("Wert", "Value")}${predicate.unit ? ` (${predicate.unit})` : ""}`}
              </label>
              {isBoolean ? (
                <select
                  id="fact-val"
                  className="select"
                  value={boolInput}
                  onChange={(e) => setBoolInput(e.target.value)}
                >
                  <option value="true">{tx("Ja", "Yes")}</option>
                  <option value="false">{tx("Nein", "No")}</option>
                </select>
              ) : isEntityRef ? (
                <EntityPicker
                  id="fact-val"
                  entities={selectableEntities}
                  value={entityRefId}
                  onChange={setEntityRefId}
                  placeholder={
                    targetType
                      ? tx(`${targetType.title} wählen…`, `Choose ${targetType.title}…`)
                      : tx("Objekt wählen…", "Choose object…")
                  }
                  emptyLabel={
                    targetType
                      ? tx(`Noch kein ${targetType.title} angelegt`, `No ${targetType.title} created yet`)
                      : undefined
                  }
                  ariaLabel={tx(`${predicate.title} auswählen`, `Select ${predicate.title}`)}
                />
              ) : isText ? (
                <textarea
                  id="fact-val"
                  className="textarea fact-edit-textarea"
                  rows={3}
                  value={valueInput}
                  onChange={(e) => setValueInput(e.target.value)}
                  placeholder={tx("Freitext / Beobachtung eingeben…", "Enter free text / observation…")}
                  autoFocus
                />
              ) : isSelect ? (
                <SelectValueInput
                  predicate={predicate}
                  value={valueInput}
                  onChange={setValueInput}
                />
              ) : isRating ? (
                <RatingStarsInput
                  value={valueInput ? Number(valueInput) : null}
                  onChange={(n) => setValueInput(String(n))}
                  ariaLabel={predicate.title}
                />
              ) : (
                <div style={{ display: "flex", gap: "0.35rem", alignItems: "center" }}>
                  <input
                    id="fact-val"
                    className="input"
                    type={htmlInputTypeForValueType(predicate.valueType)}
                    inputMode="text"
                    value={valueInput}
                    onChange={(e) => setValueInput(e.target.value)}
                    placeholder={
                      isNumeric
                        ? tx("z. B. 11,45 (oder leer lassen für reine Textnotiz)", "e.g. 11.45 (or leave empty for note-only)")
                        : valueTypePlaceholder(predicate.valueType, tx, predicate.unit)
                    }
                    autoFocus
                  />
                  {(isTime || isDatetime) && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setValueInput(isTime ? nowTimeHHMM() : nowLocalDateTimeValue())}
                      title={tx("Aktuelle Uhrzeit einsetzen", "Insert current time")}
                    >
                      {tx("Jetzt", "Now")}
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="field">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.5rem" }}>
                <label htmlFor="fact-obs">{tx("Zeitpunkt (observed_at)", "Timestamp (observed_at)")}</label>
                <button
                  type="button"
                  className="new-ent-inline-link"
                  onClick={() => setObservedInput(toLocalDateTimeInputValue())}
                  title={tx("Auf aktuelle Uhrzeit setzen", "Set to current time")}
                >
                  {tx("Jetzt", "Now")}
                </button>
              </div>
              <input
                id="fact-obs"
                className="input"
                type="datetime-local"
                value={observedInput}
                onChange={(e) => setObservedInput(e.target.value)}
              />
            </div>
            <div className={isText ? "field" : "field field-full"}>
              <label htmlFor="fact-note">
                {isNumeric
                  ? tx("Notiz / Kontext (auch ohne Zahl möglich)", "Note / Context (also works without number)")
                  : tx("Kontext / Notiz (optional)", "Context / Note (optional)")}
              </label>
              <input
                id="fact-note"
                className="input"
                type="text"
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                placeholder={tx("z. B. Kontext, Detail oder Hinweis…", "e.g. context, detail, or remark…")}
              />
            </div>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", marginBlockStart: "0.75rem" }}>
            <button type="submit" className="btn btn-primary" disabled={saving || !canSubmit}>
              <Plus size={15} />
              {tx("Fact speichern", "Save fact")}
            </button>
          </div>
        </form>

        <div>
          <div className="section-bar" style={{ marginBlockEnd: "0.5rem" }}>
            <div className="section-title">{tx("Protokollierte Facts", "Recorded facts")} ({recentFacts.length})</div>
            {recentFacts.length > 0 && (
              <button type="button" className="btn btn-sm" onClick={handleExportCsv}>
                <Download size={13} />
                CSV
              </button>
            )}
          </div>
          {recentFacts.length === 0 ? (
            <div className="empty-state">{tx("Noch keine Facts für diese Eigenschaft vorhanden.", "No facts recorded for this property yet.")}</div>
          ) : (
            <div className="timeline-list">
              {recentFacts.map((fact) => {
                const refEnt = fact.valueEntityId
                  ? allEntities.find((e) => e.id === fact.valueEntityId)
                  : null;
                const isEditing = editingFactId === fact.id;
                const isNoteOnlyNumeric =
                  isNumeric && fact.valueNumber === null && Boolean(fact.note);
                if (isEditing && onUpdateFact) {
                  return (
                    <div key={fact.id} className="timeline-row timeline-row-editing">
                      <FactEditInlineForm
                        fact={fact}
                        predicate={predicate}
                        subjectId={subjectId}
                        allEntities={allEntities}
                        allTypes={allTypes}
                        onSave={onUpdateFact}
                        onCancel={() => setEditingFactId(null)}
                      />
                    </div>
                  );
                }
                return (
                  <div key={fact.id} className="timeline-row">
                    <div className="timeline-main">
                      <div className="timeline-headline">
                        <span className="timeline-value" style={{ whiteSpace: "pre-wrap" }}>
                          {refEnt ? `${refEnt.icon} ${refEnt.title}` : formatFactValue(fact, predicate)}
                        </span>
                      </div>
                      {fact.note && !isNoteOnlyNumeric && (
                        <div className="timeline-note">{fact.note}</div>
                      )}
                    </div>
                    <div className="timeline-meta" title={`${tx("Erfasst", "Recorded")}: ${formatDateTime(fact.recordedAt)}`}>
                      {formatDateTime(fact.observedAt)}
                    </div>
                    {onUpdateFact && (
                      <button
                        type="button"
                        className="icon-btn"
                        title={tx("Eintrag bearbeiten", "Edit entry")}
                        aria-label={tx("Eintrag bearbeiten", "Edit entry")}
                        onClick={() => setEditingFactId(fact.id)}
                      >
                        <Pencil size={14} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-btn btn-danger"
                      title={tx("Fact widerrufen (Soft-Retract)", "Retract fact (soft retract)")}
                      aria-label={tx("Fact widerrufen", "Retract fact")}
                      onClick={() => onRetractFact(fact.id)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </ModalDialog>
  );
}

function DetailedChart({
  points,
  displayMode,
  color,
  unit,
  comparePoints = [],
  compareColor = "#ec4899",
  onHover,
}: {
  points: SeriesPoint[];
  displayMode: ChartDisplayMode;
  color: string;
  unit: string | null;
  comparePoints?: SeriesPoint[];
  compareColor?: string;
  onHover: (pt: SeriesPoint | null) => void;
}) {
  const width = 620;
  const height = 205;
  const padL = 52;
  const padR = 16;
  const padT = 14;
  const padB = 28;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const values = points.map((p) => p.value);
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const isBars = displayMode === "bar" || displayMode === "delta";
  const min = isBars ? 0 : rawMin - (rawMax - rawMin) * 0.12 || rawMin - 1;
  const max = rawMax + (rawMax - rawMin) * 0.12 || rawMax + 1;
  const span = max - min || 1;

  const yTicks = [min, min + span / 2, max];

  // Normalized secondary comparison path (overlaid cleanly on 0..1 vertical range)
  let compareLinePath = "";
  if (comparePoints.length >= 2) {
    const cVals = comparePoints.map((p) => p.value);
    const cMin = Math.min(...cVals);
    const cMax = Math.max(...cVals);
    const cSpan = cMax - cMin || 1;
    compareLinePath = comparePoints
      .map((pt, i) => {
        const x = padL + (i / (comparePoints.length - 1)) * innerW;
        const y = padT + (1 - (pt.value - cMin) / cSpan) * innerH;
        return `${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`;
      })
      .join(" ");
  }

  if (isBars) {
    const gap = points.length > 16 ? 3 : 6;
    const barW = Math.min(48, Math.max(8, (innerW - gap * (points.length - 1)) / Math.max(1, points.length)));
    const totalW = points.length * barW + Math.max(0, points.length - 1) * gap;
    const startX = padL + Math.max(0, (innerW - totalW) / 2);
    const labelStep = Math.max(1, Math.ceil(points.length / 7));
    return (
      <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height}>
        {yTicks.map((t, idx) => {
          const y = padT + (1 - (t - min) / span) * innerH;
          return (
            <g key={idx}>
              <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="var(--border)" strokeDasharray="3 3" />
              <text x={padL - 8} y={y + 4} textAnchor="end" fontSize="10" fill="var(--text-faint)">
                {formatNumber(t)}
              </text>
            </g>
          );
        })}
        {points.map((pt, i) => {
          const x = startX + i * (barW + gap);
          const h = Math.max(4, ((pt.value - min) / span) * innerH);
          const y = padT + innerH - h;
          return (
            <g
              key={pt.factId}
              onMouseEnter={() => onHover(pt)}
              onMouseLeave={() => onHover(null)}
              style={{ cursor: "pointer" }}
            >
              <rect x={x} y={y} width={barW} height={h} rx={4} fill={color} opacity={0.85} />
              {(i % labelStep === 0 || i === points.length - 1) && (
                <text x={x + barW / 2} y={height - 8} textAnchor="middle" fontSize="10" fill="var(--text-faint)">
                  {formatShortDate(pt.observedAt)}
                </text>
              )}
            </g>
          );
        })}
        {compareLinePath && (
          <path
            d={compareLinePath}
            fill="none"
            stroke={compareColor}
            strokeWidth={2}
            strokeDasharray="5 4"
            strokeLinecap="round"
            opacity={0.9}
          />
        )}
      </svg>
    );
  }

  const coords = points.map((pt, i) => {
    const x =
      points.length === 1
        ? padL + innerW / 2
        : padL + (i / (points.length - 1)) * innerW;
    const y = padT + (1 - (pt.value - min) / span) * innerH;
    return { x, y, pt };
  });

  const linePath = coords
    .map((c, i) => `${i === 0 ? "M" : "L"} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(" ");
  const areaPath =
    coords.length > 1
      ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${padT + innerH} L ${coords[0].x.toFixed(1)} ${padT + innerH} Z`
      : "";

  const labelStep = Math.max(1, Math.ceil(coords.length / 6));

  return (
    <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height}>
      {yTicks.map((t, idx) => {
        const y = padT + (1 - (t - min) / span) * innerH;
        return (
          <g key={idx}>
            <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="var(--border)" strokeDasharray="3 3" />
            <text x={padL - 8} y={y + 4} textAnchor="end" fontSize="10" fill="var(--text-faint)">
              {formatNumber(t)} {unit ?? ""}
            </text>
          </g>
        );
      })}
      {areaPath && <path d={areaPath} fill={color} opacity={0.12} />}
      {coords.length > 1 && (
        <path
          d={linePath}
          fill="none"
          stroke={color}
          strokeWidth={2.5}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
      {compareLinePath && (
        <path
          d={compareLinePath}
          fill="none"
          stroke={compareColor}
          strokeWidth={2}
          strokeDasharray="5 4"
          strokeLinecap="round"
          opacity={0.9}
        />
      )}
      {coords.map(({ x, y, pt }, i) => (
        <g
          key={pt.factId}
          onMouseEnter={() => onHover(pt)}
          onMouseLeave={() => onHover(null)}
          style={{ cursor: "pointer" }}
        >
          <circle cx={x} cy={y} r={10} fill="transparent" />
          <circle cx={x} cy={y} r={4} fill={color} stroke="var(--bg-elevated)" strokeWidth={1.8} />
          {(i % labelStep === 0 || i === coords.length - 1) && (
            <text x={x} y={height - 8} textAnchor="middle" fontSize="10" fill="var(--text-faint)">
              {formatShortDate(pt.observedAt)}
            </text>
          )}
        </g>
      ))}
    </svg>
  );
}
