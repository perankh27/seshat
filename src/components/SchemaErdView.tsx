import { useEffect, useMemo, useRef, useState } from "react";
import {
  GitFork,
  Link2,
  Maximize2,
  Pencil,
  Plus,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useI18n } from "../i18n";
import type { EntityListItem, EntityRefBadge, PredicateDef } from "../types";
import type { ResolvedWorkspaceModel } from "../utils/workspaceModel";

const ERD_LAYOUT_KEY = "seshat_erd_layout_v1";
const BOX_W = 228;
const BOX_MIN_H = 104;
const ROW_H = 22;

interface Point {
  x: number;
  y: number;
}

interface ErdEdge {
  key: string;
  predicate: PredicateDef;
  sourceTypeId: string;
  targetTypeId: string;
  parallelIndex: number;
  parallelTotal: number;
}

interface SchemaErdViewProps {
  types: EntityRefBadge[];
  entities: EntityListItem[];
  predicates: PredicateDef[];
  workspaceModel: ResolvedWorkspaceModel;
  onCreateType: () => void;
  onEditType: (type: EntityRefBadge) => void;
  onOpenTypeList: (typeId: string) => void;
  onCreateRelation: (sourceTypeId?: string, targetTypeId?: string) => void;
  onEditRelation: (predicate: PredicateDef) => void;
}

function predSourceTypeIds(p: PredicateDef): string[] {
  if (p.defaultForTypeIds && p.defaultForTypeIds.length > 0) return p.defaultForTypeIds;
  return p.defaultForTypeId ? [p.defaultForTypeId] : [];
}

function predTargetTypeIds(p: PredicateDef): string[] {
  if (p.targetTypeIds && p.targetTypeIds.length > 0) return p.targetTypeIds;
  return p.targetTypeId ? [p.targetTypeId] : [];
}

