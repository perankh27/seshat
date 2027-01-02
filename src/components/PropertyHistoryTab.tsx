import { useMemo, useState, type FormEvent } from "react";
import { Download, Pencil, Plus, Search, Trash2, TrendingUp, X } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type {
  EntityListItem,
  EntityRefBadge,
  Fact,
  PropertySummary,
  RecordFactInput,
  UpdateFactInput,
} from "../types";
import {
  downloadTextFile,
  formatDateTime,
  formatDayHeading,
  formatFactValue,
  formatNumber,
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
import { FactEditInlineForm } from "./FactEditInlineForm";
import { RatingStarsInput } from "./RatingStarsInput";
import { SelectValueInput } from "./SelectValueInput";
import { Sparkline } from "./Sparkline";

interface PropertyHistoryTabProps {
  subjectId: string;
  subjectTitle: string;
  summary: PropertySummary;
  allEntities?: EntityListItem[];
  allTypes?: EntityRefBadge[];
  onRecordFact: (input: RecordFactInput) => Promise<void>;
  onUpdateFact?: (input: UpdateFactInput) => Promise<void>;
  onRetractFact: (factId: string) => Promise<void>;
  onOpenChartDialog: (summary: PropertySummary) => void;
}

export function PropertyHistoryTab({
  subjectId,
  subjectTitle,
  summary,
  allEntities = [],
  allTypes = [],
  onRecordFact,
  onUpdateFact,
  onRetractFact,
  onOpenChartDialog,
}: PropertyHistoryTabProps) {
  const { tx } = useI18n();
  const { predicate, recentFacts, sparkline, todaySum } = summary;
  const isNumeric = predicate.valueType === "number";
  const isRating = predicate.valueType === "rating";
  const isText = predicate.valueType === "text";
  const isBoolean = predicate.valueType === "boolean";
  const isTime = predicate.valueType === "time";
  const isDatetime = predicate.valueType === "datetime";
  const isSelect = predicate.valueType === "select" || predicate.valueType === "multi_select";
  const isCumulative = predicate.temporalMode === "cumulative";
  const isSeries = predicate.temporalMode === "timeseries" || isCumulative;

  const [valueInput, setValueInput] = useState("");
  const [boolInput, setBoolInput] = useState("true");
  const [noteInput, setNoteInput] = useState("");
  const [observedInput, setObservedInput] = useState(() => toLocalDateTimeInputValue());
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState("");
  const [editingFactId, setEditingFactId] = useState<string | null>(null);

  const canSubmit = isBoolean
    ? true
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
      setNoteInput("");
      setObservedInput(toLocalDateTimeInputValue());
    } finally {
      setSaving(false);
    }
  };

  const filteredFacts = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return recentFacts;
    return recentFacts.filter((f) => {
      const val = formatFactValue(f, predicate).toLowerCase();
      const note = (f.note ?? "").toLowerCase();
      const dt = formatDateTime(f.observedAt).toLowerCase();
      return val.includes(q) || note.includes(q) || dt.includes(q);
    });
  }, [recentFacts, query, predicate]);

  const dayGroups = useMemo(() => {
    if (!isCumulative) return null;
    const map = new Map<string, { heading: string; sum: number; hasNum: boolean; items: Fact[] }>();
    for (const f of filteredFacts) {
      const key = toLocalDayKey(new Date(f.observedAt));
      let grp = map.get(key);
      if (!grp) {
        grp = {
          heading: formatDayHeading(f.observedAt),
          sum: 0,
          hasNum: false,
          items: [],
        };
        map.set(key, grp);
      }
      if (f.valueNumber !== null && f.valueNumber !== undefined) {
        grp.sum += f.valueNumber;
        grp.hasNum = true;
      }
      grp.items.push(f);
    }
    return Array.from(map.entries());
  }, [filteredFacts, isCumulative]);

  const handleExportCsv = async () => {
    const csv = await api.exportFactsCsv(subjectId, predicate.id);
    const today = toLocalDayKey(new Date());
    downloadTextFile(
      `${subjectTitle.toLowerCase()}-${predicate.slug}-${today}.csv`,
      csv,
      "text/csv;charset=utf-8",
    );
  };

  const renderFactRow = (fact: Fact, showTimeOnly = false) => {
    const isEditing = editingFactId === fact.id;
    const isNoteOnlyNumeric = isNumeric && fact.valueNumber === null && Boolean(fact.note);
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
    const timeLabel = showTimeOnly
      ? new Date(fact.observedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : formatDateTime(fact.observedAt);

    return (
      <article key={fact.id} className="prop-history-item">
        <div className="prop-history-item-main">
          <div className="prop-history-item-value">
            {formatFactValue(fact, predicate)}
          </div>
          {fact.note && !isNoteOnlyNumeric && (
            <div className="prop-history-item-note">{fact.note}</div>
          )}
        </div>
        <div className="prop-history-item-side">
          <time
            className="timeline-meta"
            dateTime={fact.observedAt}
            title={`${tx("Beobachtet", "Observed")}: ${formatDateTime(fact.observedAt)}`}
          >
            {timeLabel}
          </time>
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
            title={tx("Eintrag löschen (widerrufen)", "Delete entry (retract)")}
            aria-label={tx("Eintrag löschen", "Delete entry")}
            onClick={() => onRetractFact(fact.id)}
          >
            <Trash2 size={14} />
          </button>
        </div>
      </article>
    );
  };

  return (
    <section className="prop-history-tab" aria-label={predicate.title}>
      <div className="section-bar">
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
          <h2 className="section-title" style={{ margin: 0 }}>
            {predicate.icon} {predicate.title} ({summary.totalCount})
          </h2>
          <span className="mode-badge">{temporalModeLabel(predicate.temporalMode)}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "0.4rem", flexWrap: "wrap" }}>
          {isNumeric && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => onOpenChartDialog(summary)}
              title={tx("Großes Diagramm & Details öffnen", "Open full chart & details")}
            >
              <TrendingUp size={13} />
              <span>{tx("Diagramm", "Chart")}</span>
            </button>
          )}
          {recentFacts.length > 0 && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                handleExportCsv().catch(() => {});
              }}
            >
              <Download size={13} />
              <span>CSV</span>
            </button>
          )}
        </div>
      </div>

      {isNumeric && isSeries && (
        <div className="prop-history-stats-bar">
          <div className="stats-strip" style={{ margin: 0, flex: 1 }}>
            <div className="stat-box">
              <div className="stat-label">
                {isCumulative ? tx("Heute summiert", "Today's total") : tx("Aktuell", "Current")}
              </div>
              <div className="stat-val">
                {isCumulative && todaySum !== null
                  ? `${formatNumber(todaySum)}${predicate.unit ? ` ${predicate.unit}` : ""}`
                  : summary.latestFact
                    ? formatFactValue(summary.latestFact, predicate)
                    : "—"}
              </div>
            </div>
            <div className="stat-box">
              <div className="stat-label">{tx("Durchschnitt", "Average")}</div>
              <div className="stat-val">
                {summary.avgValue !== null
                  ? `${formatNumber(summary.avgValue)}${predicate.unit ? ` ${predicate.unit}` : ""}`
                  : "—"}
              </div>
            </div>
            <div className="stat-box">
              <div className="stat-label">{tx("Min / Max", "Min / Max")}</div>
              <div className="stat-val">
                {summary.minValue !== null && summary.maxValue !== null
                  ? `${formatNumber(summary.minValue)} – ${formatNumber(summary.maxValue)}${predicate.unit ? ` ${predicate.unit}` : ""}`
                  : "—"}
              </div>
            </div>
          </div>
          {sparkline.length > 1 && (
            <button
              type="button"
              className="prop-history-sparkline-box"
              onClick={() => onOpenChartDialog(summary)}
              title={tx("Interaktives Diagramm öffnen", "Open interactive chart")}
            >
              <Sparkline
                points={sparkline}
                mode={predicate.temporalMode}
                color={predicate.color}
                height={42}
              />
            </button>
          )}
        </div>
      )}

      {/* Quick-Add Form */}
      <form className="prop-history-add-card" onSubmit={handleSubmit}>
        <div className="form-grid">
          <div className={isText ? "field field-full" : "field"}>
            <label htmlFor={`prop-tab-val-${predicate.id}`}>
              {isText
                ? tx(`Neue ${predicate.title}`, `New ${predicate.title}`)
                : isNumeric
                  ? tx(
                      `Menge / Wert${predicate.unit ? ` (${predicate.unit})` : ""} (optional bei Textnotiz)`,
                      `Amount / Value${predicate.unit ? ` (${predicate.unit})` : ""} (optional if note set)`,
                    )
                  : predicate.title}
            </label>
            {isBoolean ? (
              <select
                id={`prop-tab-val-${predicate.id}`}
                className="select"
                value={boolInput}
                onChange={(e) => setBoolInput(e.target.value)}
              >
                <option value="true">{tx("Ja", "Yes")}</option>
                <option value="false">{tx("Nein", "No")}</option>
              </select>
            ) : isText ? (
              <textarea
                id={`prop-tab-val-${predicate.id}`}
                className="textarea fact-edit-textarea"
                rows={3}
                value={valueInput}
                onChange={(e) => setValueInput(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                    e.preventDefault();
                    void handleSubmit(e as unknown as FormEvent);
                  }
                }}
                placeholder={tx(
                  "Freitext / Beobachtung eingeben… (Strg+Enter zum Speichern)",
                  "Enter observation / free text… (Ctrl+Enter to save)",
                )}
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
                  id={`prop-tab-val-${predicate.id}`}
                  className="input"
                  type={htmlInputTypeForValueType(predicate.valueType)}
                  inputMode="text"
                  value={valueInput}
                  onChange={(e) => setValueInput(e.target.value)}
                  placeholder={
                    isNumeric
                      ? tx(
                          predicate.unit
                            ? `z. B. 100 ${predicate.unit} oder leer für reine Textnotiz`
                            : "z. B. 100 oder leer für reine Textnotiz",
                          predicate.unit
                            ? `e.g. 100 ${predicate.unit} or empty for note-only`
                            : "e.g. 100 or empty for note-only",
                        )
                      : valueTypePlaceholder(predicate.valueType, tx, predicate.unit)
                  }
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
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.4rem" }}>
              <label htmlFor={`prop-tab-obs-${predicate.id}`}>{tx("Zeitpunkt", "Timestamp")}</label>
              <button
                type="button"
                className="new-ent-inline-link"
                onClick={() => setObservedInput(toLocalDateTimeInputValue())}
              >
                {tx("Jetzt", "Now")}
              </button>
            </div>
            <input
              id={`prop-tab-obs-${predicate.id}`}
              className="input"
              type="datetime-local"
              value={observedInput}
              onChange={(e) => setObservedInput(e.target.value)}
            />
          </div>

          <div className={isText ? "field" : "field field-full"}>
            <label htmlFor={`prop-tab-note-${predicate.id}`}>
              {isNumeric
                ? tx("Notiz / Kontext (auch ohne Zahl möglich)", "Note / Context (also works without number)")
                : tx("Zusatz-Notiz (optional)", "Additional note (optional)")}
            </label>
            <input
              id={`prop-tab-note-${predicate.id}`}
              className="input"
              type="text"
              value={noteInput}
              onChange={(e) => setNoteInput(e.target.value)}
              placeholder={
                isNumeric
                  ? tx("Kontext, Detail oder reine Textnotiz…", "Context, detail, or text-only note…")
                  : tx("Optionaler Kontext…", "Optional context…")
              }
            />
          </div>
        </div>
        <div className="prop-history-add-footer">
          <button type="submit" className="btn btn-sm btn-primary" disabled={saving || !canSubmit}>
            <Plus size={14} />
            <span>{saving ? tx("Speichert…", "Saving…") : tx("Eintrag speichern", "Save entry")}</span>
          </button>
        </div>
      </form>

      {/* Search Bar */}
      {recentFacts.length > 3 && (
        <div className="prop-history-search">
          <Search size={13} className="pred-search-icon" />
          <input
            type="search"
            className="input pred-search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tx(`${predicate.title} durchsuchen…`, `Search ${predicate.title}…`)}
            aria-label={tx(`${predicate.title} durchsuchen`, `Search ${predicate.title}`)}
          />
          {query && (
            <button
              type="button"
              className="pred-search-clear"
              onClick={() => setQuery("")}
              aria-label={tx("Suche leeren", "Clear search")}
            >
              <X size={13} />
            </button>
          )}
        </div>
      )}

      {/* Entries List */}
      {filteredFacts.length === 0 ? (
        <div className="empty-state">
          {query.trim()
            ? tx(`Keine Einträge für „${query.trim()}“ gefunden.`, `No entries match "${query.trim()}".`)
            : tx(
                `Noch keine Einträge für „${predicate.title}“ — erfasse oben deinen ersten Eintrag.`,
                `No "${predicate.title}" entries yet — add your first entry above.`,
              )}
        </div>
      ) : dayGroups ? (
        <div className="prop-history-day-groups">
          {dayGroups.map(([dayKey, grp]) => (
            <div key={dayKey} className="prop-history-day-group">
              <div className="prop-history-day-head">
                <strong>{grp.heading}</strong>
                <div className="prop-history-day-badges">
                  {grp.hasNum && (
                    <span className="pill pill-active">
                      ∑ {formatNumber(grp.sum)}
                      {predicate.unit ? ` ${predicate.unit}` : ""}
                    </span>
                  )}
                  <span className="prop-history-day-count">
                    {grp.items.length}{" "}
                    {grp.items.length === 1 ? tx("Eintrag", "entry") : tx("Einträge", "entries")}
                  </span>
                </div>
              </div>
              <div className="prop-history-list">
                {grp.items.map((f) => renderFactRow(f, true))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="prop-history-list">
          {filteredFacts.map((f) => renderFactRow(f, false))}
        </div>
      )}
    </section>
  );
}
