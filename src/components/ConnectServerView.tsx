import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Globe,
  KeyRound,
  Loader2,
  Server,
  ShieldCheck,
} from 'lucide-react';
import { DEFAULT_GODBOLT_SERVER_URL, getCeHostBridge } from '@/core/ce-api';
import type {
  CeAuthMode,
  CeConnectPayload,
  ConnectedCeSession,
  VerifiedCeServerPreview,
} from '@/core/ce-types';
import { CeLogo } from './CeLogo';

interface ConnectServerViewProps {
  readonly initialServerUrl?: string;
  readonly onConnected: (session: ConnectedCeSession) => void;
  readonly onCancelSwitch?: () => void;
}

export const ConnectServerView: React.FC<ConnectServerViewProps> = ({
  initialServerUrl = DEFAULT_GODBOLT_SERVER_URL,
  onConnected,
  onCancelSwitch,
}) => {
  const [serverUrl, setServerUrl] = useState(initialServerUrl);
  const [authExpanded, setAuthExpanded] = useState(false);
  const [authMode, setAuthMode] = useState<CeAuthMode>('none');
  const [bearerToken, setBearerToken] = useState('');
  const [basicUsername, setBasicUsername] = useState('');
  const [basicPassword, setBasicPassword] = useState('');
  const [testing, setTesting] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [verified, setVerified] = useState<VerifiedCeServerPreview | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const buildPayload = (): CeConnectPayload => {
    const trimmedUrl = serverUrl.trim();
    if (!trimmedUrl) {
      throw new Error(
        'Enter a Compiler Explorer server URL (such as https://godbolt.org or http://192.168.1.50:10240).',
      );
    }
    if (authMode === 'bearer' && !bearerToken.trim()) {
      throw new Error('Enter a Bearer token or switch authentication mode to None.');
    }
    if (authMode === 'basic' && !basicUsername.trim()) {
      throw new Error('Enter a Basic auth username or switch authentication mode to None.');
    }
    return {
      serverUrl: trimmedUrl,
      authMode,
      ...(authMode === 'bearer' ? { bearerToken: bearerToken.trim() } : {}),
      ...(authMode === 'basic'
        ? { basicUsername: basicUsername.trim(), basicPassword }
        : {}),
    };
  };

  const handleTestConnection = async () => {
    setErrorMessage(null);
    setVerified(null);
    setTesting(true);
    try {
      const host = getCeHostBridge();
      if (!host) {
        throw new Error(
          'Compiler Explorer Companion requires the native Nimi Desktop host proxy to connect safely.',
        );
      }
      const payload = buildPayload();
      const preview = await host.testConnection(payload);
      setServerUrl(preview.serverUrl);
      setVerified(preview);
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : 'Unable to reach Compiler Explorer GET /api/languages.',
      );
    } finally {
      setTesting(false);
    }
  };

  const handleConnect = async (event: React.FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);
    setConnecting(true);
    try {
      const host = getCeHostBridge();
      if (!host) {
        throw new Error(
          'Compiler Explorer Companion requires the native Nimi Desktop host proxy to save your server.',
        );
      }
      const payload = buildPayload();
      const saved = await host.connect(payload);
      onConnected(saved);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : 'Failed to connect to Compiler Explorer server.',
      );
    } finally {
      setConnecting(false);
    }
  };

  const applyPreset = (url: string) => {
    setServerUrl(url);
    setVerified(null);
    setErrorMessage(null);
    if (url === DEFAULT_GODBOLT_SERVER_URL) {
      setAuthMode('none');
      setAuthExpanded(false);
    }
  };

  return (
    <div className="flex min-h-full items-center justify-center p-6">
      <div className="w-full max-w-xl rounded-2xl border border-[var(--ce-border)] bg-[var(--ce-surface)] p-7 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-[var(--ce-border)] bg-[var(--ce-surface-muted)]">
              <CeLogo size={30} />
            </div>
            <div>
              <h1 className="m-0 text-xl font-bold tracking-tight text-[var(--ce-text)]">
                Connect to Compiler Explorer Server
              </h1>
              <p className="mt-1 mb-0 text-sm text-[var(--ce-text-muted)]">
                Real Godbolt REST API companion (<code>/api/*</code>) — zero bundled or simulated
                compilers.
              </p>
            </div>
          </div>
          {onCancelSwitch && (
            <button
              type="button"
              onClick={onCancelSwitch}
              className="rounded-lg border border-[var(--ce-border)] px-3 py-1.5 text-xs font-medium text-[var(--ce-text-muted)] hover:bg-[var(--ce-surface-hover)] hover:text-[var(--ce-text)]"
            >
              Back
            </button>
          )}
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-[var(--ce-text-muted)]">Quick presets:</span>
          <button
            type="button"
            onClick={() => applyPreset(DEFAULT_GODBOLT_SERVER_URL)}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
              serverUrl.trim().replace(/\/+$/u, '') === DEFAULT_GODBOLT_SERVER_URL
                ? 'border-[var(--ce-accent-border)] bg-[var(--ce-accent-soft)] text-[var(--ce-accent)]'
                : 'border-[var(--ce-border-strong)] bg-[var(--ce-bg-elevated)] text-[var(--ce-text-muted)] hover:text-[var(--ce-text)]'
            }`}
          >
            <Globe className="h-3.5 w-3.5" />
            https://godbolt.org
          </button>
          <button
            type="button"
            onClick={() => applyPreset('http://127.0.0.1:10240')}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
              serverUrl.trim().replace(/\/+$/u, '') === 'http://127.0.0.1:10240'
                ? 'border-[var(--ce-accent-border)] bg-[var(--ce-accent-soft)] text-[var(--ce-accent)]'
                : 'border-[var(--ce-border-strong)] bg-[var(--ce-bg-elevated)] text-[var(--ce-text-muted)] hover:text-[var(--ce-text)]'
            }`}
          >
            <Server className="h-3.5 w-3.5" />
            http://127.0.0.1:10240 (Self-Hosted)
          </button>
        </div>

        <form onSubmit={handleConnect} className="mt-5 flex flex-col gap-4">
          <div>
            <label
              htmlFor="ce-server-url"
              className="block text-xs font-semibold uppercase tracking-wide text-[var(--ce-text-muted)]"
            >
              Compiler Explorer Server URL
            </label>
            <div className="relative mt-1.5">
              <Server className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ce-text-muted)]" />
              <input
                id="ce-server-url"
                type="url"
                required
                value={serverUrl}
                onChange={(e) => {
                  setServerUrl(e.target.value);
                  setVerified(null);
                }}
                placeholder="https://godbolt.org or http://192.168.1.50:10240"
                className="w-full rounded-lg border border-[var(--ce-border-strong)] bg-[var(--ce-bg-elevated)] py-2.5 pl-9 pr-3 text-sm text-[var(--ce-text)] placeholder:text-[var(--ce-text-muted)]/60 focus:border-[var(--ce-accent)] focus:outline-none"
              />
            </div>
            <p className="mt-1.5 mb-0 text-xs text-[var(--ce-text-muted)]">
              Verified live with <code>GET /api/languages</code>. Supports public{' '}
              <code>https://godbolt.org</code> and private LAN/HTTPS Compiler Explorer deployments.
            </p>
          </div>

          <div className="rounded-xl border border-[var(--ce-border)] bg-[var(--ce-bg-elevated)]">
            <button
              type="button"
              onClick={() => setAuthExpanded((prev) => !prev)}
              className="flex w-full items-center justify-between px-3.5 py-2.5 text-left text-xs font-semibold text-[var(--ce-text-muted)] hover:text-[var(--ce-text)]"
            >
              <span className="inline-flex items-center gap-2">
                <KeyRound className="h-3.5 w-3.5" />
                Private Server Authentication (Optional —{' '}
                {authMode === 'none'
                  ? 'None'
                  : authMode === 'bearer'
                    ? 'Bearer Token'
                    : 'Basic Auth'}
                )
              </span>
              {authExpanded ? (
                <ChevronDown className="h-4 w-4" />
              ) : (
                <ChevronRight className="h-4 w-4" />
              )}
            </button>

            {authExpanded && (
              <div className="flex flex-col gap-3 border-t border-[var(--ce-border)] px-3.5 py-3">
                <div className="grid grid-cols-3 gap-1.5 rounded-lg bg-[var(--ce-surface-muted)] p-1">
                  {(
                    [
                      ['none', 'None (Public)'],
                      ['bearer', 'Bearer Token'],
                      ['basic', 'Basic Auth'],
                    ] as const
                  ).map(([modeValue, label]) => (
                    <button
                      key={modeValue}
                      type="button"
                      onClick={() => {
                        setAuthMode(modeValue);
                        setVerified(null);
                      }}
                      className={`rounded-md px-2 py-1.5 text-xs font-semibold transition-colors ${
                        authMode === modeValue
                          ? 'bg-[var(--ce-surface)] text-[var(--ce-text)] shadow-sm'
                          : 'text-[var(--ce-text-muted)] hover:text-[var(--ce-text)]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {authMode === 'bearer' && (
                  <div>
                    <label
                      htmlFor="ce-bearer-token"
                      className="block text-xs font-medium text-[var(--ce-text-muted)]"
                    >
                      Bearer Token
                    </label>
                    <input
                      id="ce-bearer-token"
                      type="password"
                      autoComplete="off"
                      value={bearerToken}
                      onChange={(e) => {
                        setBearerToken(e.target.value);
                        setVerified(null);
                      }}
                      placeholder="Private reverse-proxy Bearer token"
                      className="mt-1 w-full rounded-lg border border-[var(--ce-border-strong)] bg-[var(--ce-surface)] px-3 py-2 text-sm text-[var(--ce-text)] focus:border-[var(--ce-accent)] focus:outline-none"
                    />
                  </div>
                )}

                {authMode === 'basic' && (
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label
                        htmlFor="ce-basic-user"
                        className="block text-xs font-medium text-[var(--ce-text-muted)]"
                      >
                        Username
                      </label>
                      <input
                        id="ce-basic-user"
                        type="text"
                        autoComplete="off"
                        value={basicUsername}
                        onChange={(e) => {
                          setBasicUsername(e.target.value);
                          setVerified(null);
                        }}
                        placeholder="Username"
                        className="mt-1 w-full rounded-lg border border-[var(--ce-border-strong)] bg-[var(--ce-surface)] px-3 py-2 text-sm text-[var(--ce-text)] focus:border-[var(--ce-accent)] focus:outline-none"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor="ce-basic-pass"
                        className="block text-xs font-medium text-[var(--ce-text-muted)]"
                      >
                        Password
                      </label>
                      <input
                        id="ce-basic-pass"
                        type="password"
                        autoComplete="off"
                        value={basicPassword}
                        onChange={(e) => {
                          setBasicPassword(e.target.value);
                          setVerified(null);
                        }}
                        placeholder="Password"
                        className="mt-1 w-full rounded-lg border border-[var(--ce-border-strong)] bg-[var(--ce-surface)] px-3 py-2 text-sm text-[var(--ce-text)] focus:border-[var(--ce-accent)] focus:outline-none"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {verified && (
            <div className="flex items-start gap-2.5 rounded-xl border border-[var(--ce-accent-border)] bg-[var(--ce-accent-soft)] px-3.5 py-2.5 text-sm text-[var(--ce-accent)]">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="min-w-0">
                <div className="font-semibold">
                  Live Compiler Explorer verified on {verified.serverLabel} ({verified.languageCount}{' '}
                  languages)
                </div>
                {verified.sampleLanguages.length > 0 && (
                  <div className="mt-0.5 truncate text-xs opacity-90">
                    Languages: {verified.sampleLanguages.join(', ')}
                    {verified.languageCount > verified.sampleLanguages.length ? ', ...' : ''}
                  </div>
                )}
              </div>
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-xl border border-rose-500/35 bg-[var(--ce-rose-soft)] px-3.5 py-2.5 text-sm text-[var(--ce-rose)]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          <div className="mt-1 flex items-center gap-2.5">
            <button
              type="button"
              onClick={handleTestConnection}
              disabled={testing || connecting || !serverUrl.trim()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[var(--ce-border-strong)] bg-[var(--ce-surface-muted)] px-4 py-2.5 text-sm font-medium text-[var(--ce-text)] hover:bg-[var(--ce-surface-hover)] disabled:opacity-50"
            >
              {testing ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Test Connection
            </button>
            <button
              type="submit"
              disabled={connecting || testing || !serverUrl.trim()}
              className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--ce-accent)] px-4 py-2.5 text-sm font-semibold text-[var(--ce-accent-ink)] shadow-md hover:bg-[var(--ce-accent-hover)] disabled:opacity-50"
            >
              {connecting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {connecting ? 'Connecting...' : 'Connect & Save'}
            </button>
          </div>
        </form>

        <div className="mt-5 flex items-start gap-2.5 rounded-xl border border-[var(--ce-border)] bg-[var(--ce-bg-elevated)] p-3 text-xs text-[var(--ce-text-muted)]">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--ce-accent)]" />
          <p className="m-0 leading-relaxed">
            All compilation requests pass through a scoped Electron main-process proxy restricted
            strictly to your single configured Compiler Explorer origin. Optional private-instance
            credentials are encrypted with OS <code>safeStorage</code> (or kept in session-only
            memory with zero plaintext disk persistence when OS encryption is unavailable) under{' '}
            <code>userData/compiler-explorer-companion/</code> and removed immediately on
            Disconnect.
          </p>
        </div>
      </div>
    </div>
  );
};
