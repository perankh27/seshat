import { useEffect, useState, type FormEvent } from "react";
import { Trash2 } from "lucide-react";
import { useI18n } from "../i18n";
import type {
  CreatePredicateInput,
  EntityRefBadge,
  PredicateDef,
  TemporalMode,
  UpdatePredicateInput,
  ValueType,
} from "../types";
import { EmojiPicker } from "./EmojiPicker";
import { ModalDialog } from "./ModalDialog";

interface PredicateDialogProps {
  open: boolean;
  editing: PredicateDef | null;
  types: EntityRefBadge[];
  initialDefaultTypeId?: string;
  onClose: () => void;
  onCreate: (input: CreatePredicateInput) => Promise<void>;
  onUpdate: (input: UpdatePredicateInput) => Promise<void>;
  onDelete: (predicateId: string) => Promise<void>;
}

export function PredicateDialog({
  open,
  editing,
  types,
  initialDefaultTypeId = "",
  onClose,
  onCreate,
  onUpdate,
  onDelete,
}: PredicateDialogProps) {
  const { tx } = useI18n();
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [icon, setIcon] = useState("📏");
  const [unit, setUnit] = useState("");
  const [valueType, setValueType] = useState<ValueType>("number");
  const [temporalMode, setTemporalMode] = useState<TemporalMode>("timeseries");
  const [defaultTypeIds, setDefaultTypeIds] = useState<string[]>([]);
  const [targetTypeId, setTargetTypeId] = useState<string>("");
  const [color, setColor] = useState("#3b82f6");
  const [saving, setSaving] = useState(false);

  const toggleDefaultType = (id: string) => {
    setDefaultTypeIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  useEffect(() => {
    if (!open) return;
    if (editing) {
      setTitle(editing.title);
      setSlug(editing.slug);
      setIcon(editing.icon);
      setUnit(editing.unit ?? "");
      setValueType(editing.valueType);
      setTemporalMode(editing.temporalMode);
      const initialIds =
        editing.defaultForTypeIds && editing.defaultForTypeIds.length > 0
          ? editing.defaultForTypeIds
          : editing.defaultForTypeId
            ? [editing.defaultForTypeId]
            : [];
      setDefaultTypeIds(initialIds);
      setTargetTypeId(editing.targetTypeId ?? "");
      setColor(editing.color ?? "#3b82f6");
    } else {
      setTitle("");
      setSlug("");
      setIcon("📏");
      setUnit("");
      setValueType("number");
      setTemporalMode("timeseries");
      setDefaultTypeIds(initialDefaultTypeId ? [initialDefaultTypeId] : []);
      setTargetTypeId("");
      setColor("#3b82f6");
    }
  }, [open, editing, initialDefaultTypeId]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim() || saving) return;
    setSaving(true);
    try {
      const effectiveTargetType = valueType === "entity_ref" ? targetTypeId : "";
      if (editing) {
        await onUpdate({
          id: editing.id,
          title: title.trim(),
          slug: slug.trim() || undefined,
          icon: icon.trim() || "⚡",
          color,
          valueType,
          temporalMode,
          unit: unit.trim(),
          defaultForTypeIds: defaultTypeIds,
          targetTypeId: effectiveTargetType,
        });
      } else {
        await onCreate({
          title: title.trim(),
          slug: slug.trim() || undefined,
          icon: icon.trim() || "⚡",
          color,
          valueType,
          temporalMode,
          unit: unit.trim() || undefined,
          defaultForTypeIds: defaultTypeIds,
          targetTypeId: effectiveTargetType || undefined,
        });
      }
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const preselectedType =
    !editing && initialDefaultTypeId
      ? types.find((t) => t.id === initialDefaultTypeId)
      : null;

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={
        editing
          ? tx(`Eigenschaft „${editing.title}“ bearbeiten`, `Edit property "${editing.title}"`)
          : preselectedType
            ? tx(
                `Neue Eigenschaft für ${preselectedType.icon} ${preselectedType.title}`,
                `New property for ${preselectedType.icon} ${preselectedType.title}`,
              )
            : tx("Neue Eigenschaft definieren", "Define new property")
      }
    >
      <form onSubmit={handleSubmit}>
        <div className="dialog-body">
          <div className="form-grid">
            <div className="field">
              <label htmlFor="pred-title">Name</label>
              <input
                id="pred-title"
                className="input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={tx("z. B. Preis, Verkäufer, Körpertemperatur", "e.g. Price, Vendor, Temperature")}
                required
                autoFocus
              />
            </div>
            <div className="field">
              <label htmlFor="pred-slug">{tx("Kurzname für Quick-Capture", "Short slug for Quick Capture")}</label>
              <input
                id="pred-slug"
                className="input"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                placeholder={tx("optional, z. B. preis", "optional, e.g. price")}
              />
            </div>
            <div className="field">
              <label htmlFor="pred-mode">{tx("Zeitverhalten", "Temporal mode")}</label>
              <select
                id="pred-mode"
                className="select"
                value={temporalMode}
                onChange={(e) => setTemporalMode(e.target.value as TemporalMode)}
              >
                <option value="fixed">{tx("Fixwert (einmalig, z. B. Kaufpreis, Geburtsdatum)", "Fixed value (single value, e.g. price, birthday)")}</option>
                <option value="timeseries">{tx("Zeitreihe (Verlauf + Sparkline)", "Time series (trend + sparkline)")}</option>
                <option value="cumulative">{tx("Tagessumme (summiert pro Tag)", "Daily total (summed per day)")}</option>
                <option value="snapshot">{tx("Zustand (änderbarer Wert + Historie)", "Status (current value + history)")}</option>
                <option value="event">{tx("Ereignis (Timeline-Eintrag)", "Event (timeline log)")}</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="pred-vtype">{tx("Datentyp", "Value type")}</label>
              <select
                id="pred-vtype"
                className="select"
                value={valueType}
                onChange={(e) => setValueType(e.target.value as ValueType)}
              >
                <option value="number">{tx("Zahl", "Number")}</option>
                <option value="text">{tx("Text", "Text")}</option>
                <option value="date">{tx("Datum", "Date")}</option>
                <option value="boolean">{tx("Ja / Nein", "Yes / No")}</option>
                <option value="entity_ref">{tx("Objekt-Verknüpfung", "Object relation")}</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="pred-unit">{tx("Einheit (optional)", "Unit (optional)")}</label>
              <input
                id="pred-unit"
                className="input"
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                placeholder={tx("z. B. €, kg, g, °C, min", "e.g. $, €, kg, g, °C, min")}
              />
            </div>
            <div className="field">
              <label htmlFor="pred-color">{tx("Chart-Farbe", "Chart color")}</label>
              <input
                id="pred-color"
                type="color"
                value={color}
                onChange={(e) => setColor(e.target.value)}
                style={{
                  inlineSize: "56px",
                  blockSize: "36px",
                  border: "none",
                  background: "transparent",
                  cursor: "pointer",
                }}
                aria-label={tx("Chart-Farbe", "Chart color")}
              />
            </div>
            <div className="field field-full">
              <label htmlFor="pred-icon">Icon</label>
              <EmojiPicker id="pred-icon" value={icon} onChange={setIcon} />
            </div>
            {valueType === "entity_ref" && (
              <div className="field field-full">
                <label htmlFor="pred-target-type">{tx("Ziel-Typ für Verknüpfung (optional)", "Target type for relation (optional)")}</label>
                <select
                  id="pred-target-type"
                  className="select"
                  value={targetTypeId}
                  onChange={(e) => setTargetTypeId(e.target.value)}
                >
                  <option value="">{tx("Alle Objekte anzeigen", "Show all objects")}</option>
                  {types.map((t) => (
                    <option key={t.id} value={t.id}>
                      {tx("Nur", "Only")} {t.icon} {t.title}
                    </option>
                  ))}
                </select>
              </div>
            )}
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
