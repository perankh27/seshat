import type { SeriesPoint, TemporalMode } from "../types";

interface SparklineProps {
  points: SeriesPoint[];
  mode: TemporalMode;
  color?: string | null;
  height?: number;
}

export function Sparkline({ points, mode, color, height = 42 }: SparklineProps) {
  const stroke = color || "var(--accent)";
  if (points.length === 0) {
    return (
      <div style={{ blockSize: height, display: "grid", placeItems: "center", color: "var(--text-faint)", fontSize: "0.74rem" }}>
        Noch keine Messwerte
      </div>
    );
  }

  const width = 220;
  const padX = 4;
  const padY = 5;
  const values = points.map((p) => p.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;

  if (mode === "cumulative") {
    const barGap = 3;
    const barW = Math.max(6, (width - padX * 2 - barGap * (points.length - 1)) / points.length);
    const maxBar = Math.max(max, 1);
    return (
      <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height} aria-hidden="true">
        {points.map((pt, i) => {
          const h = Math.max(4, (pt.value / maxBar) * (height - padY * 2));
          const x = padX + i * (barW + barGap);
          const y = height - padY - h;
          return (
            <rect
              key={pt.factId}
              x={x}
              y={y}
              width={barW}
              height={h}
              rx={3}
              fill={stroke}
              opacity={i === points.length - 1 ? 0.95 : 0.45}
            />
          );
        })}
      </svg>
    );
  }

  if (points.length === 1) {
    return (
      <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height} aria-hidden="true">
        <line
          x1={padX}
          y1={height / 2}
          x2={width - padX}
          y2={height / 2}
          stroke={stroke}
          strokeWidth={1.5}
          strokeDasharray="4 4"
          opacity={0.45}
        />
        <circle cx={width - padX - 4} cy={height / 2} r={4} fill={stroke} />
      </svg>
    );
  }

  const coords = points.map((pt, i) => {
    const x = padX + (i / (points.length - 1)) * (width - padX * 2);
    const y = padY + (1 - (pt.value - min) / span) * (height - padY * 2);
    return { x, y, pt };
  });

  const linePath = coords
    .map((c, i) => `${i === 0 ? "M" : "L"} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(" ");

  const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${height - 1} L ${coords[0].x.toFixed(1)} ${height - 1} Z`;
  const last = coords[coords.length - 1];

  return (
    <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height} aria-hidden="true">
      <path d={areaPath} fill={stroke} opacity={0.12} />
      <path
        d={linePath}
        fill="none"
        stroke={stroke}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={last.x} cy={last.y} r={3.5} fill={stroke} />
    </svg>
  );
}
