import { useEffect, useState, type FormEvent } from "react";
import { Download, Plus, Trash2 } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type {
  EntityListItem,
  EntityRefBadge,
  PropertySummary,
  RecordFactInput,
  SeriesPoint,
} from "../types";
import {
  downloadTextFile,
  formatDateTime,
  formatFactValue,
  formatNumber,
  formatShortDate,
  parseLocalizedNumber,
  temporalModeLabel,
  toLocalDateTimeInputValue,
  toLocalDayKey,
} from "../utils/format";
import { EntityPicker } from "./EntityPicker";
import { ModalDialog } from "./ModalDialog";

interface TimeSeriesDialogProps {
  open: boolean;
  subjectId: string;
  subjectTitle: string;
  summary: PropertySummary | null;
  allEntities?: EntityListItem[];
  allTypes?: EntityRefBadge[];
  onClose: () => void;
  onRecordFact: (input: RecordFactInput) => Promise<void>;
  onRetractFact: (factId: string) => Promise<void>;
}

export function TimeSeriesDialog({
  open,
  subjectId,
  subjectTitle,
  summary,
  allEntities = [],
  allTypes = [],
  onClose,
  onRecordFact,
  onRetractFact,
}: TimeSeriesDialogProps) {
  const { tx } = useI18n();
  const [valueInput, setValueInput] = useState("");
  const [boolInput, setBoolInput] = useState("true");
  const [entityRefId, setEntityRefId] = useState("");
  const [observedInput, setObservedInput] = useState(() => toLocalDateTimeInputValue());
  const [noteInput, setNoteInput] = useState("");
  const [hovered, setHovered] = useState<SeriesPoint | null>(null);
  const [saving, setSaving] = useState(false);

  const summaryPredicateId = summary?.predicate.id ?? "";
  useEffect(() => {
    if (!open) return;
    setObservedInput(toLocalDateTimeInputValue());
    setValueInput("");
    setEntityRefId("");
    setNoteInput("");
    setHovered(null);
  }, [open, summaryPredicateId, subjectId]);

  if (!summary) return null;
  const { predicate, sparkline, recentFacts } = summary;
  const isNumeric = predicate.valueType === "number";
  const isEntityRef = predicate.valueType === "entity_ref";
  const isBoolean = predicate.valueType === "boolean";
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
      : Boolean(valueInput.trim());

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving || !canSubmit) return;
    setSaving(true);
    try {
      const observedIso = observedInput ? new Date(observedInput).toISOString() : undefined;
      if (isNumeric) {
        const num = parseLocalizedNumber(valueInput);
        if (num === null) return;
        await onRecordFact({
          subjectId,
          predicateId: predicate.id,
          valueNumber: num,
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
        {isNumeric && !isFixed && (
          <div className="stats-strip">
            <div className="stat-box">
              <div className="stat-label">{tx("Aktuell", "Current")}</div>
              <div className="stat-val">
                {summary.latestFact ? formatFactValue(summary.latestFact, predicate) : "—"}
              </div>
            </div>
            <div className="stat-box">
              <div className="stat-label">{tx("Durchschnitt", "Average")}</div>
              <div className="stat-val">
                {summary.avgValue !== null
                  ? `${formatNumber(summary.avgValue)} ${predicate.unit ?? ""}`
                  : "—"}
              </div>
            </div>
            <div className="stat-box">
              <div className="stat-label">{tx("Minimum", "Min")}</div>
              <div className="stat-val">
                {summary.minValue !== null
                  ? `${formatNumber(summary.minValue)} ${predicate.unit ?? ""}`
                  : "—"}
              </div>
            </div>
            <div className="stat-box">
              <div className="stat-label">{tx("Maximum", "Max")}</div>
              <div className="stat-val">
                {summary.maxValue !== null
                  ? `${formatNumber(summary.maxValue)} ${predicate.unit ?? ""}`
                  : "—"}
              </div>
            </div>
          </div>
        )}

        {isNumeric && !isFixed && sparkline.length > 0 && (
          <div className="chart-panel">
            <div style={{ display: "flex", justifyContent: "space-between", marginBlockEnd: "0.5rem", fontSize: "0.8rem" }}>
              <span style={{ color: "var(--text-muted)" }}>
                {predicate.temporalMode === "cumulative" ? tx("Tagessummen", "Daily totals") : tx("Zeitverlauf", "Timeline")} ({sparkline.length} {tx("Punkte", "points")})
              </span>
              <span style={{ fontWeight: 600 }}>
                {hovered
                  ? `${formatNumber(hovered.value)} ${predicate.unit ?? ""} · ${formatDateTime(hovered.observedAt)}${hovered.note ? ` · ${hovered.note}` : ""}`
                  : tx("Punkt antippen/überfahren für Details", "Hover or tap a point for details")}
              </span>
            </div>
            <DetailedChart
              points={sparkline}
              mode={predicate.temporalMode}
              color={accent}
              unit={predicate.unit}
              onHover={setHovered}
            />
          </div>
        )}

        <form onSubmit={handleSubmit} className="chart-panel">
          <div className="section-title" style={{ marginBlockEnd: "0.65rem" }}>
            {isFixed
              ? recentFacts.length > 0
                ? tx("Fixwert korrigieren (ersetzt den bisherigen Wert)", "Edit fixed value (replaces current value)")
                : tx("Fixwert festlegen", "Set fixed value")
              : tx("Neuen Fact erfassen (auch rückdatiert)", "Record new fact (supports backdating)")}
          </div>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="fact-val">
                {tx("Wert", "Value")} {predicate.unit ? `(${predicate.unit})` : ""}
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
              ) : (
                <input
                  id="fact-val"
                  className="input"
                  type={predicate.valueType === "date" ? "date" : "text"}
                  inputMode={isNumeric ? "decimal" : "text"}
                  value={valueInput}
                  onChange={(e) => setValueInput(e.target.value)}
                  placeholder={isNumeric ? tx("z. B. 11,45", "e.g. 11.45") : tx("Text / Beschreibung", "Text / description")}
                  required
                  autoFocus
                />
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
            <div className="field field-full">
              <label htmlFor="fact-note">{tx("Kontext / Notiz (optional)", "Context / Note (optional)")}</label>
              <input
                id="fact-note"
                className="input"
                type="text"
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                placeholder={tx("z. B. Waage, vor dem Fressen…", "e.g. scale, before meal…")}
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
                return (
                  <div key={fact.id} className="timeline-row">
                    <div className="timeline-main">
                      <div className="timeline-headline">
                        <span className="timeline-value">
                          {refEnt ? `${refEnt.icon} ${refEnt.title}` : formatFactValue(fact, predicate)}
                        </span>
                      </div>
                      {fact.note && <div className="timeline-note">{fact.note}</div>}
                    </div>
                    <div className="timeline-meta" title={`${tx("Erfasst", "Recorded")}: ${formatDateTime(fact.recordedAt)}`}>
                      {formatDateTime(fact.observedAt)}
                    </div>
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
  mode,
  color,
  unit,
  onHover,
}: {
  points: SeriesPoint[];
  mode: PropertySummary["predicate"]["temporalMode"];
  color: string;
  unit: string | null;
  onHover: (pt: SeriesPoint | null) => void;
}) {
  const width = 620;
  const height = 200;
  const padL = 46;
  const padR = 16;
  const padT = 14;
  const padB = 28;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const values = points.map((p) => p.value);
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const min = mode === "cumulative" ? 0 : rawMin - (rawMax - rawMin) * 0.12 || rawMin - 1;
  const max = rawMax + (rawMax - rawMin) * 0.12 || rawMax + 1;
  const span = max - min || 1;

  const yTicks = [min, min + span / 2, max];

  if (mode === "cumulative") {
    const gap = 8;
    const barW = Math.min(48, Math.max(12, (innerW - gap * (points.length - 1)) / points.length));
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
          const x = padL + i * (barW + gap);
          const h = Math.max(4, ((pt.value - min) / span) * innerH);
          const y = padT + innerH - h;
          return (
            <g
              key={pt.factId}
              onMouseEnter={() => onHover(pt)}
              onMouseLeave={() => onHover(null)}
              style={{ cursor: "pointer" }}
            >
              <rect x={x} y={y} width={barW} height={h} rx={5} fill={color} opacity={0.85} />
              <text x={x + barW / 2} y={height - 8} textAnchor="middle" fontSize="10" fill="var(--text-faint)">
                {formatShortDate(pt.observedAt)}
              </text>
            </g>
          );
        })}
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
