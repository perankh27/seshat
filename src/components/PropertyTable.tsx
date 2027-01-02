import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { CalendarCheck, CalendarPlus, Check, ExternalLink, Mail, Pencil, Phone, Plus, RefreshCw, TrendingUp, X } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type {
  EntityListItem,
  EntityRefBadge,
  NextcloudBirthdayStatus,
  PropertySummary,
  RecordFactInput,
} from "../types";
import {
  formatDateTime,
  formatFactValue,
  formatNumber,
  formatPredicateNumber,
  parseNumericFactInput,
  temporalModeLabel,
  toLocalDayKey,
} from "../utils/format";
import {
  DIRECTION_OPTIONS,
  getSmartPickerKind,
  isBirthdayPredicate,
} from "../utils/predicatePickers";
import {
  htmlInputTypeForValueType,
  normalizePhoneHref,
  normalizeUrlHref,
  nowLocalDateTimeValue,
  nowTimeHHMM,
  valueTypePlaceholder,
} from "../utils/valueTypes";
import { EntityPicker } from "./EntityPicker";
import { RatingStarsInput } from "./RatingStarsInput";
import { SelectValueBadges, SelectValueInput } from "./SelectValueInput";
import { Sparkline } from "./Sparkline";

export interface BirthdayCalendarControl {
  status: NextcloudBirthdayStatus | null;
  busy: boolean;
  outOfSync: boolean;
  onSync: () => void;
  onRemove: () => void;
}

interface PropertyTableProps {
  subjectId: string;
  properties: PropertySummary[];
  allEntities?: EntityListItem[];
  allTypes?: EntityRefBadge[];
  birthdayCalendar?: BirthdayCalendarControl;
  onRecordFact: (input: RecordFactInput) => Promise<void>;
  onRetractFact?: (factId: string) => Promise<void>;
  onOpenDetail: (summary: PropertySummary) => void;
  onSelectEntity?: (entityId: string) => void;
}

interface PropertyTableRowProps {
  subjectId: string;
  summary: PropertySummary;
  allEntities: EntityListItem[];
  allTypes: EntityRefBadge[];
  birthdayCalendar?: BirthdayCalendarControl;
  onRecordFact: (input: RecordFactInput) => Promise<void>;
  onRetractFact?: (factId: string) => Promise<void>;
  onOpenDetail: (summary: PropertySummary) => void;
  onSelectEntity?: (entityId: string) => void;
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\/\S+$/i.test(value.trim());
}

function formatCompactUrl(raw: string): string {
  try {
    const u = new URL(raw);
    const path = u.pathname === "/" ? "" : u.pathname;
    const combined = `${u.hostname.replace(/^www\./, "")}${path}`;
    return combined.length > 48 ? `${combined.slice(0, 45)}…` : combined;
  } catch {
    return raw.length > 48 ? `${raw.slice(0, 45)}…` : raw;
  }
}

