import { useEffect, useMemo, useState } from "react";
import { Loader2, Minus, Network, Plus, RotateCcw } from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type { EntityDetail, EntityListItem } from "../types";

interface ObjectGraphViewProps {
  detail: EntityDetail;
  allEntities: EntityListItem[];
  onSelectEntity: (entityId: string) => void;
}

interface GraphNode {
  id: string;
  title: string;
  icon: string;
  color: string;
  typeLabel: string;
  hop: 0 | 1 | 2;
  x: number;
  y: number;
}

interface GraphEdge {
  id: string;
  from: string;
  to: string;
  label: string;
  kind: "fact" | "doc";
}

const FALLBACK_COLORS = [
  "#2563eb",
  "#10b981",
  "#f59e0b",
  "#8b5cf6",
  "#ec4899",
  "#06b6d4",
  "#ef4444",
  "#84cc16",
];

function hashColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i += 1) {
    h = (h * 31 + seed.charCodeAt(i)) | 0;
  }
  return FALLBACK_COLORS[Math.abs(h) % FALLBACK_COLORS.length];
}

export function ObjectGraphView({
  detail,
  allEntities,
  onSelectEntity,
}: ObjectGraphViewProps) {
  const { tx } = useI18n();
  const [hops, setHops] = useState<1 | 2>(1);
  const [filterKind, setFilterKind] = useState<"all" | "fact" | "doc">("all");
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [secondHopDetails, setSecondHopDetails] = useState<EntityDetail[]>([]);
  const [loadingSecondHop, setLoadingSecondHop] = useState(false);

  const entityMap = useMemo(() => {
    const m = new Map<string, EntityListItem>();
    for (const e of allEntities) m.set(e.id, e);
    return m;
  }, [allEntities]);

  const firstHopIds = useMemo(() => {
    const ids = new Set<string>();
    for (const o of detail.outgoingLinks) {
      if (o.id !== detail.entity.id) ids.add(o.id);
    }
    for (const b of detail.backlinks) {
      if (b.sourceEntity.id !== detail.entity.id) ids.add(b.sourceEntity.id);
    }
    for (const p of detail.properties) {
      const refId = p.latestFact?.valueEntityId;
      if (refId && refId !== detail.entity.id) ids.add(refId);
    }
    return Array.from(ids);
  }, [detail]);

  useEffect(() => {
    if (hops !== 2) {
      setSecondHopDetails([]);
      return;
    }
    let cancelled = false;
    const targets = firstHopIds.slice(0, 12);
    if (targets.length === 0) return;
    setLoadingSecondHop(true);
    Promise.all(
      targets.map((id) => api.getEntityDetail(id).catch(() => null)),
    )
      .then((res) => {
        if (!cancelled) {
          setSecondHopDetails(res.filter((d): d is EntityDetail => d !== null));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingSecondHop(false);
      });
    return () => {
      cancelled = true;
    };
  }, [hops, firstHopIds]);

  const { nodes, edges } = useMemo(() => {
    const nodeMap = new Map<string, Omit<GraphNode, "x" | "y">>();
    const edgeMap = new Map<string, GraphEdge>();

    const describeEntity = (id: string, fallbackTitle: string, fallbackIcon: string) => {
      const item = entityMap.get(id);
      const primaryType = item?.types[0];
      return {
        title: item?.title ?? fallbackTitle,
        icon: item?.icon ?? fallbackIcon,
        color: primaryType?.color ?? hashColor(primaryType?.title ?? id),
        typeLabel: primaryType ? `${primaryType.icon} ${primaryType.title}` : "",
      };
    };

    const ensureNode = (
      id: string,
      title: string,
      icon: string,
      hop: 0 | 1 | 2,
    ) => {
      const existing = nodeMap.get(id);
      if (existing) {
        if (hop < existing.hop) existing.hop = hop;
        return;
      }
      const meta = describeEntity(id, title, icon);
      nodeMap.set(id, {
        id,
        title: meta.title,
        icon: meta.icon,
        color: meta.color,
        typeLabel: meta.typeLabel,
        hop,
      });
    };

    const addEdge = (from: string, to: string, label: string, kind: "fact" | "doc") => {
      if (from === to) return;
      if (filterKind !== "all" && filterKind !== kind) return;
      const key = `${from}->${to}:${kind}:${label}`;
      if (!edgeMap.has(key)) {
        edgeMap.set(key, { id: key, from, to, label, kind });
      }
    };

    // Center node
    ensureNode(detail.entity.id, detail.entity.title, detail.entity.icon, 0);

    // 1-hop structured fact relations (outgoing)
    const factTargetIds = new Set<string>();
    for (const prop of detail.properties) {
      const targetId = prop.latestFact?.valueEntityId;
      if (!targetId || targetId === detail.entity.id) continue;
      factTargetIds.add(targetId);
      const targetItem = entityMap.get(targetId);
      ensureNode(
        targetId,
        targetItem?.title ?? prop.predicate.title,
        targetItem?.icon ?? "📄",
        1,
      );
      addEdge(detail.entity.id, targetId, prop.predicate.title, "fact");
    }

    // 1-hop outgoing doc links
    for (const link of detail.outgoingLinks) {
      if (link.id === detail.entity.id) continue;
      ensureNode(link.id, link.title, link.icon, 1);
      if (!factTargetIds.has(link.id)) {
        addEdge(detail.entity.id, link.id, "@", "doc");
      }
    }

    // 1-hop incoming backlinks
    for (const bl of detail.backlinks) {
      if (bl.sourceEntity.id === detail.entity.id) continue;
      ensureNode(bl.sourceEntity.id, bl.sourceEntity.title, bl.sourceEntity.icon, 1);
      addEdge(
        bl.sourceEntity.id,
        detail.entity.id,
        bl.sourceKind === "fact" ? (bl.predicate?.title ?? "Relation") : "@",
        bl.sourceKind,
      );
    }

    // 2-hop expansion
    if (hops === 2) {
      let secondHopCount = 0;
      const MAX_SECOND_HOP = 28;
      for (const sub of secondHopDetails) {
        const subId = sub.entity.id;
        for (const prop of sub.properties) {
          const tid = prop.latestFact?.valueEntityId;
          if (!tid || tid === subId || tid === detail.entity.id) continue;
          if (!nodeMap.has(tid) && secondHopCount >= MAX_SECOND_HOP) continue;
          if (!nodeMap.has(tid)) secondHopCount += 1;
          const tItem = entityMap.get(tid);
          ensureNode(tid, tItem?.title ?? prop.predicate.title, tItem?.icon ?? "📄", 2);
          addEdge(subId, tid, prop.predicate.title, "fact");
        }
        for (const link of sub.outgoingLinks) {
          if (link.id === subId || link.id === detail.entity.id) continue;
          if (!nodeMap.has(link.id) && secondHopCount >= MAX_SECOND_HOP) continue;
          if (!nodeMap.has(link.id)) secondHopCount += 1;
          ensureNode(link.id, link.title, link.icon, 2);
          addEdge(subId, link.id, "@", "doc");
        }
        for (const bl of sub.backlinks) {
          const sid = bl.sourceEntity.id;
          if (sid === subId || sid === detail.entity.id) continue;
          if (!nodeMap.has(sid) && secondHopCount >= MAX_SECOND_HOP) continue;
          if (!nodeMap.has(sid)) secondHopCount += 1;
          ensureNode(sid, bl.sourceEntity.title, bl.sourceEntity.icon, 2);
          addEdge(
            sid,
            subId,
            bl.sourceKind === "fact" ? (bl.predicate?.title ?? "Relation") : "@",
            bl.sourceKind,
          );
        }
      }
    }

    // Drop isolated non-center nodes when filtered
    const activeEdges = Array.from(edgeMap.values());
    const connectedIds = new Set<string>([detail.entity.id]);
    for (const e of activeEdges) {
      connectedIds.add(e.from);
      connectedIds.add(e.to);
    }

    const hop1 = Array.from(nodeMap.values()).filter(
      (n) => n.hop === 1 && connectedIds.has(n.id),
    );
    const hop2 = Array.from(nodeMap.values()).filter(
      (n) => n.hop === 2 && connectedIds.has(n.id),
    );

    const cx = 420;
    const cy = 260;
    const positioned: GraphNode[] = [];

    const centerRaw = nodeMap.get(detail.entity.id)!;
    positioned.push({ ...centerRaw, x: cx, y: cy });

    const r1 = hop1.length <= 6 ? 155 : hop1.length <= 12 ? 185 : 215;
    const angleById = new Map<string, number>();
    hop1.forEach((n, idx) => {
      const angle = (idx / Math.max(1, hop1.length)) * Math.PI * 2 - Math.PI / 2;
      angleById.set(n.id, angle);
      positioned.push({
        ...n,
        x: cx + Math.cos(angle) * r1,
        y: cy + Math.sin(angle) * r1,
      });
    });

    // Place hop2 nodes radially near their connected hop1 parent angle
    const r2 = r1 + 125;
    hop2.forEach((n, idx) => {
      const parentEdge = activeEdges.find(
        (e) =>
          (e.from === n.id && angleById.has(e.to)) ||
          (e.to === n.id && angleById.has(e.from)),
      );
      const parentId = parentEdge
        ? angleById.has(parentEdge.from)
          ? parentEdge.from
          : parentEdge.to
        : null;
      const baseAngle =
        (parentId ? angleById.get(parentId) : undefined) ??
        (idx / Math.max(1, hop2.length)) * Math.PI * 2;
      const jitter = ((idx % 5) - 2) * 0.2;
      const angle = baseAngle + jitter;
      positioned.push({
        ...n,
        x: cx + Math.cos(angle) * r2,
        y: cy + Math.sin(angle) * r2,
      });
    });

    return { nodes: positioned, edges: activeEdges };
  }, [detail, entityMap, hops, secondHopDetails, filterKind]);

  const posById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const highlightedSet = useMemo(() => {
    if (!hoveredId) return null;
    const s = new Set<string>([hoveredId]);
    for (const e of edges) {
      if (e.from === hoveredId) s.add(e.to);
      if (e.to === hoveredId) s.add(e.from);
    }
    return s;
  }, [hoveredId, edges]);

  return (
    <div className="object-graph-wrap">
      <div className="object-graph-toolbar">
        <div className="object-graph-controls">
          <div className="segmented-control" role="group" aria-label={tx("Graph-Tiefe", "Graph depth")}>
            <button
              type="button"
              className={hops === 1 ? "seg-btn active" : "seg-btn"}
              onClick={() => setHops(1)}
            >
              1 Hop
            </button>
            <button
              type="button"
              className={hops === 2 ? "seg-btn active" : "seg-btn"}
              onClick={() => setHops(2)}
            >
              2 Hops
            </button>
          </div>

          <div className="segmented-control" role="group" aria-label={tx("Kanten-Filter", "Edge filter")}>
            <button
              type="button"
              className={filterKind === "all" ? "seg-btn active" : "seg-btn"}
              onClick={() => setFilterKind("all")}
            >
              {tx("Alle", "All")}
            </button>
            <button
              type="button"
              className={filterKind === "fact" ? "seg-btn active" : "seg-btn"}
              onClick={() => setFilterKind("fact")}
            >
              {tx("Relationen", "Relations")}
            </button>
            <button
              type="button"
              className={filterKind === "doc" ? "seg-btn active" : "seg-btn"}
              onClick={() => setFilterKind("doc")}
            >
              @Mentions
            </button>
          </div>
        </div>

        <div className="object-graph-controls">
          {loadingSecondHop && (
            <span className="object-graph-meta">
              <Loader2 size={13} className="spin" /> {tx("Lade 2. Ebene…", "Loading 2nd hop…")}
            </span>
          )}
          <span className="object-graph-meta">
            <Network size={13} /> {nodes.length} {tx("Knoten", "nodes")} · {edges.length}{" "}
            {tx("Kanten", "edges")}
          </span>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setZoom((z) => Math.max(0.45, +(z - 0.15).toFixed(2)))}
            title={tx("Verkleinern", "Zoom out")}
          >
            <Minus size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setZoom((z) => Math.min(2.2, +(z + 0.15).toFixed(2)))}
            title={tx("Vergrößern", "Zoom in")}
          >
            <Plus size={14} />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
            title={tx("Ansicht zurücksetzen", "Reset view")}
          >
            <RotateCcw size={14} />
          </button>
        </div>
      </div>

      <div
        className="object-graph-canvas"
        onPointerDown={(e) => {
          if ((e.target as Element).closest("[data-graph-node]")) return;
          setDragging({ startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y });
        }}
        onPointerMove={(e) => {
          if (!dragging) return;
          setPan({
            x: dragging.origX + (e.clientX - dragging.startX),
            y: dragging.origY + (e.clientY - dragging.startY),
          });
        }}
        onPointerUp={() => setDragging(null)}
        onPointerLeave={() => setDragging(null)}
      >
        <svg viewBox="0 0 840 520" className="object-graph-svg">
          <defs>
            <marker
              id="seshat-graph-arrow"
              viewBox="0 0 10 10"
              refX="22"
              refY="5"
              markerWidth="6"
              markerHeight="6"
              orient="auto-start-reverse"
            >
              <path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="currentColor" opacity="0.55" />
            </marker>
          </defs>

          <g transform={`translate(${pan.x} ${pan.y}) translate(420 260) scale(${zoom}) translate(-420 -260)`}>
            {/* Edges */}
            {edges.map((e) => {
              const a = posById.get(e.from);
              const b = posById.get(e.to);
              if (!a || !b) return null;
              const dimmed =
                highlightedSet !== null && !(e.from === hoveredId || e.to === hoveredId);
              const mx = (a.x + b.x) / 2;
              const my = (a.y + b.y) / 2;
              return (
                <g key={e.id} opacity={dimmed ? 0.14 : 0.82}>
                  <line
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    stroke={e.kind === "fact" ? "var(--accent)" : "var(--border-strong)"}
                    strokeWidth={e.kind === "fact" ? 1.8 : 1.3}
                    strokeDasharray={e.kind === "doc" ? "4 3" : undefined}
                    markerEnd="url(#seshat-graph-arrow)"
                  />
                  {e.label && e.label !== "@" && (
                    <text
                      x={mx}
                      y={my - 4}
                      textAnchor="middle"
                      fontSize="9.5"
                      fill="var(--text-muted)"
                      className="object-graph-edge-label"
                    >
                      {e.label.length > 18 ? `${e.label.slice(0, 17)}…` : e.label}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Nodes */}
            {nodes.map((n) => {
              const isCenter = n.hop === 0;
              const radius = isCenter ? 22 : n.hop === 1 ? 16 : 12;
              const dimmed = highlightedSet !== null && !highlightedSet.has(n.id);
              const label = n.title.length > 22 ? `${n.title.slice(0, 21)}…` : n.title;
              return (
                <g
                  key={n.id}
                  data-graph-node="true"
                  transform={`translate(${n.x} ${n.y})`}
                  opacity={dimmed ? 0.22 : 1}
                  style={{ cursor: isCenter ? "default" : "pointer" }}
                  onMouseEnter={() => setHoveredId(n.id)}
                  onMouseLeave={() => setHoveredId(null)}
                  onClick={() => {
                    if (!isCenter) onSelectEntity(n.id);
                  }}
                >
                  <title>
                    {n.icon} {n.title}
                    {n.typeLabel ? ` (${n.typeLabel})` : ""}
                  </title>
                  {isCenter && (
                    <circle
                      r={radius + 5}
                      fill="none"
                      stroke={n.color}
                      strokeWidth="2"
                      strokeOpacity="0.35"
                    />
                  )}
                  <circle
                    r={radius}
                    fill="var(--bg-elevated)"
                    stroke={n.color}
                    strokeWidth={isCenter ? 2.8 : 2}
                  />
                  <text
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={isCenter ? "16" : n.hop === 1 ? "13" : "10"}
                  >
                    {n.icon}
                  </text>
                  <text
                    y={radius + 13}
                    textAnchor="middle"
                    fontSize={isCenter ? "11.5" : "10.5"}
                    fontWeight={isCenter ? "700" : "500"}
                    fill="var(--text)"
                  >
                    {label}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>
      </div>
      <div className="object-graph-hint">
        {tx(
          "Klicke auf einen Knoten zum Öffnen · Ziehen zum Verschieben · Durchgezogene Linien = Relationen, gestrichelt = @-Verweise.",
          "Click any node to open · Drag background to pan · Solid lines = relations, dashed = @mentions.",
        )}
      </div>
    </div>
  );
}
