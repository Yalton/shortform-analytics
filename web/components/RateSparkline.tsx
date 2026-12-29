import { useState, type KeyboardEvent, type MouseEvent } from "react";

import type { OverviewHistoryPoint } from "../../src/services/overview.js";
import { formatDate, formatMetric, formatShortDate } from "../format.js";

type SparklinePoint = Pick<OverviewHistoryPoint, "capturedAt" | "value"> & {
  sampleSize?: number | undefined;
};

type RateSparklineProps = {
  provider: string;
  metricLabel: string;
  points: SparklinePoint[];
  variant?: "inline" | "full";
  formatValue?: (value: number | null) => string;
};

type Coordinate = {
  x: number;
  y: number;
  value: number;
  capturedAt: string;
  sampleSize?: number | undefined;
};

function computeCoordinates(
  points: SparklinePoint[],
  box: { width: number; height: number; padLeft: number; padRight: number; padTop: number; padBottom: number },
): { coordinates: Array<Coordinate | null>; min: number; max: number } {
  const known = points.map((p) => p.value).filter((v): v is number => v !== null);
  if (known.length < 2) return { coordinates: [], min: 0, max: 0 };

  const min = Math.min(...known);
  const max = Math.max(...known);
  const span = max - min;
  const plotW = box.width - box.padLeft - box.padRight;
  const plotH = box.height - box.padTop - box.padBottom;

  const coordinates = points.map((point, index) => {
    if (point.value === null) return null;
    const x = points.length === 1
      ? box.padLeft + plotW / 2
      : box.padLeft + (index / (points.length - 1)) * plotW;
    const ratio = span === 0 ? 0.5 : (point.value - min) / span;
    const y = box.padTop + (1 - ratio) * plotH;
    return { x, y, value: point.value, capturedAt: point.capturedAt, sampleSize: point.sampleSize };
  });
  return { coordinates, min, max };
}

