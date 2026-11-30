import React from 'react';
import type { PricePoint } from '../types';

interface SparklineProps {
  points: PricePoint[];
  targetOdds: number;
  triggered?: boolean;
}

export const Sparkline: React.FC<SparklineProps> = ({ points, targetOdds, triggered }) => {
  const width = 180;
  const height = 46;
  const padY = 6;
  const padX = 4;

  if (points.length === 0) {
    return (
      <div className="w-[180px] h-[46px] flex items-center justify-center border border-slate-800/80 rounded-md bg-[#0E131F]">
        <span className="text-xs text-slate-400 font-mono tabular-nums">
          Target {targetOdds.toFixed(2)}
        </span>
      </div>
    );
  }

  const values = [...points.map((p) => p.price), targetOdds];
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const span = Math.max(maxVal - minVal, 0.08);
  const paddedMin = minVal - span * 0.15;
  const paddedMax = maxVal + span * 0.15;
  const range = paddedMax - paddedMin;

  const toY = (val: number) =>
    height - padY - ((val - paddedMin) / range) * (height - padY * 2);

  const toX = (idx: number) => {
    if (points.length === 1) return width / 2;
    return padX + (idx / (points.length - 1)) * (width - padX * 2);
  };

  const targetY = toY(targetOdds);
  const coords = points.map((pt, i) => ({ x: toX(i), y: toY(pt.price) }));
  const linePath = coords
    .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(' ');

  const last = coords[coords.length - 1];
  const strokeColor = triggered ? '#10B981' : '#38BDF8';

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="overflow-visible shrink-0"
      role="img"
      aria-label={`Price history chart relative to target odds ${targetOdds.toFixed(2)}`}
    >
      {/* Dashed horizontal target threshold */}
      <line
        x1={padX}
        y1={targetY}
        x2={width - padX}
        y2={targetY}
        stroke="#10B981"
        strokeOpacity="0.65"
        strokeWidth="1"
        strokeDasharray="3 3"
      />

      {/* Price line */}
      {points.length > 1 && (
        <path
          d={linePath}
          fill="none"
          stroke={strokeColor}
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}

      {/* Latest point marker */}
      <circle cx={last.x} cy={last.y} r="3.2" fill={strokeColor} />
    </svg>
  );
};
