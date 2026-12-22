import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Loader2,
  Play,
  Power,
  RefreshCw,
  Search,
  Server,
  Sparkles,
} from 'lucide-react';
import {
  compileSource,
  fetchCompilersForLanguage,
  fetchFormats,
  fetchLanguages,
  formatSource,
  getCeHostBridge,
} from '@/core/ce-api';
import {
  DEFAULT_CE_FILTERS,
  type CeCompileFilters,
  type CeCompileResponse,
  type CeCompiler,
  type CeFormatter,
  type CeLanguage,
  type ConnectedCeSession,
} from '@/core/ce-types';
import { attachPassiveNimiLifecycle } from '@/nimi/runtime';
import { AssemblyCopilotDrawer } from './components/AssemblyCopilotDrawer';
import { AssemblyViewerPane } from './components/AssemblyViewerPane';
import { CeLogo } from './components/CeLogo';
import { ConnectServerView } from './components/ConnectServerView';
import { SourceEditorPane } from './components/SourceEditorPane';

function defaultFlagsForLanguage(languageId: string): string {
  const lower = languageId.toLowerCase();
  if (lower === 'c++' || lower === 'c') {
    return '-O2';
  }
  if (lower === 'rust') {
    return '-C opt-level=2';
  }
  return '';
}

export const App: React.FC = () => {
  const [booting, setBooting] = useState(true);
  const [session, setSession] = useState<ConnectedCeSession | null>(null);
  const [switchingServer, setSwitchingServer] = useState(false);

  const [languages, setLanguages] = useState<readonly CeLanguage[]>([]);
  const [formatters, setFormatters] = useState<readonly CeFormatter[]>([]);
  const [selectedLangId, setSelectedLangId] = useState('');
  const [compilers, setCompilers] = useState<readonly CeCompiler[]>([]);
  const [compilerQuery, setCompilerQuery] = useState('');
  const [selectedCompilerId, setSelectedCompilerId] = useState('');
  const [userArguments, setUserArguments] = useState('-O2');
  const [source, setSource] = useState('');
  const [filters, setFilters] = useState<CeCompileFilters>(DEFAULT_CE_FILTERS);

  const [loadingLanguages, setLoadingLanguages] = useState(false);
  const [loadingCompilers, setLoadingCompilers] = useState(false);
  const [compiling, setCompiling] = useState(false);
  const [formatting, setFormatting] = useState(false);
  const [compileResult, setCompileResult] = useState<CeCompileResponse | null>(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [compileError, setCompileError] = useState<string | null>(null);

  const [hoveredSourceLine, setHoveredSourceLine] = useState<number | null>(null);
  const [lockedSourceLine, setLockedSourceLine] = useState<number | null>(null);
  const [copilotOpen, setCopilotOpen] = useState(false);
  const [copilotResetKey, setCopilotResetKey] = useState(0);

  const compileAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const detach = attachPassiveNimiLifecycle({
      onAccountSessionCleared: () => {
        // Clear account-scoped AI copilot state on sign-out/revocation while preserving local editor & CE session.
        setCopilotResetKey((prev) => prev + 1);
      },
    });
    return () => {
      detach();
    };
  }, []);

  useEffect(() => {
    let active = true;
    const loadSaved = async () => {
      try {
        const host = getCeHostBridge();
        if (host) {
          const saved = await host.getConnection();
          if (active && saved) {
            setSession(saved);
          }
        }
      } finally {
        if (active) {
          setBooting(false);
        }
      }
    };
    void loadSaved();
    return () => {
      active = false;
    };
  }, []);

  const selectedLanguage = useMemo(
    () => languages.find((l) => l.id === selectedLangId) ?? null,
    [languages, selectedLangId],
  );

  const selectedCompiler = useMemo(
    () => compilers.find((c) => c.id === selectedCompilerId) ?? null,
    [compilers, selectedCompilerId],
  );

  const filteredCompilers = useMemo(() => {
    const needle = compilerQuery.trim().toLowerCase();
    if (!needle) {
      return compilers;
    }
    const matches = compilers.filter(
      (c) =>
        c.name.toLowerCase().includes(needle)
        || c.id.toLowerCase().includes(needle)
        || (c.semver?.toLowerCase().includes(needle) ?? false)
        || (c.instructionSet?.toLowerCase().includes(needle) ?? false),
    );
    if (selectedCompiler && !matches.some((c) => c.id === selectedCompiler.id)) {
      return [selectedCompiler, ...matches];
    }
    return matches;
  }, [compilers, compilerQuery, selectedCompiler]);

  const mappedSourceLines = useMemo(() => {
    const set = new Set<number>();
    if (compileResult) {
      for (const line of compileResult.asm) {
        if (line.source?.line && line.source.mainsource !== false) {
          set.add(line.source.line);
        }
      }
    }
    return set;
  }, [compileResult]);

  const activeSourceLine = hoveredSourceLine ?? lockedSourceLine;

  const runCompile = useCallback(
    async (overrides?: {
      readonly compilerId?: string;
      readonly source?: string;
      readonly userArguments?: string;
      readonly languageId?: string;
      readonly filters?: CeCompileFilters;
    }) => {
      if (!session) return;
      const targetCompilerId = overrides?.compilerId ?? selectedCompilerId;
      const targetSource = overrides?.source ?? source;
      const targetArgs = overrides?.userArguments ?? userArguments;
      const targetLang = overrides?.languageId ?? selectedLangId;
      const targetFilters = overrides?.filters ?? filters;

      if (!targetCompilerId) {
        return;
      }

      compileAbortRef.current?.abort();
      const controller = new AbortController();
      compileAbortRef.current = controller;

      setCompiling(true);
      setCompileError(null);
      try {
        const result = await compileSource(
          session,
          {
            compilerId: targetCompilerId,
            source: targetSource,
            userArguments: targetArgs,
            languageId: targetLang || undefined,
            filters: targetFilters,
          },
          globalThis.fetch,
          controller.signal,
        );
        if (!controller.signal.aborted) {
          setCompileResult(result);
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setCompileResult(null);
          setCompileError(
            error instanceof Error
              ? error.message
              : 'Compilation request failed against connected Compiler Explorer server.',
          );
        }
      } finally {
        if (compileAbortRef.current === controller) {
          compileAbortRef.current = null;
          setCompiling(false);
        }
      }
    },
    [filters, selectedCompilerId, selectedLangId, session, source, userArguments],
  );

  useEffect(() => {
    if (!session) {
      return;
    }
    const controller = new AbortController();
    setLoadingLanguages(true);
    setServerError(null);
    setLanguages([]);
    setCompilers([]);
    setCompileResult(null);
    setCompileError(null);
    setLockedSourceLine(null);

    const bootstrapServerData = async () => {
      try {
        const [liveLanguages, liveFormats] = await Promise.all([
          fetchLanguages(session, globalThis.fetch, controller.signal),
          fetchFormats(session, globalThis.fetch, controller.signal).catch(() => []),
        ]);
        if (controller.signal.aborted) return;

        setLanguages(liveLanguages);
        setFormatters(liveFormats);

        const initialLang =
          liveLanguages.find((l) => l.id === 'c++')
          ?? liveLanguages.find((l) => l.id === 'c')
          ?? liveLanguages[0];

        if (initialLang) {
          setSelectedLangId(initialLang.id);
          setSource(initialLang.example);
          setUserArguments(defaultFlagsForLanguage(initialLang.id));
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setServerError(
            error instanceof Error
              ? error.message
              : 'Failed to fetch languages from Compiler Explorer server.',
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoadingLanguages(false);
        }
      }
    };

    void bootstrapServerData();
    return () => {
      controller.abort();
    };
  }, [session]);

  useEffect(() => {
    if (!session || !selectedLangId) {
      return;
    }
    const controller = new AbortController();
    setLoadingCompilers(true);
    setServerError(null);
    setCompilerQuery('');

    const loadCompilers = async () => {
      try {
        const liveCompilers = await fetchCompilersForLanguage(
          session,
          selectedLangId,
          globalThis.fetch,
          controller.signal,
        );
        if (controller.signal.aborted) return;

        setCompilers(liveCompilers);
        const langObj = languages.find((l) => l.id === selectedLangId);
        const preferred =
          (langObj?.defaultCompiler
            ? liveCompilers.find((c) => c.id === langObj.defaultCompiler)
            : undefined) ?? liveCompilers[0];

        if (preferred) {
          setSelectedCompilerId(preferred.id);
          const initialSource = langObj?.example ?? source;
          const initialArgs = defaultFlagsForLanguage(selectedLangId);
          if (initialSource.trim()) {
            setCompiling(true);
            setCompileError(null);
            try {
              const firstResult = await compileSource(
                session,
                {
                  compilerId: preferred.id,
                  source: initialSource,
                  userArguments: initialArgs,
                  languageId: selectedLangId,
                  filters,
                },
                globalThis.fetch,
                controller.signal,
              );
              if (!controller.signal.aborted) {
                setCompileResult(firstResult);
              }
            } catch (compileErr) {
              if (!controller.signal.aborted) {
                setCompileResult(null);
                setCompileError(
                  compileErr instanceof Error ? compileErr.message : 'Initial compilation failed.',
                );
              }
            } finally {
              if (!controller.signal.aborted) {
                setCompiling(false);
              }
            }
          }
        } else {
          setSelectedCompilerId('');
          setCompileResult(null);
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setServerError(
            error instanceof Error
              ? error.message
              : `Failed to load compilers for ${selectedLangId}.`,
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoadingCompilers(false);
        }
      }
    };

    void loadCompilers();
    return () => {
      controller.abort();
    };
    // Intentionally triggered when connected server or selected language changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, selectedLangId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'a') {
        if (session && !switchingServer) {
          event.preventDefault();
          setCopilotOpen((prev) => !prev);
        }
      } else if (event.key === 'Escape' && copilotOpen) {
        setCopilotOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [copilotOpen, session, switchingServer]);

  const handleLanguageChange = (nextLangId: string) => {
    const langObj = languages.find((l) => l.id === nextLangId);
    setSelectedLangId(nextLangId);
    setLockedSourceLine(null);
    setCompileResult(null);
    if (langObj) {
      setSource(langObj.example);
      setUserArguments(defaultFlagsForLanguage(langObj.id));
    }
  };

  const handleCompilerChange = (nextCompilerId: string) => {
    setSelectedCompilerId(nextCompilerId);
    void runCompile({ compilerId: nextCompilerId });
  };

  const handleToggleFilter = (key: keyof CeCompileFilters) => {
    const nextFilters: CeCompileFilters = {
      ...filters,
      [key]: !filters[key],
    };
    setFilters(nextFilters);
    void runCompile({ filters: nextFilters });
  };

  const handleFormatSource = async (formatter: CeFormatter) => {
    if (!session || formatting) return;
    setFormatting(true);
    setCompileError(null);
    try {
      const formatted = await formatSource(session, formatter.name, {
        source,
        base: formatter.styles[0] ?? 'LLVM',
      });
      if (formatted.exit === 0 && formatted.answer) {
        setSource(formatted.answer);
      } else {
        setCompileError(`Formatter ${formatter.name} exited with code ${formatted.exit}.`);
      }
    } catch (error) {
      setCompileError(
        error instanceof Error ? error.message : `Formatter ${formatter.name} request failed.`,
      );
    } finally {
      setFormatting(false);
    }
  };

  const resetServerScopedState = useCallback(() => {
    compileAbortRef.current?.abort();
    compileAbortRef.current = null;
    setCompiling(false);
    setFormatting(false);
    setCopilotOpen(false);
    setCopilotResetKey((prev) => prev + 1);
    setLanguages([]);
    setFormatters([]);
    setSelectedLangId('');
    setCompilers([]);
    setCompilerQuery('');
    setSelectedCompilerId('');
    setCompileResult(null);
    setServerError(null);
    setCompileError(null);
    setHoveredSourceLine(null);
    setLockedSourceLine(null);
  }, []);

  const handleDisconnect = async () => {
    resetServerScopedState();
    const host = getCeHostBridge();
    await host?.disconnect().catch(() => undefined);
    setSession(null);
    setSwitchingServer(false);
    setSource('');
  };

  if (booting) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-sm text-[var(--ce-text-muted)]">
        <Loader2 className="h-4 w-4 animate-spin text-[var(--ce-accent)]" />
        Loading Compiler Explorer Companion...
      </div>
    );
  }

  if (!session || switchingServer) {
    return (
      <ConnectServerView
        initialServerUrl={session?.serverUrl}
        onConnected={(nextSession) => {
          resetServerScopedState();
          setSession(nextSession);
          setSwitchingServer(false);
        }}
        onCancelSwitch={session ? () => setSwitchingServer(false) : undefined}
      />
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--ce-bg)] text-[var(--ce-text)]">
      <header className="flex flex-wrap items-center gap-2 border-b border-[var(--ce-border)] bg-[var(--ce-surface)] px-3 py-2">
        <div className="flex items-center gap-2 pr-1">
          <CeLogo size={24} />
          <span className="text-sm font-bold tracking-tight text-[var(--ce-text)]">
            Compiler Explorer
          </span>
        </div>

        <button
          type="button"
          onClick={() => setSwitchingServer(true)}
          title={`Connected to ${session.serverUrl} — click to switch Compiler Explorer server`}
          className="inline-flex max-w-[200px] items-center gap-1.5 rounded-lg border border-[var(--ce-border)] bg-[var(--ce-bg-elevated)] px-2.5 py-1 text-xs font-medium text-[var(--ce-text-muted)] hover:border-[var(--ce-accent-border)] hover:text-[var(--ce-text)]"
        >
          <Server className="h-3.5 w-3.5 shrink-0 text-[var(--ce-accent)]" />
          <span className="truncate">{session.serverLabel}</span>
        </button>

        <div className="h-5 w-px bg-[var(--ce-border)]" />

        <label htmlFor="ce-language-select" className="sr-only">
          Language
        </label>
        <select
          id="ce-language-select"
          value={selectedLangId}
          disabled={loadingLanguages || languages.length === 0}
          onChange={(e) => handleLanguageChange(e.target.value)}
          className="rounded-lg border border-[var(--ce-border-strong)] bg-[var(--ce-bg-elevated)] px-2.5 py-1.5 text-xs font-semibold text-[var(--ce-text)] focus:border-[var(--ce-accent)] focus:outline-none disabled:opacity-50"
        >
          {languages.length === 0 ? (
            <option value="">{loadingLanguages ? 'Loading languages...' : 'No languages'}</option>
          ) : (
            languages.map((lang) => (
              <option key={lang.id} value={lang.id}>
                {lang.name}
              </option>
            ))
          )}
        </select>

        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <div className="relative hidden w-36 sm:block">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ce-text-muted)]" />
            <input
              type="search"
              aria-label="Filter compilers"
              value={compilerQuery}
              onChange={(e) => setCompilerQuery(e.target.value)}
              placeholder="Filter compilers..."
              className="w-full rounded-lg border border-[var(--ce-border)] bg-[var(--ce-bg-elevated)] py-1.5 pl-7 pr-2 text-xs text-[var(--ce-text)] placeholder:text-[var(--ce-text-muted)]/60 focus:border-[var(--ce-accent)] focus:outline-none"
            />
          </div>

          <label htmlFor="ce-compiler-select" className="sr-only">
            Compiler
          </label>
          <select
            id="ce-compiler-select"
            value={selectedCompilerId}
            disabled={loadingCompilers || filteredCompilers.length === 0}
            onChange={(e) => handleCompilerChange(e.target.value)}
            className="min-w-[180px] max-w-[300px] flex-1 rounded-lg border border-[var(--ce-border-strong)] bg-[var(--ce-bg-elevated)] px-2.5 py-1.5 text-xs font-medium text-[var(--ce-text)] focus:border-[var(--ce-accent)] focus:outline-none disabled:opacity-50"
          >
            {filteredCompilers.length === 0 ? (
              <option value="">
                {loadingCompilers ? 'Loading compilers...' : 'No matching compilers'}
              </option>
            ) : (
              filteredCompilers.map((compiler) => (
                <option key={compiler.id} value={compiler.id}>
                  {compiler.name}
                </option>
              ))
            )}
          </select>

          <label htmlFor="ce-flags-input" className="sr-only">
            Compiler flags
          </label>
          <input
            id="ce-flags-input"
            type="text"
            value={userArguments}
            onChange={(e) => setUserArguments(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void runCompile();
              }
            }}
            placeholder="Compiler flags (e.g. -O2 -Wall)"
            className="ce-mono min-w-[140px] flex-1 rounded-lg border border-[var(--ce-border-strong)] bg-[var(--ce-bg-elevated)] px-2.5 py-1.5 text-xs text-[var(--ce-text)] placeholder:text-[var(--ce-text-muted)]/60 focus:border-[var(--ce-accent)] focus:outline-none"
          />
        </div>

        <button
          type="button"
          onClick={() => void runCompile()}
          disabled={compiling || !selectedCompilerId}
          title="Compile source on connected Compiler Explorer server (Ctrl+Enter)"
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--ce-accent)] px-3.5 py-1.5 text-xs font-bold text-[var(--ce-accent-ink)] shadow-sm hover:bg-[var(--ce-accent-hover)] disabled:opacity-50"
        >
          {compiling ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Play className="h-3.5 w-3.5" />
          )}
          Compile
        </button>

        <button
          type="button"
          onClick={() => setCopilotOpen(true)}
          title="Open Assembly & Optimization Copilot (Alt+A)"
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ce-accent-border)] bg-[var(--ce-accent-soft)] px-3 py-1.5 text-xs font-semibold text-[var(--ce-accent)] hover:opacity-90"
        >
          <Sparkles className="h-3.5 w-3.5" />
          Copilot
        </button>

        <button
          type="button"
          onClick={() => void handleDisconnect()}
          title="Disconnect and remove saved server origin"
          aria-label="Disconnect server"
          className="inline-flex items-center gap-1 rounded-lg border border-[var(--ce-border)] bg-[var(--ce-surface-muted)] px-2.5 py-1.5 text-xs font-medium text-[var(--ce-text-muted)] hover:border-rose-500/40 hover:bg-[var(--ce-rose-soft)] hover:text-[var(--ce-rose)]"
        >
          <Power className="h-3.5 w-3.5" />
          <span className="hidden xl:inline">Disconnect</span>
        </button>
      </header>

      {serverError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 border-b border-rose-500/35 bg-[var(--ce-rose-soft)] px-4 py-2 text-xs text-[var(--ce-rose)]"
        >
          <span className="inline-flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {serverError}
          </span>
          <button
            type="button"
            onClick={() => setSession({ ...session })}
            className="inline-flex items-center gap-1 rounded-md border border-rose-500/40 px-2 py-1 text-[11px] font-semibold hover:bg-rose-500/10"
          >
            <RefreshCw className="h-3 w-3" />
            Retry
          </button>
        </div>
      )}

      <main className="flex min-h-0 flex-1 flex-col md:flex-row">
        <SourceEditorPane
          language={selectedLanguage}
          source={source}
          mappedSourceLines={mappedSourceLines}
          activeSourceLine={activeSourceLine}
          lockedSourceLine={lockedSourceLine}
          formatters={formatters}
          formatting={formatting}
          onChangeSource={setSource}
          onHoverSourceLine={setHoveredSourceLine}
          onToggleLockSourceLine={(line) =>
            setLockedSourceLine((prev) => (prev === line ? null : line))
          }
          onResetExample={() => {
            if (selectedLanguage?.example) {
              setSource(selectedLanguage.example);
            }
          }}
          onFormatSource={(formatter) => void handleFormatSource(formatter)}
          onCompileShortcut={() => void runCompile()}
        />

        <AssemblyViewerPane
          compilerName={selectedCompiler?.name ?? ''}
          compilerId={selectedCompilerId}
          compileResult={compileResult}
          compiling={compiling}
          compileError={compileError}
          filters={filters}
          activeSourceLine={activeSourceLine}
          onToggleFilter={handleToggleFilter}
          onHoverSourceLine={setHoveredSourceLine}
          onToggleLockSourceLine={(line) =>
            setLockedSourceLine((prev) => (prev === line ? null : line))
          }
        />
      </main>

      <AssemblyCopilotDrawer
        key={copilotResetKey}
        open={copilotOpen}
        context={{
          serverLabel: session.serverLabel,
          languageId: selectedLangId,
          languageName: selectedLanguage?.name ?? selectedLangId,
          compilerId: selectedCompilerId,
          compilerName: selectedCompiler?.name ?? selectedCompilerId,
          compilerSemver: selectedCompiler?.semver ?? null,
          instructionSet: selectedCompiler?.instructionSet ?? null,
          userArguments,
          source,
          compileResult,
          focusedSourceLine: lockedSourceLine,
        }}
        onClose={() => setCopilotOpen(false)}
      />
    </div>
  );
};
