import { useCallback, useEffect, useMemo, useState } from "react";
import { NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { RefreshCw, Settings2, Table2, Trash2 } from "lucide-react";
import { api } from "../api";
import { getLocale, useI18n } from "../i18n";
import type { EntityRefBadge, PredicateDef, TypeDatabaseView } from "../types";
import { formatPredicateNumber } from "../utils/format";
import { formatDateTimeValue, formatRatingStars, parseMultiSelectValue } from "../utils/valueTypes";
import { SelectValueBadges } from "./SelectValueInput";

export type QueryFilterOp = "contains" | "equals" | "gt" | "lt" | "not_empty" | "empty";

export function QueryBlockNodeView({
  node,
  updateAttributes,
  deleteNode,
  selected,
  extension,
}: NodeViewProps) {
  const { tx } = useI18n();
  const typeId = String(node.attrs.typeId ?? "");
  const title = String(node.attrs.title ?? "");
  const filterPredId = String(node.attrs.filterPredId ?? "");
  const filterOp = (String(node.attrs.filterOp ?? "contains") as QueryFilterOp) || "contains";
  const filterValue = String(node.attrs.filterValue ?? "");
  const sortCol = String(node.attrs.sortCol ?? "updated");
  const sortDir = String(node.attrs.sortDir ?? "desc") === "asc" ? "asc" : "desc";
  const limit = Number(node.attrs.limit ?? 15) || 15;
  const showSummary = node.attrs.showSummary !== false;

  const [types, setTypes] = useState<EntityRefBadge[]>([]);
  const [dbView, setDbView] = useState<TypeDatabaseView | null>(null);
  const [loading, setLoading] = useState(false);
  const [configOpen, setConfigOpen] = useState(!typeId);

  const onSelectEntity = extension.options?.onSelectEntity as ((id: string) => void) | undefined;

  useEffect(() => {
    let cancelled = false;
    api
      .getWorkspaceOverview()
      .then((ov) => {
        if (!cancelled) setTypes(ov.types ?? []);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const loadData = useCallback(async () => {
    if (!typeId) {
      setDbView(null);
      return;
    }
    setLoading(true);
    try {
      const data = await api.getTypeDatabaseView(typeId);
      setDbView(data);
    } catch {
      setDbView(null);
    } finally {
      setLoading(false);
    }
  }, [typeId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeType = useMemo(() => types.find((t) => t.id === typeId) ?? null, [types, typeId]);
  const predicates = dbView?.predicates ?? [];
  const visiblePredicates = useMemo(() => predicates.slice(0, 5), [predicates]);

  const filteredRows = useMemo(() => {
    if (!dbView) return [];
    const filterPred = predicates.find((p) => p.id === filterPredId) ?? null;
    const needle = filterValue.trim().toLowerCase();
    const numNeedle = Number(filterValue.replace(",", "."));

    let rows = dbView.rows.filter((row) => {
      if (!filterPred) return true;
      const val = row.values[filterPred.id];
      const rawText = val?.valueEntityTitle ?? val?.valueText ?? "";
      const hasAny =
        Boolean(rawText.trim()) ||
        (val?.valueNumber !== null && val?.valueNumber !== undefined) ||
        (val?.valueBool !== null && val?.valueBool !== undefined);
      if (filterOp === "empty") return !hasAny;
      if (filterOp === "not_empty") return hasAny;
      if (!needle) return true;
      if (filterOp === "gt" || filterOp === "lt") {
        if (val?.valueNumber === null || val?.valueNumber === undefined || Number.isNaN(numNeedle)) {
          return false;
        }
        return filterOp === "gt" ? val.valueNumber > numNeedle : val.valueNumber < numNeedle;
      }
      const textVal =
        val?.valueNumber !== null && val?.valueNumber !== undefined
          ? String(val.valueNumber)
          : val?.valueBool !== null && val?.valueBool !== undefined
            ? val.valueBool
              ? "ja true yes"
              : "nein false no"
            : filterPred.valueType === "multi_select"
              ? parseMultiSelectValue(rawText).join(", ")
              : rawText;
      const low = textVal.trim().toLowerCase();
      return filterOp === "equals" ? low === needle : low.includes(needle);
    });

    const dir = sortDir === "asc" ? 1 : -1;
    rows = [...rows].sort((a, b) => {
      if (sortCol === "title") return a.title.localeCompare(b.title, "de") * dir;
      if (sortCol === "updated") return a.updatedAt.localeCompare(b.updatedAt) * dir;
      const pred = predicates.find((p) => p.id === sortCol);
      if (!pred) return 0;
      const va = a.values[pred.id];
      const vb = b.values[pred.id];
      if (!va && !vb) return 0;
      if (!va) return 1;
      if (!vb) return -1;
      if (pred.valueType === "number" || pred.valueType === "rating") {
        return ((va.valueNumber ?? -Infinity) - (vb.valueNumber ?? -Infinity)) * dir;
      }
      const sa = va.valueEntityTitle ?? va.valueText ?? "";
      const sb = vb.valueEntityTitle ?? vb.valueText ?? "";
      return sa.localeCompare(sb, "de") * dir;
    });

    return rows;
  }, [dbView, predicates, filterPredId, filterOp, filterValue, sortCol, sortDir]);

  const shownRows = filteredRows.slice(0, limit);

  const formatCell = (p: PredicateDef, val: TypeDatabaseView["rows"][number]["values"][string] | undefined) => {
    if (!val) return <span className="prop-table-meta">—</span>;
    if (val.valueEntityId) {
      return (
        <button
          type="button"
          className="nc-task-entity-chip"
          onClick={() => onSelectEntity?.(val.valueEntityId!)}
        >
          <span>{val.valueEntityIcon ?? "📄"}</span>
          <span>{val.valueEntityTitle ?? val.valueEntityId}</span>
        </button>
      );
    }
    if ((p.valueType === "select" || p.valueType === "multi_select") && val.valueText) {
      return <SelectValueBadges predicate={p} rawValue={val.valueText} compact />;
    }
    if (val.valueNumber !== null && val.valueNumber !== undefined) {
      if (p.valueType === "rating") {
        return <span>{formatRatingStars(val.valueNumber)}</span>;
      }
      const numStr = formatPredicateNumber(val.valueNumber, p, getLocale());
      return <span className="type-db-num-cell">{p.unit ? `${numStr} ${p.unit}` : numStr}</span>;
    }
    if (val.valueBool !== null && val.valueBool !== undefined) {
      return <span className="mode-badge">{val.valueBool ? tx("Ja", "Yes") : tx("Nein", "No")}</span>;
    }
    if (val.valueText && p.valueType === "datetime") {
      return <span>{formatDateTimeValue(val.valueText, getLocale())}</span>;
    }
    return <span>{val.valueText || "—"}</span>;
  };

  const headingText =
    title.trim() ||
    (activeType
      ? `${activeType.icon} ${activeType.title}`
      : tx("Live-Datenbank-Abfrage (/query)", "Live database query (/query)"));

  return (
    <NodeViewWrapper
      className="seshat-query-block"
      data-selected={selected}
      contentEditable={false}
    >
      <div className="seshat-query-head">
        <span className="seshat-query-badge">
          <Table2 size={13} />
          <span>{headingText}</span>
          {dbView && (
            <span className="seshat-query-count">
              {filteredRows.length}
              {filteredRows.length > limit ? ` (${tx("Top", "Top")} ${limit})` : ""}
            </span>
          )}
        </span>
        <div className="seshat-query-controls">
          <button
            type="button"
            className="icon-btn"
            onClick={() => void loadData()}
            title={tx("Daten aktualisieren", "Refresh data")}
          >
            <RefreshCw size={13} className={loading ? "spin" : undefined} />
          </button>
          <button
            type="button"
            className="icon-btn"
            data-active={configOpen}
            onClick={() => setConfigOpen((v) => !v)}
            title={tx("Abfrage & Filter konfigurieren", "Configure query & filter")}
          >
            <Settings2 size={13} />
          </button>
          <button
            type="button"
            className="icon-btn btn-danger"
            onClick={() => deleteNode()}
            title={tx("Abfrage-Block entfernen", "Remove query block")}
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>

      {configOpen && (
        <div className="seshat-query-config" onKeyDown={(e) => e.stopPropagation()}>
          <div className="seshat-query-config-grid">
            <label className="seshat-query-field">
              <span>{tx("Typ", "Type")}</span>
              <select
                className="select"
                value={typeId}
                onChange={(e) => updateAttributes({ typeId: e.target.value, filterPredId: "" })}
              >
                <option value="">{tx("— Typ wählen —", "— Choose type —")}</option>
                {types.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.icon} {t.title}
                  </option>
                ))}
              </select>
            </label>
            <label className="seshat-query-field">
              <span>{tx("Titel (optional)", "Title (optional)")}</span>
              <input
                type="text"
                className="input"
                value={title}
                onChange={(e) => updateAttributes({ title: e.target.value })}
                placeholder={activeType?.title ?? tx("Überschrift…", "Heading…")}
              />
            </label>
            <label className="seshat-query-field">
              <span>{tx("Filter-Eigenschaft", "Filter property")}</span>
              <select
                className="select"
                value={filterPredId}
                onChange={(e) => updateAttributes({ filterPredId: e.target.value })}
              >
                <option value="">{tx("Kein Filter", "No filter")}</option>
                {predicates.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.icon} {p.title}
                  </option>
                ))}
              </select>
            </label>
            {filterPredId && (
              <>
                <label className="seshat-query-field">
                  <span>{tx("Operator", "Operator")}</span>
                  <select
                    className="select"
                    value={filterOp}
                    onChange={(e) => updateAttributes({ filterOp: e.target.value })}
                  >
                    <option value="contains">{tx("enthält", "contains")}</option>
                    <option value="equals">{tx("ist gleich", "equals")}</option>
                    <option value="gt">{tx("größer als (>)", "greater than (>)")}</option>
                    <option value="lt">{tx("kleiner als (<)", "less than (<)")}</option>
                    <option value="not_empty">{tx("nicht leer", "not empty")}</option>
                    <option value="empty">{tx("leer", "empty")}</option>
                  </select>
                </label>
                {filterOp !== "empty" && filterOp !== "not_empty" && (
                  <label className="seshat-query-field">
                    <span>{tx("Wert", "Value")}</span>
                    <input
                      type="text"
                      className="input"
                      value={filterValue}
                      onChange={(e) => updateAttributes({ filterValue: e.target.value })}
                      placeholder={tx("Filterwert…", "Filter value…")}
                    />
                  </label>
                )}
              </>
            )}
            <label className="seshat-query-field">
              <span>{tx("Sortierung", "Sort by")}</span>
              <div style={{ display: "flex", gap: "0.25rem" }}>
                <select
                  className="select"
                  value={sortCol}
                  onChange={(e) => updateAttributes({ sortCol: e.target.value })}
                >
                  <option value="updated">{tx("Zuletzt geändert", "Last modified")}</option>
                  <option value="title">{tx("Titel", "Title")}</option>
                  {predicates.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.icon} {p.title}
                    </option>
                  ))}
                </select>
                <select
                  className="select"
                  style={{ maxWidth: "84px" }}
                  value={sortDir}
                  onChange={(e) => updateAttributes({ sortDir: e.target.value })}
                >
                  <option value="desc">↓</option>
                  <option value="asc">↑</option>
                </select>
              </div>
            </label>
            <label className="seshat-query-field">
              <span>{tx("Limit", "Limit")}</span>
              <select
                className="select"
                value={String(limit)}
                onChange={(e) => updateAttributes({ limit: Number(e.target.value) })}
              >
                <option value="5">5</option>
                <option value="10">10</option>
                <option value="15">15</option>
                <option value="30">30</option>
                <option value="50">50</option>
              </select>
            </label>
          </div>
          <label className="saved-view-pin-check" style={{ marginBlockStart: "0.45rem" }}>
            <input
              type="checkbox"
              checked={showSummary}
              onChange={(e) => updateAttributes({ showSummary: e.target.checked })}
            />
            <span>{tx("Summenzeile anzeigen (Σ / Ø)", "Show summary footer (Σ / Ø)")}</span>
          </label>
        </div>
      )}

      {!typeId ? (
        <div className="seshat-query-empty">
          {tx("Wähle oben einen Typ aus, um eine Live-Tabelle einzubetten.", "Pick a type above to embed a live table.")}
        </div>
      ) : loading && !dbView ? (
        <div className="seshat-query-empty">{tx("Lade Daten…", "Loading…")}</div>
      ) : shownRows.length === 0 ? (
        <div className="seshat-query-empty">
          {tx("Keine passenden Objekte gefunden.", "No matching objects found.")}
        </div>
      ) : (
        <div className="seshat-query-table-wrap">
          <table className="seshat-query-table">
            <thead>
              <tr>
                <th>{tx("Objekt", "Object")}</th>
                {visiblePredicates.map((p) => (
                  <th key={p.id}>
                    {p.icon} {p.title}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shownRows.map((row) => (
                <tr key={row.entityId}>
                  <td>
                    <button
                      type="button"
                      className="type-obj-link"
                      onClick={() => onSelectEntity?.(row.entityId)}
                    >
                      <span>{row.icon}</span>
                      <span>{row.title}</span>
                    </button>
                  </td>
                  {visiblePredicates.map((p) => (
                    <td key={p.id}>{formatCell(p, row.values[p.id])}</td>
                  ))}
                </tr>
              ))}
            </tbody>
            {showSummary && (
              <tfoot className="type-db-summary-foot">
                <tr>
                  <td className="type-db-summary-count">
                    {filteredRows.length} {tx("Treffer", "matches")}
                  </td>
                  {visiblePredicates.map((p) => {
                    if (p.valueType !== "number" && p.valueType !== "rating") {
                      return <td key={p.id} />;
                    }
                    const nums = filteredRows
                      .map((r) => r.values[p.id]?.valueNumber)
                      .filter((n): n is number => n !== null && n !== undefined && Number.isFinite(n));
                    if (nums.length === 0) return <td key={p.id} />;
                    const sum = nums.reduce((a, b) => a + b, 0);
                    const val = p.valueType === "rating" ? sum / nums.length : sum;
                    const prefix = p.valueType === "rating" ? "Ø" : "Σ";
                    const formatted = formatPredicateNumber(val, p, getLocale());
                    return (
                      <td key={p.id} className="type-db-summary-cell">
                        <span className="type-db-summary-prefix">{prefix}</span>{" "}
                        {p.valueType === "rating"
                          ? `${formatted} ★`
                          : p.unit
                            ? `${formatted} ${p.unit}`
                            : formatted}
                      </td>
                    );
                  })}
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      )}
    </NodeViewWrapper>
  );
}
