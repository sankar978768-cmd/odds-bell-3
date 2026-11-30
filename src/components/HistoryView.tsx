import React, { useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { AlertLogEntry } from '../types';
import { formatOdds } from '../utils/format';

interface HistoryViewProps {
  entries: AlertLogEntry[];
  onClear: () => void;
}

const TYPE_LABELS: Record<AlertLogEntry['type'], { label: string; colorClass: string }> = {
  triggered: { label: 'Target Hit', colorClass: 'text-emerald-400' },
  ntfy_sent: { label: 'Phone Sent', colorClass: 'text-sky-300' },
  ntfy_failed: { label: 'Push Failed', colorClass: 'text-rose-400' },
  drill: { label: 'Alarm Drill', colorClass: 'text-amber-300' },
  started: { label: 'Window Started', colorClass: 'text-sky-300' },
  expired: { label: 'Duration Ended', colorClass: 'text-slate-300' },
  api_error: { label: 'Feed Notice', colorClass: 'text-rose-300' },
};

export const HistoryView: React.FC<HistoryViewProps> = ({ entries, onClear }) => {
  const [filter, setFilter] = useState<'all' | AlertLogEntry['type']>('all');

  const filtered = entries.filter((item) => (filter === 'all' ? true : item.type === filter));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-[#121826] p-1 border border-slate-800">
          {(
            [
              { id: 'all', label: 'All Events' },
              { id: 'triggered', label: 'Target Hits' },
              { id: 'ntfy_sent', label: 'Phone Pushes' },
              { id: 'drill', label: 'Drills' },
              { id: 'api_error', label: 'Notices' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                filter === tab.id ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {entries.length > 0 && (
          <button
            type="button"
            onClick={onClear}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#121826] px-3 py-1.5 text-xs font-medium text-slate-400 hover:text-rose-300 hover:border-rose-500/40 transition-colors whitespace-nowrap"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear Log
          </button>
        )}
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-800 bg-[#121826]">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-800 text-xs font-medium text-slate-400">
              <th className="py-3.5 px-5">Time</th>
              <th className="py-3.5 px-4">Event</th>
              <th className="py-3.5 px-4">Team</th>
              <th className="py-3.5 px-4 text-right">Odds</th>
              <th className="py-3.5 px-5">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80 text-sm">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-10 px-5 text-center text-slate-400">
                  No alert activity recorded yet. Triggered alarms, drills, and ntfy phone deliveries
                  appear here.
                </td>
              </tr>
            ) : (
              filtered.map((entry) => {
                const meta = TYPE_LABELS[entry.type];
                return (
                  <tr key={entry.id} className="hover:bg-slate-800/30 transition-colors">
                    <td className="py-3 px-5 font-mono text-xs text-slate-400 tabular-nums whitespace-nowrap">
                      {new Date(entry.ts).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </td>
                    <td className={`py-3 px-4 text-xs font-semibold whitespace-nowrap ${meta.colorClass}`}>
                      {meta.label}
                    </td>
                    <td className="py-3 px-4 font-medium text-white whitespace-nowrap">
                      {entry.team}
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs text-slate-200 tabular-nums whitespace-nowrap">
                      {entry.price ? formatOdds(entry.price) : '—'}
                      {entry.targetOdds ? (
                        <span className="text-slate-500"> / {formatOdds(entry.targetOdds)}</span>
                      ) : null}
                    </td>
                    <td className="py-3 px-5 text-xs text-slate-300 max-w-md">{entry.message}</td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