function PropertyTableRow({
  subjectId,
  summary,
  allEntities,
  allTypes,
  birthdayCalendar,
  onRecordFact,
  onRetractFact,
  onOpenDetail,
  onSelectEntity,
}: PropertyTableRowProps) {
  const { tx } = useI18n();
  const { predicate, latestFact, delta, todaySum, totalCount, sparkline } = summary;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [noteDraft, setNoteDraft] = useState("");
  const [boolDraft, setBoolDraft] = useState("true");
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null>(null);

  const isNumeric = predicate.valueType === "number";
  const isRating = predicate.valueType === "rating";
  const isText = predicate.valueType === "text";
  const isEntityRef = predicate.valueType === "entity_ref";
  const isMultiEntityRef = isEntityRef && predicate.cardinality === "many";
  const isBoolean = predicate.valueType === "boolean";
  const isTime = predicate.valueType === "time";
  const isDatetime = predicate.valueType === "datetime";
  const isUrlType = predicate.valueType === "url";
  const isEmailType = predicate.valueType === "email";
  const isPhoneType = predicate.valueType === "phone";
  const isSelect = predicate.valueType === "select" || predicate.valueType === "multi_select";
  const isDirection = getSmartPickerKind(predicate) === "direction";
  const isComputed = Boolean(predicate.formula?.trim());
  const isFixed = predicate.temporalMode === "fixed";
  const isSnapshot = predicate.temporalMode === "snapshot";
  const isSeries =
    !isComputed &&
    (predicate.temporalMode === "timeseries" || predicate.temporalMode === "cumulative");

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      if (inputRef.current instanceof HTMLInputElement && inputRef.current.type === "text") {
        inputRef.current.select();
      }
    }
  }, [editing]);

  const linkedEntity =
    isEntityRef && !isMultiEntityRef && latestFact?.valueEntityId
      ? allEntities.find((e) => e.id === latestFact.valueEntityId) ?? null
      : null;

  const linkedEntities: { entity: EntityListItem; factId: string }[] = [];
  const linkedEntityIdSet = new Set<string>();
  if (isMultiEntityRef) {
    for (const f of summary.recentFacts) {
      if (!f.valueEntityId || f.retractedAt || linkedEntityIdSet.has(f.valueEntityId)) continue;
      const found = allEntities.find((e) => e.id === f.valueEntityId);
      if (!found) continue;
      linkedEntityIdSet.add(found.id);
      linkedEntities.push({ entity: found, factId: f.id });
    }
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
    if (isMultiEntityRef && linkedEntityIdSet.has(e.id)) return false;
    if (effectiveTargetTypeIds.length > 0) {
      return e.types.some((t) => effectiveTargetTypeIds.includes(t.id));
    }
    return true;
  });

  const startEditing = () => {
    if ((isFixed || isSnapshot) && !isMultiEntityRef && latestFact) {
      if (isNumeric && latestFact.valueNumber !== null) {
        setDraft(String(latestFact.valueNumber).replace(".", ","));
      } else if (isRating && latestFact.valueNumber !== null) {
        setDraft(String(Math.round(latestFact.valueNumber)));
      } else if (isEntityRef && latestFact.valueEntityId) {
        setDraft(latestFact.valueEntityId);
      } else if (isBoolean && latestFact.valueBool !== null) {
        setBoolDraft(latestFact.valueBool ? "true" : "false");
      } else if (latestFact.valueText) {
        setDraft(latestFact.valueText);
      } else {
        setDraft("");
      }
    } else {
      setDraft(isTime ? nowTimeHHMM() : isDatetime ? nowLocalDateTimeValue() : "");
      if (isBoolean && latestFact?.valueBool !== null && latestFact?.valueBool !== undefined) {
        setBoolDraft(latestFact.valueBool ? "true" : "false");
      } else {
        setBoolDraft("true");
      }
    }
    setNoteDraft("");
    setEditing(true);
  };

  const cancelEditing = () => {
    setEditing(false);
    setDraft("");
    setNoteDraft("");
  };

  const canSave = isBoolean
    ? true
    : isNumeric
      ? Boolean(draft.trim() || noteDraft.trim())
      : Boolean(draft.trim());

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSave || saving) return;

    setSaving(true);
    try {
      if (isNumeric) {
        const parsed = parseNumericFactInput(draft, noteDraft, predicate.unit);
        if (parsed.valueNumber === undefined && !parsed.note) return;
        await onRecordFact({
          subjectId,
          predicateId: predicate.id,
          valueNumber: parsed.valueNumber,
          note: parsed.note,
        });
      } else if (isRating) {
        const n = Math.max(1, Math.min(5, Math.round(Number(draft) || 0)));
        if (n <= 0) return;
        await onRecordFact({
          subjectId,
          predicateId: predicate.id,
          valueNumber: n,
        });
      } else if (isEntityRef) {
        await onRecordFact({
          subjectId,
          predicateId: predicate.id,
          valueEntityId: draft.trim(),
          note: noteDraft.trim() || undefined,
        });
      } else if (isBoolean) {
        await onRecordFact({
          subjectId,
          predicateId: predicate.id,
          valueBool: boolDraft === "true",
        });
      } else {
        await onRecordFact({
          subjectId,
          predicateId: predicate.id,
          valueText: draft.trim(),
        });
      }
      setDraft("");
      setNoteDraft("");
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      cancelEditing();
    }
  };

  let primaryDisplay = "";
  const hasValue = isMultiEntityRef
    ? linkedEntities.length > 0
    : Boolean(latestFact) || (predicate.temporalMode === "cumulative" && todaySum !== null);

  if (predicate.temporalMode === "cumulative" && todaySum !== null) {
    primaryDisplay = predicate.unit
      ? `${formatNumber(todaySum)} ${predicate.unit}`
      : formatNumber(todaySum);
  } else if (latestFact) {
    primaryDisplay = linkedEntity
      ? `${linkedEntity.icon} ${linkedEntity.title}`
      : formatFactValue(latestFact, predicate);
  }

  const deltaSign =
    delta !== null ? (delta > 0 ? "pos" : delta < 0 ? "neg" : "zero") : undefined;

  const isUrlValue = Boolean(
    !linkedEntity && primaryDisplay && (isUrlType || isHttpUrl(primaryDisplay)),
  );
  const isEmailValue = Boolean(!linkedEntity && isEmailType && primaryDisplay && primaryDisplay.includes("@"));
  const isPhoneValue = Boolean(!linkedEntity && isPhoneType && primaryDisplay && normalizePhoneHref(primaryDisplay));
  const metaText = isComputed
    ? tx("Automatisch", "Auto")
    : latestFact
      ? formatDateTime(latestFact.observedAt)
      : hasValue
        ? tx(`${totalCount} Einträge`, `${totalCount} entries`)
        : "—";

  return (
    <tr className="prop-table-row" data-empty={!hasValue} data-editing={editing} data-computed={isComputed || undefined}>
      <th scope="row" className="prop-col-name">
        <div className="prop-table-name-cell">
          <button
            type="button"
            className="prop-table-name-btn"
            onClick={() => onOpenDetail(summary)}
            title={
              isComputed
                ? tx(`Dynamisch berechnet: ${predicate.formula}`, `Dynamically computed: ${predicate.formula}`)
                : isFixed
                  ? tx("Details & Verlauf öffnen", "Open details & history")
                  : tx("Verlauf & Diagramm öffnen", "Open history & chart")
            }
          >
            <span className="prop-table-icon" aria-hidden="true">
              {predicate.icon}
            </span>
            <span className="prop-table-name-text">{predicate.title}</span>
          </button>
          {isComputed ? (
            <span
              className="prop-table-formula-badge"
              title={tx(`Formel: ${predicate.formula}`, `Formula: ${predicate.formula}`)}
            >
              ƒx
            </span>
          ) : isMultiEntityRef ? (
            <span
              className="prop-table-mode-tag"
              title={tx("Mehrfachverknüpfung (1:N)", "Multi-link relation (1:N)")}
            >
              1:N
            </span>
          ) : (
            !isFixed && (
              <span className="prop-table-mode-tag">
                {temporalModeLabel(predicate.temporalMode)}
              </span>
            )
          )}
        </div>
      </th>

      <td className="prop-col-value">
        {editing ? (
          <form className="prop-table-edit-form" onSubmit={handleSubmit} onKeyDown={handleKeyDown}>
            {isEntityRef ? (
              <>
                <EntityPicker
                  className="prop-table-input"
                  entities={selectableEntities}
                  value={draft}
                  onChange={setDraft}
                  autoFocus
                  compact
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
                {!isFixed && (
                  <input
                    type="text"
                    className="quick-add-input prop-table-note-input"
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    placeholder={tx("Grund / Notiz (optional)…", "Reason / note (optional)…")}
                    aria-label={tx(`${predicate.title} Notiz`, `${predicate.title} note`)}
                  />
                )}
              </>
            ) : isBoolean ? (
              <select
                ref={(el) => {
                  inputRef.current = el;
                }}
                className="quick-add-input prop-table-input"
                value={boolDraft}
                onChange={(e) => setBoolDraft(e.target.value)}
                aria-label={tx(`${predicate.title} auswählen`, `Select ${predicate.title}`)}
              >
                <option value="true">{tx("Ja", "Yes")}</option>
                <option value="false">{tx("Nein", "No")}</option>
              </select>
            ) : isDirection ? (
              <select
                ref={(el) => {
                  inputRef.current = el;
                }}
                className="quick-add-input prop-table-input"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                aria-label={tx(`${predicate.title} auswählen`, `Select ${predicate.title}`)}
              >
                <option value="">{tx("— wählen —", "— select —")}</option>
                {DIRECTION_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
                {draft && !DIRECTION_OPTIONS.includes(draft as (typeof DIRECTION_OPTIONS)[number]) && (
                  <option value={draft}>{draft}</option>
                )}
              </select>
            ) : isText && !isFixed ? (
              <textarea
                ref={(el) => {
                  inputRef.current = el;
                }}
                rows={2}
                className="quick-add-input prop-table-input quick-add-textarea"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleSubmit(e as unknown as FormEvent);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    cancelEditing();
                  }
                }}
                placeholder={
                  isSnapshot
                    ? tx("Aktualisieren…", "Update…")
                    : tx("+ Beobachtung / Freitext… (Enter = Speichern)", "+ Observation / free text… (Enter = Save)")
                }
                aria-label={tx(`${predicate.title} erfassen`, `Record ${predicate.title}`)}
              />
            ) : isNumeric && !isFixed ? (
              <>
                <input
                  ref={(el) => {
                    inputRef.current = el;
                  }}
                  className="quick-add-input prop-table-input"
                  type="text"
                  inputMode="text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={tx(
                    predicate.unit ? `z. B. 100 ${predicate.unit} oder Text…` : "Wert oder Text…",
                    predicate.unit ? `e.g. 100 ${predicate.unit} or text…` : "Value or text…",
                  )}
                  aria-label={tx(`${predicate.title} erfassen`, `Record ${predicate.title}`)}
                />
                <input
                  type="text"
                  className="quick-add-input prop-table-note-input"
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  placeholder={tx("Notiz (optional)…", "Note (optional)…")}
                  aria-label={tx(`${predicate.title} Notiz`, `${predicate.title} note`)}
                />
              </>
            ) : isSelect ? (
              <SelectValueInput
                compact
                predicate={predicate}
                value={draft}
                onChange={setDraft}
              />
            ) : isRating ? (
              <RatingStarsInput
                compact
                value={draft ? Number(draft) : null}
                onChange={(n) => setDraft(String(n))}
                ariaLabel={predicate.title}
              />
            ) : (
              <>
                <input
                  ref={(el) => {
                    inputRef.current = el;
                  }}
                  className="quick-add-input prop-table-input"
                  type={htmlInputTypeForValueType(predicate.valueType)}
                  inputMode={isPhoneType ? "tel" : isEmailType ? "email" : isUrlType ? "url" : "text"}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={
                    isFixed
                      ? isNumeric
                        ? tx(
                            `${predicate.unit ? `Wert (${predicate.unit})` : "Wert"} festlegen…`,
                            `Set ${predicate.unit ? `value (${predicate.unit})` : "value"}…`,
                          )
                        : valueTypePlaceholder(predicate.valueType, tx, predicate.unit)
                      : isSnapshot
                        ? valueTypePlaceholder(predicate.valueType, tx, predicate.unit)
                        : tx("+ Neuer Eintrag…", "+ New entry…")
                  }
                  aria-label={tx(`${predicate.title} erfassen`, `Record ${predicate.title}`)}
                />
                {(isTime || isDatetime) && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setDraft(isTime ? nowTimeHHMM() : nowLocalDateTimeValue())}
                    title={tx("Aktuelle Uhrzeit einsetzen", "Insert current time")}
                  >
                    {tx("Jetzt", "Now")}
                  </button>
                )}
              </>
            )}
            <button
              type="submit"
              className="btn btn-primary btn-sm prop-table-save-btn"
              disabled={saving || !canSave}
              title={isFixed ? tx("Speichern", "Save") : tx("Erfassen", "Record")}
              aria-label={tx("Speichern", "Save")}
            >
              <Check size={14} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={cancelEditing}
              title={tx("Abbrechen (Esc)", "Cancel (Esc)")}
              aria-label={tx("Abbrechen", "Cancel")}
            >
              <X size={14} />
            </button>
          </form>
        ) : (
          <div className="prop-table-value-cell">
            <div className="prop-table-value-main">
              {isComputed ? (
                hasValue ? (
                  <span
                    className="prop-table-value-text prop-table-computed-val"
                    title={tx(`Automatisch berechnet: ${predicate.formula}`, `Auto-computed: ${predicate.formula}`)}
                  >
                    {primaryDisplay}
                  </span>
                ) : (
                  <span
                    className="prop-table-meta"
                    title={tx(`Wird aus Formel berechnet: ${predicate.formula}`, `Computed from formula: ${predicate.formula}`)}
                  >
                    —
                  </span>
                )
              ) : !hasValue ? (
                <button
                  type="button"
                  className="prop-table-empty-trigger"
                  onClick={startEditing}
                >
                  {isMultiEntityRef
                    ? tx("+ Verknüpfen…", "+ Link…")
                    : isFixed
                      ? tx("Wert festlegen…", "Set value…")
                      : tx("+ Erfassen…", "+ Record…")}
                </button>
              ) : isMultiEntityRef ? (
                <div className="prop-multi-ref-list">
                  {linkedEntities.map((item) => (
                    <span key={item.factId} className="prop-multi-ref-chip">
                      {onSelectEntity ? (
                        <button
                          type="button"
                          className="prop-entity-link prop-table-entity-link"
                          onClick={() => onSelectEntity(item.entity.id)}
                          title={tx(`Zu ${item.entity.title} wechseln`, `Go to ${item.entity.title}`)}
                        >
                          <span>{item.entity.icon}</span>
                          <span>{item.entity.title}</span>
                        </button>
                      ) : (
                        <span className="prop-entity-link prop-table-entity-link">
                          <span>{item.entity.icon}</span>
                          <span>{item.entity.title}</span>
                        </span>
                      )}
                      {onRetractFact && (
                        <button
                          type="button"
                          className="prop-multi-ref-remove"
                          onClick={() => {
                            void onRetractFact(item.factId);
                          }}
                          title={tx(
                            `Verknüpfung zu „${item.entity.title}“ lösen`,
                            `Remove link to "${item.entity.title}"`,
                          )}
                          aria-label={tx(
                            `Verknüpfung zu ${item.entity.title} lösen`,
                            `Remove link to ${item.entity.title}`,
                          )}
                        >
                          <X size={11} />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              ) : linkedEntity && onSelectEntity ? (
                <button
                  type="button"
                  className="prop-entity-link prop-table-entity-link"
                  onClick={() => onSelectEntity(linkedEntity.id)}
                  title={tx(`Zu ${linkedEntity.title} wechseln`, `Go to ${linkedEntity.title}`)}
                >
                  <span>{linkedEntity.icon}</span>
                  <span>{linkedEntity.title}</span>
                </button>
              ) : isUrlValue ? (
                <a
                  href={normalizeUrlHref(primaryDisplay)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="prop-table-url-link"
                  title={primaryDisplay}
                  onClick={(e) => {
                    e.preventDefault();
                    api.openExternalUrl(normalizeUrlHref(primaryDisplay)).catch(() => {});
                  }}
                >
                  <span>{formatCompactUrl(normalizeUrlHref(primaryDisplay))}</span>
                  <ExternalLink size={12} />
                </a>
              ) : isEmailValue ? (
                <a
                  href={`mailto:${primaryDisplay.trim()}`}
                  className="prop-table-url-link"
                  title={primaryDisplay}
                >
                  <Mail size={12} />
                  <span>{primaryDisplay}</span>
                </a>
              ) : isPhoneValue ? (
                <a
                  href={normalizePhoneHref(primaryDisplay)}
                  className="prop-table-url-link"
                  title={primaryDisplay}
                >
                  <Phone size={12} />
                  <span>{primaryDisplay}</span>
                </a>
              ) : isSelect && latestFact?.valueText ? (
                <button
                  type="button"
                  className="prop-table-value-btn"
                  onClick={startEditing}
                  title={tx("Klicken zum Bearbeiten", "Click to edit")}
                >
                  <SelectValueBadges predicate={predicate} rawValue={latestFact.valueText} />
                </button>
              ) : isFixed || isSnapshot ? (
                <button
                  type="button"
                  className="prop-table-value-btn"
                  onClick={startEditing}
                  title={tx("Klicken zum Bearbeiten", "Click to edit")}
                >
                  {primaryDisplay}
                </button>
              ) : (
                <span className="prop-table-value-text">{primaryDisplay}</span>
              )}

              {predicate.temporalMode === "timeseries" && delta !== null && (
                <span className="delta-badge" data-sign={deltaSign}>
                  {delta > 0 ? "+" : ""}
                  {formatNumber(delta)} {predicate.unit ?? ""}
                </span>
              )}
              {predicate.temporalMode === "cumulative" && summary.avgValue !== null && (
                <span className="delta-badge">
                  Ø {formatNumber(summary.avgValue)} {predicate.unit ?? ""}/{tx("Tag", "day")}
                </span>
              )}
              {predicate.temporalMode === "event" && !isMultiEntityRef && totalCount > 1 && (
                <span className="prop-table-count-pill">{totalCount}×</span>
              )}
              {isSeries && sparkline.length > 0 && (
                <button
                  type="button"
                  className="prop-table-sparkline-btn"
                  onClick={() => onOpenDetail(summary)}
                  title={tx("Interaktiven Verlauf öffnen", "Open interactive chart")}
                  aria-label={tx(`${predicate.title} Verlauf öffnen`, `Open ${predicate.title} history`)}
                >
                  <Sparkline
                    points={sparkline}
                    mode={predicate.temporalMode}
                    color={predicate.color}
                    height={22}
                  />
                </button>
              )}
              {hasValue && birthdayCalendar && isBirthdayPredicate(predicate) && (
                <span className="bday-cal-inline-group">
                  <button
                    type="button"
                    className="bday-cal-btn"
                    data-synced={Boolean(birthdayCalendar.status?.synced && !birthdayCalendar.outOfSync)}
                    data-stale={birthdayCalendar.outOfSync}
                    disabled={birthdayCalendar.busy}
                    onClick={birthdayCalendar.onSync}
                    title={
                      birthdayCalendar.status?.synced
                        ? birthdayCalendar.outOfSync
                          ? tx(
                              `Datum geändert — Termin in Nextcloud („${birthdayCalendar.status.calendarLabel}“) aktualisieren`,
                              `Date changed — update event in Nextcloud ("${birthdayCalendar.status.calendarLabel}")`,
                            )
                          : tx(
                              `Jährlicher Termin in Nextcloud („${birthdayCalendar.status.calendarLabel}“): ${birthdayCalendar.status.summary ?? ""} — Klicken zum Aktualisieren`,
                              `Yearly event in Nextcloud ("${birthdayCalendar.status.calendarLabel}"): ${birthdayCalendar.status.summary ?? ""} — click to refresh`,
                            )
                        : tx(
                            "Jährlich wiederkehrenden Geburtstagstermin im Nextcloud-Hauptkalender anlegen",
                            "Create yearly birthday event in Nextcloud calendar",
                          )
                    }
                  >
                    {birthdayCalendar.busy ? (
                      <RefreshCw size={12} className="spin" />
                    ) : birthdayCalendar.status?.synced && !birthdayCalendar.outOfSync ? (
                      <CalendarCheck size={12} />
                    ) : (
                      <CalendarPlus size={12} />
                    )}
                    <span>
                      {birthdayCalendar.busy
                        ? "…"
                        : birthdayCalendar.status?.synced
                          ? birthdayCalendar.outOfSync
                            ? tx("Kalender aktualisieren", "Update calendar")
                            : tx("Im Kalender", "In calendar")
                          : tx("In Kalender", "Add to calendar")}
                    </span>
                  </button>
                  {birthdayCalendar.status?.synced && (
                    <button
                      type="button"
                      className="bday-cal-remove-btn"
                      disabled={birthdayCalendar.busy}
                      onClick={birthdayCalendar.onRemove}
                      title={tx("Geburtstagstermin aus Nextcloud-Kalender entfernen", "Remove birthday from Nextcloud calendar")}
                      aria-label={tx("Geburtstagstermin aus Nextcloud-Kalender entfernen", "Remove birthday from Nextcloud calendar")}
                    >
                      <X size={11} />
                    </button>
                  )}
                </span>
              )}
            </div>
            {!isComputed && predicate.temporalMode === "cumulative" ? (() => {
              const todayKey = toLocalDayKey(new Date());
              const todayEntries = summary.recentFacts.filter(
                (f) => toLocalDayKey(new Date(f.observedAt)) === todayKey,
              );
              if (todayEntries.length > 0) {
                return (
                  <div className="prop-today-breakdown">
                    {todayEntries.slice(0, 6).map((f) => {
                      const time = new Date(f.observedAt).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      });
                      const amt =
                        f.valueNumber !== null && f.valueNumber !== undefined
                          ? `${formatPredicateNumber(f.valueNumber, predicate)}${predicate.unit ? ` ${predicate.unit}` : ""}`
                          : "";
                      return (
                        <span key={f.id} className="prop-today-chip">
                          <span className="prop-today-time">{time}</span>
                          {amt && <strong>{amt}</strong>}
                          {f.note && <span className="prop-today-note">{f.note}</span>}
                        </span>
                      );
                    })}
                  </div>
                );
              }
              return latestFact?.note ? <div className="prop-table-note">{latestFact.note}</div> : null;
            })() : (
              !isComputed &&
              latestFact?.note &&
              !(isNumeric && latestFact.valueNumber === null) && (
                <div className="prop-table-note">{latestFact.note}</div>
              )
            )}
          </div>
        )}
      </td>

      <td className="prop-col-meta">
        <span
          className="prop-table-meta"
          title={
            isComputed
              ? tx(`Formel: ${predicate.formula}`, `Formula: ${predicate.formula}`)
              : latestFact
                ? `${tx("Erfasst", "Recorded")} ${formatDateTime(latestFact.observedAt)}`
                : undefined
          }
        >
          {metaText}
        </span>
      </td>

      <td className="prop-col-actions">
        {!editing && !isComputed && (
          <div className="prop-table-actions">
            {isFixed ? (
              <button
                type="button"
                className="icon-btn"
                onClick={startEditing}
                title={hasValue ? tx("Wert korrigieren", "Edit value") : tx("Wert festlegen", "Set value")}
                aria-label={tx(`${predicate.title} bearbeiten`, `Edit ${predicate.title}`)}
              >
                <Pencil size={13} />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={startEditing}
                  title={tx("Neuen Wert erfassen", "Record new value")}
                  aria-label={tx(`${predicate.title} erfassen`, `Record ${predicate.title}`)}
                >
                  <Plus size={14} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => onOpenDetail(summary)}
                  title={tx("Verlauf & Details öffnen", "Open history & details")}
                  aria-label={tx(`${predicate.title} Verlauf öffnen`, `Open ${predicate.title} history`)}
                >
                  <TrendingUp size={13} />
                </button>
              </>
            )}
          </div>
        )}
      </td>
    </tr>
  );
}

export function PropertyTable({
  subjectId,
  properties,
  allEntities = [],
  allTypes = [],
  birthdayCalendar,
  onRecordFact,
  onRetractFact,
  onOpenDetail,
  onSelectEntity,
}: PropertyTableProps) {
  const { tx } = useI18n();
  return (
    <div className="prop-table-wrap">
      <table className="prop-table">
        <thead>
          <tr>
            <th scope="col" className="prop-col-name">
              {tx("Eigenschaft", "Property")}
            </th>
            <th scope="col" className="prop-col-value">
              {tx("Wert", "Value")}
            </th>
            <th scope="col" className="prop-col-meta">
              {tx("Stand", "Updated")}
            </th>
            <th scope="col" className="prop-col-actions">
              <span className="sr-only">{tx("Aktionen", "Actions")}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {properties.map((summary) => (
            <PropertyTableRow
              key={summary.predicate.id}
              subjectId={subjectId}
              summary={summary}
              allEntities={allEntities}
              allTypes={allTypes}
              birthdayCalendar={birthdayCalendar}
              onRecordFact={onRecordFact}
              onRetractFact={onRetractFact}
              onOpenDetail={onOpenDetail}
              onSelectEntity={onSelectEntity}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}
