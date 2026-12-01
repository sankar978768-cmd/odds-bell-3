import React, { useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  RefreshCw,
  Send,
  ShieldCheck,
  Smartphone,
  Trash2,
} from 'lucide-react';
import type { ServerStatus, UserPreferences } from '../types';
import {
  getActiveApiBaseUrl,
  getBuildApiBaseUrl,
  getSavedApiBaseUrl,
  saveApiBaseUrl,
} from '../utils/api';
import {
  apiGetSports,
  apiSaveConfig,
  apiTestConfiguredServer,
  apiTestNtfy,
  getBackendMode,
  hasSavedManualOddsKey,
} from '../utils/apiClient';

interface EnvSecretsViewProps {
  status: ServerStatus | null;
  preferences: UserPreferences;
  onUpdatePreferences: (patch: Partial<UserPreferences>) => void;
  onRefreshStatus: () => Promise<void>;
  onToast: (text: string, tone?: 'ok' | 'err') => void;
}

export const EnvSecretsView: React.FC<EnvSecretsViewProps> = ({
  status,
  preferences,
  onUpdatePreferences,
  onRefreshStatus,
  onToast,
}) => {
  // ODDS_API_KEY manual entry (never persisted to localStorage; sent strictly to server memory)
  const [oddsKeyInput, setOddsKeyInput] = useState('');
  const [showOddsKey, setShowOddsKey] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [testingKey, setTestingKey] = useState(false);
  const [keyFeedback, setKeyFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // NTFY_TOPIC manual entry
  const [ntfyInput, setNtfyInput] = useState(
    () => preferences.ntfyTopic || status?.defaultNtfyTopic || ''
  );
  const [savingNtfy, setSavingNtfy] = useState(false);
  const [testingNtfy, setTestingNtfy] = useState(false);
  const [ntfyFeedback, setNtfyFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  // VITE_API_BASE_URL manual override (essential for Android APK runtime host configuration)
  const [apiBaseInput, setApiBaseInput] = useState(() => getSavedApiBaseUrl() || getBuildApiBaseUrl());
  const [testingServer, setTestingServer] = useState(false);
  const [serverFeedback, setServerFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const handleSaveOddsKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = oddsKeyInput.trim();
    if (!trimmed) {
      setKeyFeedback({ ok: false, text: 'Paste your Odds API key from the-odds-api.com first.' });
      return;
    }

    setSavingKey(true);
    setKeyFeedback(null);
    try {
      const data = await apiSaveConfig({ oddsApiKey: trimmed });

      setOddsKeyInput('');
      setShowOddsKey(false);
      await onRefreshStatus();
      const targetNote =
        data.mode === 'standalone'
          ? 'saved permanently on this device (Standalone Direct Mode)'
          : 'saved permanently until manually cleared';
      setKeyFeedback({
        ok: true,
        text: `ODDS_API_KEY ${targetNote} (${data.oddsApiKeyHint || 'active'}). Click Test Live Feed to verify.`,
      });
      onToast('ODDS_API_KEY saved');
    } catch (err) {
      setKeyFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Unable to save ODDS_API_KEY',
      });
    } finally {
      setSavingKey(false);
    }
  };

  const handleClearOddsKey = async () => {
    setSavingKey(true);
    setKeyFeedback(null);
    try {
      const data = await apiSaveConfig({ clearOddsApiKey: true });
      await onRefreshStatus();
      setKeyFeedback({
        ok: true,
        text: data.oddsApiConfigured
          ? 'Manual override cleared — reverted to server environment variable.'
          : 'Manual ODDS_API_KEY cleared.',
      });
      onToast('Manual API key cleared');
    } catch (err) {
      setKeyFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Unable to clear API key',
      });
    } finally {
      setSavingKey(false);
    }
  };

  const handleTestOddsFeed = async () => {
    setTestingKey(true);
    setKeyFeedback(null);
    try {
      const data = await apiGetSports();
      await onRefreshStatus();
      const sportCount = Array.isArray(data.sports) ? data.sports.length : 0;
      const creditsText =
        typeof data.creditsRemaining === 'number'
          ? ` · ${data.creditsRemaining.toLocaleString()} credits remaining`
          : '';
      setKeyFeedback({
        ok: true,
        text: `Connected — ${sportCount} active competitions available${creditsText}.`,
      });
      onToast('Live Odds API verified');
    } catch (err) {
      setKeyFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Live Odds API verification failed',
      });
    } finally {
      setTestingKey(false);
    }
  };

  const handleSaveNtfyTopic = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = ntfyInput.trim();

    setSavingNtfy(true);
    setNtfyFeedback(null);
    try {
      await apiSaveConfig({ ntfyTopic: trimmed });

      onUpdatePreferences({ ntfyTopic: trimmed });
      await onRefreshStatus();
      setNtfyFeedback({
        ok: true,
        text: trimmed ? `NTFY_TOPIC set to ntfy.sh/${trimmed}.` : 'NTFY_TOPIC cleared.',
      });
      onToast(trimmed ? `Saved ntfy topic: ${trimmed}` : 'Cleared ntfy topic');
    } catch (err) {
      setNtfyFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Unable to save NTFY_TOPIC',
      });
    } finally {
      setSavingNtfy(false);
    }
  };

  const handleTestNtfy = async () => {
    const topic = ntfyInput.trim() || preferences.ntfyTopic.trim();
    if (!topic) {
      setNtfyFeedback({ ok: false, text: 'Enter your ntfy.sh topic name first.' });
      return;
    }

    setTestingNtfy(true);
    setNtfyFeedback(null);
    try {
      await apiTestNtfy(topic, preferences.defaultBookmakerUrl);
      setNtfyFeedback({
        ok: true,
        text: `Test push delivered to ntfy.sh/${topic}. Check your phone.`,
      });
      onToast('Test phone push sent');
    } catch (err) {
      setNtfyFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Test push failed',
      });
    } finally {
      setTestingNtfy(false);
    }
  };

  const handleSaveApiBase = async (e: React.FormEvent) => {
    e.preventDefault();
    setServerFeedback(null);
    const result = saveApiBaseUrl(apiBaseInput);
    if (!result.ok) {
      setServerFeedback({ ok: false, text: result.error || 'Invalid server URL.' });
      return;
    }
    setApiBaseInput(result.normalized);
    await onRefreshStatus();
    setServerFeedback({
      ok: true,
      text: result.normalized
        ? `API requests now route to ${result.normalized}.`
        : 'Cleared custom server URL (using default origin / Standalone Direct Mode).',
    });
    onToast('Backend server URL updated');
  };

  const handleTestServerConnection = async () => {
    setTestingServer(true);
    setServerFeedback(null);
    try {
      const data = await apiTestConfiguredServer();
      await onRefreshStatus();
      setServerFeedback({
        ok: true,
        text: `Server reachable · ${data.activeAlarms ?? 0} active watchers · Live feed ${
          data.oddsApiConfigured ? 'connected' : 'key needed'
        }.`,
      });
    } catch (err) {
      setServerFeedback({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : 'Unable to reach backend server.',
      });
    } finally {
      setTestingServer(false);
    }
  };

  const activeBase = getActiveApiBaseUrl();
  const keySourceLabel =
    status?.oddsApiKeySource === 'manual'
      ? `Manual Entry (${status.oddsApiKeyHint || 'active'})`
      : status?.oddsApiKeySource === 'env'
        ? `Server Env (${status.oddsApiKeyHint || 'active'})`
        : 'Not set';

  const ntfySourceLabel =
    status?.ntfyTopicSource === 'manual'
      ? `Manual (${status.defaultNtfyTopic})`
      : status?.ntfyTopicSource === 'env'
        ? `Server Env (${status.defaultNtfyTopic})`
        : preferences.ntfyTopic
          ? `Local (${preferences.ntfyTopic})`
          : 'Not set';

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
      {/* Left Column: Manual Environment Variable Forms */}
      <div className="xl:col-span-8 space-y-6">
        {/* 1. ODDS_API_KEY */}
        <section className="rounded-xl border border-slate-800 bg-[#121826] p-6">
          <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-800">
            <div>
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h2 className="text-lg font-semibold text-white">The Odds API Key</h2>
                <span className="font-mono text-xs text-slate-400">ODDS_API_KEY</span>
                <span
                  className={`text-xs font-semibold ${
                    status?.oddsApiConfigured ? 'text-emerald-400' : 'text-amber-300'
                  }`}
                >
                  {status?.oddsApiConfigured ? 'Connected' : 'Required for Live Odds'}
                </span>
              </div>
              <p className="mt-1 text-sm text-slate-400">
                Enter your free key from{' '}
                <span className="font-mono text-slate-200">the-odds-api.com</span> to poll live
                Betfair Exchange and bookmaker odds. Saved permanently on your device until you
                manually clear it.
              </p>
            </div>
            <KeyRound className="h-5 w-5 text-emerald-400 shrink-0 mt-0.5" />
          </div>

          <form onSubmit={handleSaveOddsKey} className="mt-5 space-y-3.5">
            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label htmlFor="env-odds-key" className="text-sm font-medium text-slate-200">
                  API Key Value
                </label>
                <span className="font-mono text-xs text-slate-400 tabular-nums">
                  Current: {keySourceLabel}
                </span>
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5">
                <div className="relative flex-1">
                  <input
                    id="env-odds-key"
                    type={showOddsKey ? 'text' : 'password'}
                    value={oddsKeyInput}
                    onChange={(e) => setOddsKeyInput(e.target.value)}
                    placeholder={
                      status?.oddsApiConfigured
                        ? 'Enter a new key to replace current key...'
                        : 'Paste your 32-character Odds API key'
                    }
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] pl-3.5 pr-10 py-2.5 font-mono text-sm text-white placeholder:font-sans placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowOddsKey((v) => !v)}
                    aria-label={showOddsKey ? 'Hide API key' : 'Show API key'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-white"
                  >
                    {showOddsKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={savingKey}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {savingKey ? 'Saving...' : 'Save Key'}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => void handleTestOddsFeed()}
                disabled={testingKey || !status?.oddsApiConfigured}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${testingKey ? 'animate-spin' : ''}`} />
                {testingKey ? 'Testing Feed...' : 'Test Live Feed'}
              </button>

              {(status?.oddsApiKeySource === 'manual' || hasSavedManualOddsKey()) && (
                <button
                  type="button"
                  onClick={() => void handleClearOddsKey()}
                  disabled={savingKey}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[#0B0F17] px-3.5 py-2 text-xs font-medium text-rose-300 hover:border-rose-500/40 hover:bg-rose-500/10 disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Clear Manual Key
                </button>
              )}
            </div>

            {keyFeedback && (
              <div
                className={`rounded-lg border px-4 py-2.5 text-sm ${
                  keyFeedback.ok
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                    : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                }`}
              >
                {keyFeedback.text}
              </div>
            )}
          </form>
        </section>

        {/* 2. NTFY_TOPIC */}
        <section className="rounded-xl border border-slate-800 bg-[#121826] p-6">
          <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-800">
            <div>
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h2 className="text-lg font-semibold text-white">ntfy.sh Phone Alert Topic</h2>
                <span className="font-mono text-xs text-slate-400">NTFY_TOPIC</span>
              </div>
              <p className="mt-1 text-sm text-slate-400">
                Your secret topic name subscribed in the Android/iOS{' '}
                <span className="font-mono text-slate-200">ntfy</span> app for instant high-priority
                alarm notifications.
              </p>
            </div>
            <Smartphone className="h-5 w-5 text-sky-400 shrink-0 mt-0.5" />
          </div>

          <form onSubmit={handleSaveNtfyTopic} className="mt-5 space-y-3.5">
            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label htmlFor="env-ntfy-topic" className="text-sm font-medium text-slate-200">
                  Secret Topic Name
                </label>
                <span className="font-mono text-xs text-slate-400">Current: {ntfySourceLabel}</span>
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5">
                <div className="relative flex-1">
                  <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 font-mono text-xs text-slate-500">
                    ntfy.sh/
                  </span>
                  <input
                    id="env-ntfy-topic"
                    type="text"
                    value={ntfyInput}
                    onChange={(e) => setNtfyInput(e.target.value)}
                    placeholder="my-secret-odds-topic-91"
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full rounded-lg border border-slate-700 bg-[#0B0F17] pl-[72px] pr-3.5 py-2.5 font-mono text-sm text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                  />
                </div>

                <button
                  type="submit"
                  disabled={savingNtfy}
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  {savingNtfy ? 'Saving...' : 'Save Topic'}
                </button>

                <button
                  type="button"
                  onClick={() => void handleTestNtfy()}
                  disabled={testingNtfy}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2.5 text-sm font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <Send className="h-4 w-4" />
                  {testingNtfy ? 'Sending...' : 'Test Push'}
                </button>
              </div>
              <p className="mt-2 text-xs text-slate-400">
                3–64 characters: letters, numbers, hyphens, or underscores. Leave blank and save to
                clear.
              </p>
            </div>

            {ntfyFeedback && (
              <div
                className={`rounded-lg border px-4 py-2.5 text-sm ${
                  ntfyFeedback.ok
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                    : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                }`}
              >
                {ntfyFeedback.text}
              </div>
            )}
          </form>
        </section>

        {/* 3. VITE_API_BASE_URL */}
        <section className="rounded-xl border border-slate-800 bg-[#121826] p-6">
          <div className="flex items-start justify-between gap-4 pb-4 border-b border-slate-800">
            <div>
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h2 className="text-lg font-semibold text-white">Backend Server URL</h2>
                <span className="font-mono text-xs text-slate-400">VITE_API_BASE_URL</span>
              </div>
              <p className="mt-1 text-sm text-slate-400">
                Required when running the Android APK so the mobile app connects to your hosted
                OddsBell server. Leave blank when using the web app directly.
              </p>
            </div>
            <Globe className="h-5 w-5 text-indigo-300 shrink-0 mt-0.5" />
          </div>

          <form onSubmit={handleSaveApiBase} className="mt-5 space-y-3.5">
            <div>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <label htmlFor="env-api-base" className="text-sm font-medium text-slate-200">
                  Server Origin (https://)
                </label>
                <span className="font-mono text-xs text-slate-400 truncate max-w-[260px]">
                  Active: {activeBase || 'Same-origin (Web)'}
                </span>
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  id="env-api-base"
                  type="url"
                  value={apiBaseInput}
                  onChange={(e) => setApiBaseInput(e.target.value)}
                  placeholder="https://your-oddsbell-server.run.app"
                  spellCheck={false}
                  className="flex-1 rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2.5 font-mono text-sm text-white placeholder:font-sans placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                />

                <button
                  type="submit"
                  className="inline-flex items-center justify-center rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400 transition-colors whitespace-nowrap shrink-0"
                >
                  Save URL
                </button>

                <button
                  type="button"
                  onClick={() => void handleTestServerConnection()}
                  disabled={testingServer}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-[#0B0F17] px-3.5 py-2.5 text-sm font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`h-4 w-4 ${testingServer ? 'animate-spin' : ''}`} />
                  Test
                </button>
              </div>
            </div>

            {getSavedApiBaseUrl() && (
              <button
                type="button"
                onClick={() => {
                  saveApiBaseUrl('');
                  setApiBaseInput(getBuildApiBaseUrl());
                  setServerFeedback({
                    ok: true,
                    text: 'Cleared manual server URL override.',
                  });
                  void onRefreshStatus();
                }}
                className="text-xs text-slate-400 hover:text-white underline underline-offset-4"
              >
                Reset to default origin
              </button>
            )}

            {serverFeedback && (
              <div
                className={`rounded-lg border px-4 py-2.5 text-sm ${
                  serverFeedback.ok
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                    : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                }`}
              >
                {serverFeedback.text}
              </div>
            )}
          </form>
        </section>
      </div>

      {/* Right Column: Live Environment Overview */}
      <div className="xl:col-span-4 space-y-6">
        <section className="rounded-xl border border-slate-800 bg-[#121826] p-6">
          <div className="flex items-center justify-between pb-4 border-b border-slate-800">
            <h2 className="text-base font-semibold text-white">Active Runtime Summary</h2>
            <ShieldCheck className="h-5 w-5 text-emerald-400 shrink-0" />
          </div>

          <dl className="mt-4 divide-y divide-slate-800/80 text-xs">
            <div className="py-3 flex items-center justify-between gap-3">
              <dt className="text-slate-400">ODDS_API_KEY</dt>
              <dd
                className={`font-mono tabular-nums font-medium ${
                  status?.oddsApiConfigured ? 'text-emerald-400' : 'text-amber-300'
                }`}
              >
                {keySourceLabel}
              </dd>
            </div>

            <div className="py-3 flex items-center justify-between gap-3">
              <dt className="text-slate-400">NTFY_TOPIC</dt>
              <dd className="font-mono text-slate-200 truncate max-w-[170px]">{ntfySourceLabel}</dd>
            </div>

            <div className="py-3 flex items-center justify-between gap-3">
              <dt className="text-slate-400">Connection Mode</dt>
              <dd className="font-mono text-sky-300">
                {getBackendMode() === 'standalone' ? 'Standalone Direct' : 'Backend Server'}
              </dd>
            </div>

            <div className="py-3 flex items-center justify-between gap-3">
              <dt className="text-slate-400">API Base URL</dt>
              <dd className="font-mono text-slate-200 truncate max-w-[170px]">
                {activeBase || 'Same-origin'}
              </dd>
            </div>

            <div className="py-3 flex items-center justify-between gap-3">
              <dt className="text-slate-400">API Credits Left</dt>
              <dd className="font-mono text-white tabular-nums">
                {status?.creditsRemaining !== null && status?.creditsRemaining !== undefined
                  ? status.creditsRemaining.toLocaleString()
                  : status?.oddsApiConfigured
                    ? 'Ready'
                    : '—'}
              </dd>
            </div>
          </dl>

          <p className="mt-4 pt-4 border-t border-slate-800 text-xs text-slate-400 leading-relaxed">
            Your API key stays saved across app exits and restarts and will never expire
            automatically. Use <span className="text-slate-200 font-medium">Clear Manual Key</span>{' '}
            whenever you want to remove or replace it.
          </p>
        </section>
      </div>
    </div>
  );
};
