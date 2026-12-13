import { useMemo, useState } from 'react';
import type { BaseUnit, PurchaseObservation } from '../types/models';
import {
  buildPriceHistoryChartModel,
  type PricePoint,
} from '../domain/priceHistory';

export interface PriceHistoryChartProps {
  history: readonly PurchaseObservation[];
  unit: BaseUnit;
}

function getDeltaMeta(deltaPercent: number | null): {
  label: string;
  tone: 'danger' | 'success' | 'neutral';
} | null {
  if (deltaPercent === null) return null;
  if (deltaPercent > 0.5) {
    return { label: `+${deltaPercent}%`, tone: 'danger' };
  }
  if (deltaPercent < -0.5) {
    return { label: `${deltaPercent}%`, tone: 'success' };
  }
  return { label: 'Stable', tone: 'neutral' };
}

export function PriceHistoryChart({ history, unit }: PriceHistoryChartProps) {
  const model = useMemo(
    () => buildPriceHistoryChartModel(history, unit),
    [history, unit],
  );
  const [selectedPointId, setSelectedPointId] = useState<string | null>(null);

  if (!model) {
    return (
      <div className="card card-stack" data-testid="price-history-empty">
        <h3 className="section-title" style={{ fontSize: 15 }}>
          Price History
        </h3>
        <p className="muted-text">No priced purchases recorded yet.</p>
      </div>
    );
  }

  const latestPoint = model.allPoints[model.allPoints.length - 1];
  const selectedPoint: PricePoint =
    model.allPoints.find((pt) => pt.id === selectedPointId) ?? latestPoint;
  const deltaMeta = getDeltaMeta(model.deltaPercent);
  const isMultiSeries = model.series.length > 1;

  return (
    <div className="card card-stack" data-testid="price-history-chart">
      <div className="row-between">
        <h3 className="section-title" style={{ fontSize: 15 }}>
          Price History (RON/{model.unitDisplay})
        </h3>
        {deltaMeta && (
          <span
            className={`pill pill-${deltaMeta.tone}`}
            data-testid="price-delta-badge"
          >
            {deltaMeta.label}
          </span>
        )}
      </div>

      <div className="price-stats-strip" data-testid="price-stats-strip">
        <div className="price-stat-item">
          <span className="price-stat-label">Min</span>
          <strong className="price-stat-value" data-testid="price-stat-min">
            {model.minPrice.toFixed(2)}
          </strong>
        </div>
        <div className="price-stat-item">
          <span className="price-stat-label">Avg</span>
          <strong className="price-stat-value" data-testid="price-stat-avg">
            {model.avgPrice.toFixed(2)}
          </strong>
        </div>
        <div className="price-stat-item">
          <span className="price-stat-label">Max</span>
          <strong className="price-stat-value" data-testid="price-stat-max">
            {model.maxPrice.toFixed(2)}
          </strong>
        </div>
      </div>

      <div className="price-chart-frame">
        <svg
          className="price-chart-svg"
          viewBox={`0 0 ${model.width} ${model.height}`}
          role="img"
          aria-label={`Price history graph in RON per ${model.unitDisplay}`}
          data-testid="price-history-svg"
        >
          {/* Horizontal gridlines + Y-axis labels */}
          {model.gridLines.map((line, idx) => (
            <g key={`grid-${idx}`}>
              <line
                x1={model.plotLeft}
                y1={line.y}
                x2={model.plotRight}
                y2={line.y}
                className="price-chart-gridline"
              />
              <text
                x={model.plotLeft - 6}
                y={line.y + 3.5}
                textAnchor="end"
                className="price-chart-axis-text"
              >
                {line.label}
              </text>
            </g>
          ))}

          {/* X-axis date ticks */}
          {model.xTicks.map((tick, idx) => (
            <text
              key={`xtick-${idx}`}
              x={tick.x}
              y={model.height - 6}
              textAnchor={tick.anchor}
              className="price-chart-axis-text"
            >
              {tick.label}
            </text>
          ))}

          {/* Subtle area fill for single-series charts */}
          {model.singleSeriesAreaPath && (
            <path
              d={model.singleSeriesAreaPath}
              fill={model.series[0].color}
              fillOpacity={0.12}
              data-testid="price-series-area"
            />
          )}

          {/* One stroke path per variant series */}
          {model.series.map((series) =>
            series.svgPath ? (
              <path
                key={`line-${series.id}`}
                d={series.svgPath}
                fill="none"
                stroke={series.color}
                strokeWidth={2.5}
                strokeLinecap="round"
                strokeLinejoin="round"
                data-testid={`price-series-line-${series.id}`}
              />
            ) : null,
          )}

          {/* Interactive data points across all series */}
          {model.series.map((series) =>
            series.points.map((pt) => {
              const isSelected = pt.id === selectedPoint.id;
              return (
                <g key={pt.id}>
                  <circle
                    cx={pt.x}
                    cy={pt.y}
                    r={isSelected ? 5.5 : 3.5}
                    fill={series.color}
                    stroke="var(--bg-surface)"
                    strokeWidth={isSelected ? 2 : 1.5}
                    className="price-chart-point"
                    role="button"
                    tabIndex={0}
                    aria-label={`${pt.seriesLabel} on ${pt.dateLabel}: ${pt.effectiveUnitPrice.toFixed(2)} RON per ${model.unitDisplay}`}
                    data-testid={`price-point-${pt.id}`}
                    onClick={() => setSelectedPointId(pt.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedPointId(pt.id);
                      }
                    }}
                  />
                </g>
              );
            }),
          )}
        </svg>
      </div>

      {/* Selected purchase point readout */}
      <div className="price-point-readout" data-testid="price-point-readout">
        <span
          className="price-legend-dot"
          style={{ background: selectedPoint.color }}
          aria-hidden="true"
        />
        <span className="price-point-readout-text">
          {isMultiSeries ? <strong>{selectedPoint.seriesLabel} • </strong> : null}
          <strong>{selectedPoint.effectiveUnitPrice.toFixed(2)} RON/{model.unitDisplay}</strong>
          {' on '}
          {selectedPoint.dateLabel}
          {selectedPoint.discount > 0
            ? ` (shelf ${selectedPoint.shelfUnitPrice.toFixed(2)}, -${selectedPoint.discount.toFixed(2)} RON off)`
            : ''}
        </span>
      </div>

      {/* Multi-variant color legend when 2+ grouped/merged items are plotted */}
      {isMultiSeries && (
        <div className="price-chart-legend" data-testid="price-chart-legend">
          {model.series.map((series) => {
            const seriesLast = series.points[series.points.length - 1];
            const isActiveSeries = selectedPoint.seriesId === series.id;
            return (
              <button
                key={series.id}
                type="button"
                className="price-legend-chip"
                aria-pressed={isActiveSeries}
                data-testid={`price-legend-${series.id}`}
                onClick={() => setSelectedPointId(seriesLast.id)}
              >
                <span
                  className="price-legend-dot"
                  style={{ background: series.color }}
                  aria-hidden="true"
                />
                <span className="price-legend-name">{series.label}</span>
                <span className="price-legend-price">
                  {series.latestPrice.toFixed(2)}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {model.allPoints.length === 1 && (
        <p className="muted-text" style={{ margin: 0 }}>
          Buy at least once more to see a price trend line.
        </p>
      )}
    </div>
  );
}
