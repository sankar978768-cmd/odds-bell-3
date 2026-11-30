import React from 'react';
import { BellOff, BellRing, ExternalLink, Send } from 'lucide-react';
import type { OddsAlarm, UserPreferences } from '../types';
import {
  calculateBetOutcome,
  formatMoney,
  formatOdds,
  impliedProbability,
  isValidSafeHttpsUrl,
} from '../utils/format';

interface TriggeredBannerProps {
  alarms: OddsAlarm[];
  currency: UserPreferences['currency'];
  defaultBookmakerUrl: string;
  isSoundPlaying: boolean;
  onAcknowledge: (alarmId: string) => void;
  onResendPhone: (alarmId: string) => void;
  onSilenceAll: () => void;
  sendingPushId: string | null;
}

export const TriggeredBanner: React.FC<TriggeredBannerProps> = ({
  alarms,
  currency,
  defaultBookmakerUrl,
  isSoundPlaying,
  onAcknowledge,
  onResendPhone,
  onSilenceAll,
  sendingPushId,
}) => {
  if (alarms.length === 0) return null;

  return (
    <section
      aria-label="Triggered odds alarms"
      className="mb-6 rounded-xl border border-emerald-500/50 bg-[#0D1E19] p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-emerald-500/20">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-300 shrink-0">
            <BellRing className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-lg font-semibold text-white">
              Target Odds Reached — Ready to Place Bet
            </h2>
            <p className="text-sm text-emerald-200/80">
              {alarms.length === 1
                ? 'Your target price has been hit. Jump to your exchange now.'
                : `${alarms.length} watched teams have hit their target odds.`}
            </p>
          </div>
        </div>

        {isSoundPlaying && (
          <button
            type="button"
            onClick={onSilenceAll}
            className="inline-flex items-center gap-2 rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-4 py-2 text-sm font-medium text-emerald-100 hover:bg-emerald-500/25 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          >
            <BellOff className="h-4 w-4" />
            Silence Siren
          </button>
        )}
      </div>

      <div className="divide-y divide-emerald-500/15">
        {alarms.map((alarm) => {
          const hitOdds = alarm.triggeredPrice ?? alarm.currentPrice ?? alarm.targetOdds;
          const calc = calculateBetOutcome(alarm.stake, hitOdds, alarm.side);
          const betUrl = isValidSafeHttpsUrl(alarm.bookmakerUrl)
            ? alarm.bookmakerUrl
            : isValidSafeHttpsUrl(defaultBookmakerUrl)
              ? defaultBookmakerUrl
              : '';

          return (
            <div
              key={alarm.id}
              className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pt-4 first:pt-4"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="text-xl font-semibold text-white">{alarm.team}</span>
                  <span className="font-mono text-2xl font-bold text-emerald-400 tabular-nums">
                    {formatOdds(hitOdds)}
                  </span>
                  <span className="text-sm text-emerald-200/80 font-mono tabular-nums">
                    Target {formatOdds(alarm.targetOdds)}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-300">
                  {alarm.matchLabel && (
                    <>
                      <span className="font-medium text-white">{alarm.matchLabel}</span>
                      <span aria-hidden="true">·</span>
                    </>
                  )}
                  <span>{alarm.side === 'lay' ? 'Lay market' : 'Back market'}</span>
                  <span aria-hidden="true">·</span>
                  <span>Implied {impliedProbability(hitOdds)}</span>
                  {alarm.stake > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono tabular-nums">
                        Stake {formatMoney(alarm.stake, currency)} →{' '}
                        {alarm.side === 'lay'
                          ? `Win ${formatMoney(calc.profit, currency)} (Liability ${formatMoney(calc.liability, currency)})`
                          : `Profit ${formatMoney(calc.profit, currency)} (Return ${formatMoney(calc.payout, currency)})`}
                      </span>
                    </>
                  )}
                  {alarm.bestBookmaker && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{alarm.bestBookmaker}</span>
                    </>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                {betUrl && (
                  <a
                    href={betUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300"
                  >
                    Place Bet Now
                    <ExternalLink className="h-4 w-4" />
                  </a>
                )}

                <button
                  type="button"
                  onClick={() => onResendPhone(alarm.id)}
                  disabled={sendingPushId === alarm.id}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-[#121826] px-3.5 py-2.5 text-sm font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400"
                >
                  <Send className="h-4 w-4" />
                  {sendingPushId === alarm.id ? 'Sending...' : 'Ping Phone'}
                </button>

                <button
                  type="button"
                  onClick={() => onAcknowledge(alarm.id)}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3.5 py-2.5 text-sm font-medium text-slate-300 hover:bg-slate-800 hover:text-white transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400"
                >
                  Acknowledge
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