function contiguousSegments(coordinates: Array<Coordinate | null>): Coordinate[][] {
  const segments: Coordinate[][] = [];
  let current: Coordinate[] = [];
  for (const coordinate of coordinates) {
    if (coordinate) {
      current.push(coordinate);
    } else if (current.length > 0) {
      segments.push(current);
      current = [];
    }
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

function nearestIndex(coordinates: Array<Coordinate | null>, x: number): number | null {
  let best: number | null = null;
  let bestDist = Number.POSITIVE_INFINITY;
  coordinates.forEach((coord, index) => {
    if (!coord) return;
    const dist = Math.abs(coord.x - x);
    if (dist < bestDist) {
      bestDist = dist;
      best = index;
    }
  });
  return best;
}

export function RateSparkline({
  provider,
  metricLabel,
  points,
  variant = "inline",
  formatValue = formatMetric,
}: RateSparklineProps) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const reported = points.filter((point) => point.value !== null);
  if (reported.length < 2) {
    return <span className="sparkline-empty" role="status">Trend chart collecting</span>;
  }

  const isFull = variant === "full";
  const box = isFull
    ? { width: 760, height: 180, padLeft: 8, padRight: 8, padTop: 10, padBottom: 10 }
    : { width: 160, height: 36, padLeft: 4, padRight: 4, padTop: 5, padBottom: 5 };

  const { coordinates, min, max } = computeCoordinates(points, box);
  const segments = contiguousSegments(coordinates);
  const unavailableCount = points.length - reported.length;
  const label = `${provider} ${metricLabel} trend`;
  const latestIndex = coordinates.reduce((latest, point, index) => (point ? index : latest), -1);
  const activePoint = activeIndex === null ? null : coordinates[activeIndex] ?? null;
  const tooltipLeft = activePoint ? Math.min(86, Math.max(14, (activePoint.x / box.width) * 100)) : 50;
  const tooltipId = `sparkline-tooltip-${provider}-${metricLabel}`.replace(/[^a-z0-9-]+/gi, "-").toLowerCase();
  const sampleSizeDescription = points.some((point) => point.sampleSize !== undefined)
    ? ` Sample sizes ${points.map((point) => (point.sampleSize === undefined ? "unavailable" : point.sampleSize)).join(", ")}.`
    : "";

  const handleMouseMove = (event: MouseEvent<SVGSVGElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0) return;
    const viewBoxX = ((event.clientX - rect.left) / rect.width) * box.width;
    setActiveIndex(nearestIndex(coordinates, viewBoxX));
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const reportedIndexes = coordinates.flatMap((point, index) => (point ? [index] : []));
    if (reportedIndexes.length === 0) return;
    const currentPos = activeIndex === null
      ? reportedIndexes.length - 1
      : Math.max(0, reportedIndexes.indexOf(activeIndex));
    const nextPos = event.key === "Home"
      ? 0
      : event.key === "End"
        ? reportedIndexes.length - 1
        : Math.min(reportedIndexes.length - 1, Math.max(0, currentPos + (event.key === "ArrowRight" ? 1 : -1)));
    event.preventDefault();
    setActiveIndex(reportedIndexes[nextPos] ?? latestIndex);
  };

  const midValue = (min + max) / 2;
  const midPoint = points[Math.floor(points.length / 2)];

  const svgElement = (
    <svg
      className="rate-sparkline"
      viewBox={`0 0 ${box.width} ${box.height}`}
      preserveAspectRatio={isFull ? "none" : "xMidYMid meet"}
      role="img"
      aria-label={label}
      onMouseMove={handleMouseMove}
      onMouseLeave={() => setActiveIndex(null)}
    >
      <title>{label}</title>
      <desc>
        {reported.length} reported observations{unavailableCount > 0 ? `; ${unavailableCount} unavailable` : ""}.
        Latest value {formatValue(reported[reported.length - 1]?.value ?? null)}.{sampleSizeDescription}
      </desc>
      <g aria-hidden="true">
        {isFull ? (
          [0, 0.5, 1].map((step) => {
            const y = box.padTop + step * (box.height - box.padTop - box.padBottom);
            return (
              <line
                key={step}
                className="chart-gridline"
                vectorEffect="non-scaling-stroke"
                x1={box.padLeft}
                x2={box.width - box.padRight}
                y1={y}
                y2={y}
              />
            );
          })
        ) : (
          <line
            className="sparkline-baseline"
            x1={box.padLeft}
            x2={box.width - box.padRight}
            y1={box.height - box.padBottom}
            y2={box.height - box.padBottom}
          />
        )}
        {activePoint && isFull ? (
          <line
            className="chart-crosshair"
            vectorEffect="non-scaling-stroke"
            x1={activePoint.x}
            x2={activePoint.x}
            y1={box.padTop}
            y2={box.height - box.padBottom}
          />
        ) : null}
        {segments.filter((segment) => segment.length > 1).map((segment, index) => (
          <polyline
            key={index}
            vectorEffect={isFull ? "non-scaling-stroke" : undefined}
            points={segment.map((point) => `${point.x},${point.y}`).join(" ")}
          />
        ))}
        {!isFull ? coordinates.map((point, index) => (point ? (
          <circle key={index} cx={point.x} cy={point.y} r={activeIndex === index ? "3.5" : "1.8"} />
        ) : null)) : null}
      </g>
    </svg>
  );

  return (
    <div
      className={`rate-sparkline-wrap${isFull ? " full" : ""}`}
      role="group"
      aria-label={`${label} observations`}
      aria-describedby={activePoint ? tooltipId : undefined}
      tabIndex={0}
      onFocus={() => setActiveIndex(latestIndex)}
      onBlur={() => setActiveIndex(null)}
      onKeyDown={handleKeyDown}
    >
      {isFull ? (
        <div className="chart-frame">
          <div className="chart-y-axis" aria-hidden="true">
            <span>{formatValue(max)}</span>
            <span>{formatValue(midValue)}</span>
            <span>{formatValue(min)}</span>
          </div>
          <div className="chart-plot-area">
            {svgElement}
            {activePoint ? (
              <span
                className="chart-active-dot"
                aria-hidden="true"
                style={{
                  left: `${(activePoint.x / box.width) * 100}%`,
                  top: `${(activePoint.y / box.height) * 100}%`,
                }}
              />
            ) : null}
          </div>
          <div className="chart-x-axis" aria-hidden="true">
            <span>{formatShortDate(points[0]?.capturedAt)}</span>
            {midPoint && points.length > 2 ? <span>{formatShortDate(midPoint.capturedAt)}</span> : null}
            <span>{formatShortDate(points[points.length - 1]?.capturedAt)}</span>
          </div>
        </div>
      ) : svgElement}
      {activePoint ? (
        <div className="rate-sparkline-tooltip" id={tooltipId} role="tooltip" style={{ left: `${tooltipLeft}%` }}>
          <span>{formatDate(activePoint.capturedAt)}</span>
          <strong>{formatValue(activePoint.value)}</strong>
          <span>
            {activePoint.sampleSize === undefined
              ? "Sample size unavailable"
              : `${activePoint.sampleSize} ${activePoint.sampleSize === 1 ? "item" : "items"}`}
          </span>
        </div>
      ) : null}
    </div>
  );
}