function loadSavedPositions(): Record<string, Point> {
  try {
    const raw = localStorage.getItem(ERD_LAYOUT_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, Point> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (
        v &&
        typeof v === "object" &&
        typeof (v as Point).x === "number" &&
        typeof (v as Point).y === "number" &&
        Number.isFinite((v as Point).x) &&
        Number.isFinite((v as Point).y)
      ) {
        out[k] = { x: (v as Point).x, y: (v as Point).y };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function savePositions(pos: Record<string, Point>): void {
  try {
    localStorage.setItem(ERD_LAYOUT_KEY, JSON.stringify(pos));
  } catch {
    // ignore storage errors
  }
}

function computeAutoLayout(
  types: EntityRefBadge[],
  edges: ErdEdge[],
): Record<string, Point> {
  // Put types with more connections first so central entities sit near the top-left / center
  const degree = new Map<string, number>();
  for (const e of edges) {
    degree.set(e.sourceTypeId, (degree.get(e.sourceTypeId) ?? 0) + 1);
    degree.set(e.targetTypeId, (degree.get(e.targetTypeId) ?? 0) + 1);
  }
  const ordered = [...types].sort((a, b) => {
    const d = (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0);
    if (d !== 0) return d;
    return a.title.localeCompare(b.title, "de");
  });

  const cols = Math.max(2, Math.min(4, Math.ceil(Math.sqrt(ordered.length))));
  const colStep = 330;
  const rowStep = 230;
  const out: Record<string, Point> = {};
  ordered.forEach((t, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    out[t.id] = {
      x: 48 + col * colStep,
      y: 44 + row * rowStep,
    };
  });
  return out;
}

export function SchemaErdView({
  types,
  entities,
  predicates,
  workspaceModel,
  onCreateType,
  onEditType,
  onOpenTypeList,
  onCreateRelation,
  onEditRelation,
}: SchemaErdViewProps) {
  const { tx } = useI18n();
  const [onlyConnected, setOnlyConnected] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [positions, setPositions] = useState<Record<string, Point>>(loadSavedPositions);
  const [draggingNode, setDraggingNode] = useState<{
    typeId: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const [panning, setPanning] = useState<{
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const [connecting, setConnecting] = useState<{
    sourceTypeId: string;
    fromX: number;
    fromY: number;
    curX: number;
    curY: number;
    hoverTargetId: string | null;
  } | null>(null);

  const canvasRef = useRef<HTMLDivElement | null>(null);

  const entityCountByType = useMemo(() => {
    const counts = new Map<string, number>();
    for (const e of entities) {
      for (const t of e.types) {
        counts.set(t.id, (counts.get(t.id) ?? 0) + 1);
      }
    }
    return counts;
  }, [entities]);

  const typeIdSet = useMemo(() => new Set(types.map((t) => t.id)), [types]);

  // All entity_ref edges between types
  const allEdges = useMemo(() => {
    const raw: { predicate: PredicateDef; sourceTypeId: string; targetTypeId: string }[] = [];
    for (const p of predicates) {
      if (p.valueType !== "entity_ref") continue;
      const sources = predSourceTypeIds(p).filter((id) => typeIdSet.has(id));
      const targets = predTargetTypeIds(p).filter((id) => typeIdSet.has(id));
      for (const s of sources) {
        for (const t of targets) {
          raw.push({ predicate: p, sourceTypeId: s, targetTypeId: t });
        }
      }
    }
    // Group parallel edges between the same unordered pair to curve them cleanly apart
    const pairCounts = new Map<string, number>();
    const pairSeen = new Map<string, number>();
    for (const r of raw) {
      const pairKey = [r.sourceTypeId, r.targetTypeId].sort().join("::");
      pairCounts.set(pairKey, (pairCounts.get(pairKey) ?? 0) + 1);
    }
    return raw.map((r): ErdEdge => {
      const pairKey = [r.sourceTypeId, r.targetTypeId].sort().join("::");
      const idx = pairSeen.get(pairKey) ?? 0;
      pairSeen.set(pairKey, idx + 1);
      return {
        key: `${r.predicate.id}:${r.sourceTypeId}->${r.targetTypeId}`,
        predicate: r.predicate,
        sourceTypeId: r.sourceTypeId,
        targetTypeId: r.targetTypeId,
        parallelIndex: idx,
        parallelTotal: pairCounts.get(pairKey) ?? 1,
      };
    });
  }, [predicates, typeIdSet]);

  const connectedTypeIds = useMemo(() => {
    const set = new Set<string>();
    for (const e of allEdges) {
      set.add(e.sourceTypeId);
      set.add(e.targetTypeId);
    }
    return set;
  }, [allEdges]);

  const visibleTypes = useMemo(() => {
    if (!onlyConnected || connectedTypeIds.size === 0) return types;
    return types.filter((t) => connectedTypeIds.has(t.id));
  }, [types, onlyConnected, connectedTypeIds]);

  const visibleTypeSet = useMemo(
    () => new Set(visibleTypes.map((t) => t.id)),
    [visibleTypes],
  );

  const visibleEdges = useMemo(
    () =>
      allEdges.filter(
        (e) => visibleTypeSet.has(e.sourceTypeId) && visibleTypeSet.has(e.targetTypeId),
      ),
    [allEdges, visibleTypeSet],
  );

  const propsByType = useMemo(() => {
    const map = new Map<string, PredicateDef[]>();
    for (const t of types) map.set(t.id, []);
    for (const p of predicates) {
      for (const sid of predSourceTypeIds(p)) {
        const list = map.get(sid);
        if (list) list.push(p);
      }
    }
    return map;
  }, [types, predicates]);

  // Ensure every type has a deterministic position
  const effectivePositions = useMemo(() => {
    const auto = computeAutoLayout(visibleTypes, visibleEdges);
    const merged: Record<string, Point> = {};
    for (const t of visibleTypes) {
      merged[t.id] = positions[t.id] ?? auto[t.id] ?? { x: 48, y: 44 };
    }
    return merged;
  }, [visibleTypes, visibleEdges, positions]);

  const boxHeightByType = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of visibleTypes) {
      const pCount = Math.min(6, (propsByType.get(t.id) ?? []).length);
      map.set(t.id, BOX_MIN_H + pCount * ROW_H);
    }
    return map;
  }, [visibleTypes, propsByType]);

  // Pointer handlers for node dragging, canvas panning, and drag-to-connect relations
  useEffect(() => {
    if (!draggingNode && !panning && !connecting) return;

    const toCanvasCoords = (clientX: number, clientY: number): Point => {
      const rect = canvasRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      return {
        x: (clientX - rect.left - pan.x) / zoom,
        y: (clientY - rect.top - pan.y) / zoom,
      };
    };

    const onPointerMove = (e: PointerEvent) => {
      if (draggingNode) {
        const dx = (e.clientX - draggingNode.startClientX) / zoom;
        const dy = (e.clientY - draggingNode.startClientY) / zoom;
        const nextPos = {
          x: Math.round(draggingNode.origX + dx),
          y: Math.round(draggingNode.origY + dy),
        };
        setPositions((prev) => {
          const updated = { ...prev, [draggingNode.typeId]: nextPos };
          savePositions(updated);
          return updated;
        });
      } else if (panning) {
        setPan({
          x: panning.origX + (e.clientX - panning.startClientX),
          y: panning.origY + (e.clientY - panning.startClientY),
        });
      } else if (connecting) {
        const pt = toCanvasCoords(e.clientX, e.clientY);
        const targetEl = document
          .elementFromPoint(e.clientX, e.clientY)
          ?.closest<HTMLElement>("[data-erd-type-id]");
        const hoverTargetId = targetEl?.dataset.erdTypeId ?? null;
        setConnecting((prev) =>
          prev
            ? {
                ...prev,
                curX: pt.x,
                curY: pt.y,
                hoverTargetId,
              }
            : null,
        );
      }
    };

    const onPointerUp = () => {
      if (connecting && connecting.hoverTargetId) {
        onCreateRelation(connecting.sourceTypeId, connecting.hoverTargetId);
      }
      setDraggingNode(null);
      setPanning(null);
      setConnecting(null);
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
    };
  }, [draggingNode, panning, connecting, zoom, pan, onCreateRelation]);

  const handleResetLayout = () => {
    const fresh = computeAutoLayout(visibleTypes, visibleEdges);
    setPositions(fresh);
    savePositions(fresh);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  };

  // Compute SVG canvas extents generously so arrows never clip
  const worldBounds = useMemo(() => {
    let maxX = 1200;
    let maxY = 820;
    for (const t of visibleTypes) {
      const p = effectivePositions[t.id];
      const h = boxHeightByType.get(t.id) ?? BOX_MIN_H;
      if (p) {
        maxX = Math.max(maxX, p.x + BOX_W + 240);
        maxY = Math.max(maxY, p.y + h + 200);
      }
    }
    return { width: maxX, height: maxY };
  }, [visibleTypes, effectivePositions, boxHeightByType]);

  return (
    <div className="erd-shell">
      <div className="erd-toolbar">
        <div className="erd-toolbar-group">
          <button
            type="button"
            className="btn btn-sm btn-primary"
            onClick={() => onCreateRelation()}
          >
            <Link2 size={14} />
            <span>{tx("Neue Relation", "New relation")}</span>
          </button>
          <button type="button" className="btn btn-sm" onClick={onCreateType}>
            <Plus size={14} />
            <span>{tx("Neuer Typ", "New type")}</span>
          </button>
          <label className="erd-filter-toggle">
            <input
              type="checkbox"
              checked={onlyConnected}
              onChange={(e) => setOnlyConnected(e.target.checked)}
            />
            <span>
              {tx(
                `Nur verbundene Typen (${connectedTypeIds.size})`,
                `Connected only (${connectedTypeIds.size})`,
              )}
            </span>
          </label>
        </div>

        <div className="erd-toolbar-group">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setZoom((z) => Math.max(0.45, Math.round((z - 0.12) * 100) / 100))}
            title={tx("Verkleinern", "Zoom out")}
            aria-label={tx("Verkleinern", "Zoom out")}
          >
            <ZoomOut size={14} />
          </button>
          <span className="erd-zoom-label">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setZoom((z) => Math.min(1.6, Math.round((z + 0.12) * 100) / 100))}
            title={tx("Vergrößern", "Zoom in")}
            aria-label={tx("Vergrößern", "Zoom in")}
          >
            <ZoomIn size={14} />
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
            title={tx("Ansicht zentrieren", "Reset viewport")}
          >
            <Maximize2 size={13} />
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={handleResetLayout}
            title={tx("Typen automatisch neu anordnen", "Auto-arrange types")}
          >
            <RotateCcw size={13} />
            <span>{tx("Auto-Layout", "Auto-layout")}</span>
          </button>
        </div>
      </div>

      <p className="erd-hint">
        <GitFork size={13} />
        <span>
          {tx(
            "Typen frei verschieben · blauen Punkt rechts an einer Box auf einen Ziel-Typ ziehen, um eine neue benannte Relation anzulegen · Pfeil-Label anklicken zum Bearbeiten (z. B. „ist Besitzer von“, 1:1 / 1:N, Tab-Anzeige).",
            'Drag types freely · drag the blue dot on any box onto a target type to create a named relation · click any arrow label to edit (e.g. inverse label, 1:1 / 1:N, tab display).',
          )}
        </span>
      </p>

      <div
        ref={canvasRef}
        className="erd-canvas"
        data-panning={panning ? "true" : undefined}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          if ((e.target as Element).closest(".erd-node, .erd-edge-label")) return;
          setPanning({
            startClientX: e.clientX,
            startClientY: e.clientY,
            origX: pan.x,
            origY: pan.y,
          });
        }}
        onWheel={(e) => {
          if (!e.ctrlKey && !e.metaKey) return;
          e.preventDefault();
          const delta = e.deltaY < 0 ? 0.08 : -0.08;
          setZoom((z) => Math.max(0.45, Math.min(1.6, Math.round((z + delta) * 100) / 100)));
        }}
      >
        <div
          className="erd-world"
          style={{
            width: worldBounds.width,
            height: worldBounds.height,
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
          }}
        >
          {/* SVG Layer for Relation Arrows */}
          <svg
            className="erd-svg"
            width={worldBounds.width}
            height={worldBounds.height}
          >
            <defs>
              <marker
                id="erd-arrow"
                viewBox="0 0 10 10"
                refX="8.5"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.2 L 9 5 L 0 8.8 z" fill="var(--accent)" />
              </marker>
            </defs>

            {visibleEdges.map((edge) => {
              const sPos = effectivePositions[edge.sourceTypeId];
              const tPos = effectivePositions[edge.targetTypeId];
              if (!sPos || !tPos) return null;
              const sH = boxHeightByType.get(edge.sourceTypeId) ?? BOX_MIN_H;
              const tH = boxHeightByType.get(edge.targetTypeId) ?? BOX_MIN_H;

              const spread =
                edge.parallelTotal > 1
                  ? (edge.parallelIndex - (edge.parallelTotal - 1) / 2) * 38
                  : 0;

              let pathD: string;
              if (edge.sourceTypeId === edge.targetTypeId) {
                // Self-relation loop above the top-right corner
                const sx = sPos.x + BOX_W - 24;
                const sy = sPos.y;
                pathD = `M ${sx} ${sy} C ${sx + 54} ${sy - 72 - Math.abs(spread)}, ${sx - 72} ${sy - 72 - Math.abs(spread)}, ${sx - 24} ${sy}`;
              } else {
                const sCenterX = sPos.x + BOX_W / 2;
                const tCenterX = tPos.x + BOX_W / 2;
                const rightToLeft = tCenterX < sCenterX;
                const x1 = rightToLeft ? sPos.x : sPos.x + BOX_W;
                const y1 = sPos.y + Math.min(48, sH / 2);
                const x2 = rightToLeft ? tPos.x + BOX_W : tPos.x;
                const y2 = tPos.y + Math.min(48, tH / 2);
                const dx = Math.max(60, Math.abs(x2 - x1) * 0.48);
                const c1x = rightToLeft ? x1 - dx : x1 + dx;
                const c2x = rightToLeft ? x2 + dx : x2 - dx;
                pathD = `M ${x1} ${y1} C ${c1x} ${y1 + spread}, ${c2x} ${y2 + spread}, ${x2} ${y2}`;
              }

              return (
                <path
                  key={edge.key}
                  d={pathD}
                  className="erd-edge-path"
                  markerEnd="url(#erd-arrow)"
                />
              );
            })}

            {connecting && (
              <line
                x1={connecting.fromX}
                y1={connecting.fromY}
                x2={connecting.curX}
                y2={connecting.curY}
                className="erd-edge-draft"
                markerEnd="url(#erd-arrow)"
              />
            )}
          </svg>

          {/* Clickable HTML Relation Labels on Arrow Midpoints */}
          {visibleEdges.map((edge) => {
            const sPos = effectivePositions[edge.sourceTypeId];
            const tPos = effectivePositions[edge.targetTypeId];
            if (!sPos || !tPos) return null;
            const sH = boxHeightByType.get(edge.sourceTypeId) ?? BOX_MIN_H;
            const tH = boxHeightByType.get(edge.targetTypeId) ?? BOX_MIN_H;
            const spread =
              edge.parallelTotal > 1
                ? (edge.parallelIndex - (edge.parallelTotal - 1) / 2) * 38
                : 0;

            let midX: number;
            let midY: number;
            if (edge.sourceTypeId === edge.targetTypeId) {
              midX = sPos.x + BOX_W - 20;
              midY = sPos.y - 54 - Math.abs(spread);
            } else {
              const sCenterX = sPos.x + BOX_W / 2;
              const tCenterX = tPos.x + BOX_W / 2;
              const rightToLeft = tCenterX < sCenterX;
              const x1 = rightToLeft ? sPos.x : sPos.x + BOX_W;
              const y1 = sPos.y + Math.min(48, sH / 2);
              const x2 = rightToLeft ? tPos.x + BOX_W : tPos.x;
              const y2 = tPos.y + Math.min(48, tH / 2);
              midX = (x1 + x2) / 2;
              midY = (y1 + y2) / 2 + spread * 0.72;
            }

            const card = edge.predicate.cardinality === "many" ? "1:N" : "1:1";
            return (
              <button
                key={`lbl-${edge.key}`}
                type="button"
                className="erd-edge-label"
                style={{ left: midX, top: midY }}
                onClick={() => onEditRelation(edge.predicate)}
                title={tx(
                  `Relation „${edge.predicate.title}“ bearbeiten`,
                  `Edit relation "${edge.predicate.title}"`,
                )}
              >
                <span className="erd-edge-label-main">
                  <span>{edge.predicate.icon}</span>
                  <strong>{edge.predicate.title}</strong>
                  <span className="erd-edge-card">{card}</span>
                </span>
                {edge.predicate.inverseLabel?.trim() && (
                  <span className="erd-edge-label-inv">
                    ← {edge.predicate.inverseLabel.trim()}
                  </span>
                )}
              </button>
            );
          })}

          {/* Entity Type Boxes */}
          {visibleTypes.map((t) => {
            const pos = effectivePositions[t.id] ?? { x: 48, y: 44 };
            const count = entityCountByType.get(t.id) ?? 0;
            const tProps = propsByType.get(t.id) ?? [];
            const isConnectHover = connecting?.hoverTargetId === t.id;
            const roles: string[] = [];
            if (workspaceModel.contactTypeIds.includes(t.id)) roles.push("📇");
            if (workspaceModel.journalTabTypeIds.includes(t.id)) roles.push("📅");
            if (workspaceModel.journalTypeId === t.id) roles.push("📓");
            if (workspaceModel.communicationTypeId === t.id) roles.push("💬");

            return (
              <div
                key={t.id}
                className="erd-node"
                data-erd-type-id={t.id}
                data-connect-target={isConnectHover ? "true" : undefined}
                style={{
                  left: pos.x,
                  top: pos.y,
                  width: BOX_W,
                  borderTopColor: t.color || "var(--accent)",
                }}
              >
                <div
                  className="erd-node-head"
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    if ((e.target as Element).closest("button")) return;
                    e.stopPropagation();
                    setDraggingNode({
                      typeId: t.id,
                      startClientX: e.clientX,
                      startClientY: e.clientY,
                      origX: pos.x,
                      origY: pos.y,
                    });
                  }}
                  onDoubleClick={() => onEditType(t)}
                >
                  <button
                    type="button"
                    className="erd-node-title-btn"
                    onClick={() => onOpenTypeList(t.id)}
                    title={tx(
                      `Alle ${count} Objekte vom Typ „${t.title}“ öffnen`,
                      `Open all ${count} objects of type "${t.title}"`,
                    )}
                  >
                    <span>{t.icon}</span>
                    <span className="erd-node-title">{t.title}</span>
                    <span className="erd-node-count">{count}</span>
                  </button>
                  <div className="erd-node-head-actions">
                    {roles.length > 0 && (
                      <span className="erd-node-roles" title={tx("Aktive System-Rollen", "Active system roles")}>
                        {roles.join("")}
                      </span>
                    )}
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => onEditType(t)}
                      title={tx("Typ & Eigenschaften bearbeiten", "Edit type & properties")}
                      aria-label={tx("Typ bearbeiten", "Edit type")}
                    >
                      <Pencil size={12} />
                    </button>
                  </div>
                </div>

                <div className="erd-node-props">
                  {tProps.length === 0 ? (
                    <div className="erd-node-prop-empty">
                      {tx("Keine Standard-Eigenschaften", "No default properties")}
                    </div>
                  ) : (
                    tProps.slice(0, 6).map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className="erd-node-prop-row"
                        onClick={() => onEditRelation(p)}
                        title={tx(`Eigenschaft „${p.title}“ bearbeiten`, `Edit property "${p.title}"`)}
                      >
                        <span>{p.icon}</span>
                        <span className="erd-node-prop-name">{p.title}</span>
                        <span className="erd-node-prop-kind">
                          {p.formula?.trim()
                            ? "ƒx"
                            : p.valueType === "entity_ref"
                              ? p.cardinality === "many"
                                ? "1:N"
                                : "1:1"
                              : p.unit || p.valueType}
                        </span>
                      </button>
                    ))
                  )}
                  {tProps.length > 6 && (
                    <div className="erd-node-prop-more">
                      +{tProps.length - 6} {tx("weitere…", "more…")}
                    </div>
                  )}
                </div>

                {/* Drag-to-Connect Handle */}
                <button
                  type="button"
                  className="erd-connect-handle"
                  title={tx(
                    `Ziehen um neue Relation von „${t.title}“ zu einem Ziel-Typ anzulegen`,
                    `Drag to create a new relation from "${t.title}" to a target type`,
                  )}
                  aria-label={tx("Relation ziehen", "Drag relation")}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    const h = boxHeightByType.get(t.id) ?? BOX_MIN_H;
                    const fx = pos.x + BOX_W;
                    const fy = pos.y + Math.min(48, h / 2);
                    setConnecting({
                      sourceTypeId: t.id,
                      fromX: fx,
                      fromY: fy,
                      curX: fx + 24,
                      curY: fy,
                      hoverTargetId: null,
                    });
                  }}
                >
                  <Plus size={11} />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
