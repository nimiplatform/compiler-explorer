import { readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  NimiAppScope,
  NimiAppSessionSnapshot,
  NimiRequireRuntimeResult,
  NimiShellElement,
} from '@nimiplatform/app-shell';
import type {
  NimiElectronAppBusinessServices,
  NimiElectronLocalAppMaintenanceFailure,
} from '@nimiplatform/kit/shell/electron/main';
import type { NimiIntegrationProviderCall } from '@nimiplatform/sdk/app';
import {
  ANALYST_SLOT_ID,
  buildAssemblyCopilotMessages,
  runAssemblyCopilotStream,
  type AssemblyCopilotContext,
} from '../../src/nimi/assembly-copilot';
import {
  attachPassiveNimiLifecycle,
  isNimiSnapshotRevoked,
  NIMI_REVOCATION_REASON_CODES,
  registerActiveNimiOperation,
  resolveNimiViewKey,
  type PassiveNimiLifecycleState,
} from '../../src/nimi/runtime';
import {
  CE_COMPILER_INTEGRATION_ID,
  CeCompilerCompanion,
  COMPILER_COMPILE_SNIPPET_OP,
  COMPILER_LIST_OP,
  type CeCompilerIntegrationClient,
} from '../../src-electron/ce-compiler-companion';
import { CeConnectionStore, CeServerOriginAllowlist } from '../../src-electron/ce-proxy';
import { createCeSessionLifecycleHandlers } from '../../src-electron/session-lifecycle';
import { startTestCeServer } from './ce-test-server';

describe('Compiler Explorer cross-app compiler integration & Assembly Copilot', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) {
        await fn();
      }
    }
  });

  it('serves live compiler.list_compilers and compiler.compile_snippet and fails closed when disconnected or given invalid input', async () => {
    const ceServer = await startTestCeServer();
    cleanups.push(() => ceServer.close());

    const allowlist = new CeServerOriginAllowlist(null);
    const store = new CeConnectionStore(null, allowlist);

    const completedCalls: Array<{ callId: string; resultJson: string; errorCode: string }> = [];
    const registeredSpecs: Array<{
      integrationId: string;
      operations: readonly { name: string; effect: string }[];
    }> = [];
    const unregisteredRefs: string[] = [];

    let pollCount = 0;
    const queuedCalls: NimiIntegrationProviderCall[] = [
      {
        callId: 'call-list-cpp',
        targetRef: 'target-ce-1',
        consumerRef: 'consumer-home',
        consumerDisplayName: 'Nimi Home',
        operation: COMPILER_LIST_OP,
        inputJson: JSON.stringify({ languageId: 'c++', search: 'gcc', limit: 10 }),
        inputAssets: [],
      },
      {
        callId: 'call-compile-o2',
        targetRef: 'target-ce-1',
        consumerRef: 'consumer-home',
        consumerDisplayName: 'Nimi Home',
        operation: COMPILER_COMPILE_SNIPPET_OP,
        inputJson: JSON.stringify({
          compilerId: 'g142',
          languageId: 'c++',
          source: 'int square(int num) {\n    return num * num;\n}\n',
          userArguments: '-O2 -Wall',
          intel: true,
        }),
        inputAssets: [],
      },
      {
        callId: 'call-compile-error',
        targetRef: 'target-ce-1',
        consumerRef: 'consumer-home',
        consumerDisplayName: 'Nimi Home',
        operation: COMPILER_COMPILE_SNIPPET_OP,
        inputJson: JSON.stringify({
          compilerId: 'g142',
          source: 'int broken() {\n    return SYNTAX_ERROR;\n}\n',
        }),
        inputAssets: [],
      },
      {
        callId: 'call-invalid-compiler-id',
        targetRef: 'target-ce-1',
        consumerRef: 'consumer-home',
        consumerDisplayName: 'Nimi Home',
        operation: COMPILER_COMPILE_SNIPPET_OP,
        inputJson: JSON.stringify({
          compilerId: '../etc/passwd',
          source: 'int main() {}',
        }),
        inputAssets: [],
      },
    ];

    let companionRef: CeCompilerCompanion | null = null;
    const mockIntegration: CeCompilerIntegrationClient = {
      registerProvider: vi.fn(async (spec) => {
        registeredSpecs.push({
          integrationId: spec.integrationId,
          operations: spec.operations.map(
            (op: { readonly name: string; readonly effect: string }) => ({
              name: op.name,
              effect: op.effect,
            }),
          ),
        });
        return {
          targetRef: 'target-ce-1',
          integrationId: spec.integrationId,
          displayName: spec.displayName ?? 'Compiler Explorer',
          kind: 'app' as const,
          accountLabel: '',
          available: true,
          skill: spec.skill ?? '',
          operations: [...spec.operations],
          permittedOperations: [],
        };
      }),
      pollProvider: vi.fn(async () => {
        pollCount += 1;
        if (pollCount === 1) {
          return { calls: queuedCalls, canceledCallIds: [] };
        }
        await new Promise((resolve) => setTimeout(resolve, 60));
        companionRef?.stop();
        return { calls: [], canceledCallIds: [] };
      }),
      completeProvider: vi.fn(async (payload) => {
        completedCalls.push({
          callId: payload.callId,
          resultJson: payload.resultJson ?? '',
          errorCode: payload.errorCode ?? '',
        });
        return { accepted: true };
      }),
      unregisterProvider: vi.fn(async ({ targetRef }) => {
        unregisteredRefs.push(targetRef);
        return { removed: true };
      }),
    };

    const companion = new CeCompilerCompanion(mockIntegration, store, allowlist);
    companionRef = companion;

    // 1. Fail closed when NO Compiler Explorer server is connected (0 upstream HTTP calls!)
    await expect(
      companion.executeOperation(COMPILER_LIST_OP, '{}', new AbortController().signal),
    ).rejects.toThrow('CE_NOT_CONNECTED');
    await expect(
      companion.executeOperation(
        COMPILER_COMPILE_SNIPPET_OP,
        JSON.stringify({ compilerId: 'g142', source: 'int f() { return 1; }' }),
        new AbortController().signal,
      ),
    ).rejects.toThrow('CE_NOT_CONNECTED');
    expect(ceServer.requestCount()).toBe(0);

    // 2. Connect to real test CE server and verify invalid inputs still fail closed
    await store.save({
      serverUrl: ceServer.origin,
      serverLabel: 'ce.home.lan:10240',
      languageCount: 4,
      connectedAt: '2026-12-19T16:30:00Z',
    });

    await expect(
      companion.executeOperation(COMPILER_LIST_OP, '{bad-json', new AbortController().signal),
    ).rejects.toThrow('CE_INVALID_INPUT');
    await expect(
      companion.executeOperation(
        COMPILER_LIST_OP,
        JSON.stringify({ limit: 500 }),
        new AbortController().signal,
      ),
    ).rejects.toThrow('CE_INVALID_INPUT');
    await expect(
      companion.executeOperation(
        COMPILER_LIST_OP,
        JSON.stringify({ unknownKey: true }),
        new AbortController().signal,
      ),
    ).rejects.toThrow('CE_INVALID_INPUT');
    await expect(
      companion.executeOperation(
        COMPILER_COMPILE_SNIPPET_OP,
        JSON.stringify({ compilerId: 'g142', source: '   ' }),
        new AbortController().signal,
      ),
    ).rejects.toThrow('CE_INVALID_INPUT');
    await expect(
      companion.executeOperation(
        COMPILER_COMPILE_SNIPPET_OP,
        JSON.stringify({ compilerId: 'g142/evil', source: 'int a;' }),
        new AbortController().signal,
      ),
    ).rejects.toThrow('CE_INVALID_INPUT');
    expect(ceServer.recordedCompileCalls).toHaveLength(0);

    // 3. Run full serve() provider loop against real test CE server
    await companion.serve();

    expect(registeredSpecs).toHaveLength(1);
    expect(registeredSpecs[0]?.integrationId).toBe(CE_COMPILER_INTEGRATION_ID);
    expect(registeredSpecs[0]?.operations).toEqual([
      { name: COMPILER_LIST_OP, effect: 'read' },
      { name: COMPILER_COMPILE_SNIPPET_OP, effect: 'read' },
    ]);
    expect(unregisteredRefs).toEqual(['target-ce-1']);

    const byId = new Map(completedCalls.map((c) => [c.callId, c]));

    const listRes = byId.get('call-list-cpp');
    expect(listRes?.errorCode).toBe('');
    const listPayload = JSON.parse(listRes!.resultJson) as {
      serverLabel: string;
      languageId: string;
      compilers: Array<{ id: string; name: string }>;
    };
    expect(listPayload.serverLabel).toBe('ce.home.lan:10240');
    expect(listPayload.languageId).toBe('c++');
    expect(listPayload.compilers.map((c) => c.id)).toEqual(['g142']);

    const compileRes = byId.get('call-compile-o2');
    expect(compileRes?.errorCode).toBe('');
    const compilePayload = JSON.parse(compileRes!.resultJson) as {
      compilerId: string;
      code: number;
      asm: Array<{ text: string; sourceLine: number | null }>;
      stderr: Array<{ text: string; line: number | null }>;
    };
    expect(compilePayload.compilerId).toBe('g142');
    expect(compilePayload.code).toBe(0);
    expect(compilePayload.asm.map((line) => line.text)).toContain('        imul    eax, edi');
    expect(compilePayload.asm[1]?.sourceLine).toBe(2);
    expect(compilePayload.stderr).toHaveLength(1);

    const errRes = byId.get('call-compile-error');
    expect(errRes?.errorCode).toBe('');
    const errPayload = JSON.parse(errRes!.resultJson) as {
      code: number;
      stderr: Array<{ text: string }>;
    };
    expect(errPayload.code).toBe(1);
    expect(errPayload.stderr[0]?.text).toContain('SYNTAX_ERROR');

    const invalidCompilerRes = byId.get('call-invalid-compiler-id');
    expect(invalidCompilerRes?.errorCode).toBe('CE_INVALID_INPUT');
    expect(invalidCompilerRes?.resultJson).toBe('');
  });

  it('builds grounded Assembly & Optimization Copilot prompts and streams via the analyst slot', async () => {
    const context: AssemblyCopilotContext = {
      serverLabel: 'godbolt.org',
      languageId: 'c++',
      languageName: 'C++',
      compilerId: 'g142',
      compilerName: 'x86-64 gcc 14.2',
      compilerSemver: '14.2',
      instructionSet: 'amd64',
      userArguments: '-O2 -Wall',
      source: 'int square(int num) {\n    return num * num;\n}\n',
      focusedSourceLine: 2,
      compileResult: {
        code: 0,
        okToCache: true,
        execTime: 42,
        asmSize: 64,
        stdout: [],
        stderr: [
          {
            text: '<source>:2:12: warning: sample diagnostic',
            tag: { line: 2, column: 12, text: 'sample diagnostic', severity: 2 },
          },
        ],
        asm: [
          { text: 'square(int):', source: null, labels: [], address: null },
          {
            text: '        mov     eax, edi',
            source: { file: null, line: 2, column: 5, mainsource: true },
            labels: [],
            address: null,
          },
          {
            text: '        imul    eax, edi',
            source: { file: null, line: 2, column: 16, mainsource: true },
            labels: [],
            address: null,
          },
          {
            text: '        ret',
            source: { file: null, line: 3, column: 1, mainsource: true },
            labels: [],
            address: null,
          },
        ],
      },
    };

    // 1. Grounded prompt verification across all 3 modes
    const explainMsgs = buildAssemblyCopilotMessages({
      mode: 'explain-asm',
      prompt: 'Walk through the assembly for line 2',
      context,
    });
    expect(explainMsgs[0]?.role).toBe('system');
    expect(explainMsgs[0]?.text).toContain('godbolt.org');
    expect(explainMsgs[0]?.text).toContain('x86-64 gcc 14.2');
    expect(explainMsgs[0]?.text).toContain('id=g142');
    expect(explainMsgs[0]?.text).toContain('-O2 -Wall');
    expect(explainMsgs[0]?.text).toContain('[L2]   ');
    expect(explainMsgs[0]?.text).toContain('imul    eax, edi');
    expect(explainMsgs[0]?.text).toContain('sample diagnostic');
    expect(explainMsgs[0]?.text).toContain('User Focused Source Line: Line 2');
    expect(explainMsgs[0]?.text).toContain('NEVER fabricate');

    const optMsgs = buildAssemblyCopilotMessages({
      mode: 'opt-review',
      prompt: '',
      context,
    });
    expect(optMsgs[0]?.text).toContain('Vectorization, Inlining & Branch-Elimination Audit');
    expect(optMsgs[1]?.text).toContain('vectorization');

    const flagMsgs = buildAssemblyCopilotMessages({
      mode: 'flag-tuning',
      prompt: 'What flags should I try next?',
      context,
    });
    expect(flagMsgs[0]?.text).toContain('Compiler Flag & Target Optimization Suggestions');
    expect(flagMsgs[1]?.text).toBe('What flags should I try next?');

    // 2. Streaming execution via analyst slot
    const capturedTurnInputs: unknown[] = [];
    const deltas: string[] = [];
    const scopeController = new AbortController();

    const streamTurn = vi.fn(async (input: unknown) => {
      capturedTurnInputs.push(input);
      async function* events() {
        yield { type: 'delta' as const, text: 'Line 2 copies `edi` to `eax` ' };
        yield { type: 'delta' as const, text: 'and squares it with `imul eax, edi`.' };
        yield { type: 'completed' as const, finishReason: 'stop' as const };
      }
      const iterator = events();
      return {
        cancel: vi.fn(async () => undefined),
        [Symbol.asyncIterator]: () => iterator,
      };
    });

    const outcome = await runAssemblyCopilotStream({
      mode: 'explain-asm',
      prompt: 'Explain line 2',
      context,
      onDelta: (delta) => deltas.push(delta),
      requireRuntimeFn: async (opts) => {
        expect(opts?.slotId).toBe(ANALYST_SLOT_ID);
        expect(opts?.action).toBe('ai');
        return {
          ok: true,
          scope: {
            signal: scopeController.signal,
            client: {
              ai: {
                text: { streamTurn },
              },
            },
          },
        } as unknown as NimiRequireRuntimeResult;
      },
    });

    expect(outcome.status).toBe('completed');
    if (outcome.status === 'completed') {
      expect(outcome.text).toBe(
        'Line 2 copies `edi` to `eax` and squares it with `imul eax, edi`.',
      );
    }
    expect(deltas).toEqual([
      'Line 2 copies `edi` to `eax` ',
      'and squares it with `imul eax, edi`.',
    ]);
    expect((capturedTurnInputs[0] as { selection: { slotId: string } }).selection.slotId).toBe(
      'analyst',
    );

    // 3. Connection-required passthrough when Nimi Runtime is not connected
    const blocked = await runAssemblyCopilotStream({
      mode: 'opt-review',
      prompt: 'Check vectorization',
      context,
      requireRuntimeFn: async () =>
        ({
          ok: false,
          reason: 'connection-required',
        }) as unknown as NimiRequireRuntimeResult,
    });
    expect(blocked.status).toBe('connection-required');

    // 4. Cancellation aborts active stream cleanly
    const callerAbort = new AbortController();
    const cancelSpy = vi.fn(async () => undefined);
    const cancelled = await runAssemblyCopilotStream({
      mode: 'flag-tuning',
      prompt: 'Suggest flags',
      context,
      signal: callerAbort.signal,
      requireRuntimeFn: async () =>
        ({
          ok: true,
          scope: {
            signal: scopeController.signal,
            client: {
              ai: {
                text: {
                  streamTurn: vi.fn(async () => {
                    async function* events() {
                      yield { type: 'delta' as const, text: 'Try -O3 ' };
                      callerAbort.abort();
                      yield { type: 'delta' as const, text: 'should not be appended' };
                    }
                    const iterator = events();
                    return {
                      cancel: cancelSpy,
                      [Symbol.asyncIterator]: () => iterator,
                    };
                  }),
                },
              },
            },
          },
        }) as unknown as NimiRequireRuntimeResult,
    });
    expect(cancelled.status).toBe('cancelled');
    expect(cancelSpy).toHaveBeenCalled();
  });

  it('returns truthful errors from compiler companion when upstream server fails or is unreachable (zero fabricated assembly)', async () => {
    const brokenServer = http.createServer((_req, res) => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Compiler backend exploded' }));
    });
    await new Promise<void>((resolve) => brokenServer.listen(0, '127.0.0.1', () => resolve()));
    const brokenOrigin = `http://127.0.0.1:${(brokenServer.address() as { port: number }).port}`;
    let closed = false;
    const closeBroken = async () => {
      if (!closed) {
        closed = true;
        await new Promise<void>((resolve) => brokenServer.close(() => resolve()));
      }
    };
    cleanups.push(closeBroken);

    const allowlist = new CeServerOriginAllowlist(null);
    const store = new CeConnectionStore(null, allowlist);
    await store.save({
      serverUrl: brokenOrigin,
      serverLabel: 'broken.local',
      languageCount: 1,
    });

    const mockIntegration: CeCompilerIntegrationClient = {
      registerProvider: vi.fn(),
      pollProvider: vi.fn(),
      completeProvider: vi.fn(),
      unregisterProvider: vi.fn(),
    };
    const companion = new CeCompilerCompanion(mockIntegration, store, allowlist);

    await expect(
      companion.executeOperation(
        COMPILER_COMPILE_SNIPPET_OP,
        JSON.stringify({ compilerId: 'g142', source: 'int main() { return 0; }' }),
        new AbortController().signal,
      ),
    ).rejects.toThrow('CE_UPSTREAM_500');

    await closeBroken();
    await expect(
      companion.executeOperation(
        COMPILER_COMPILE_SNIPPET_OP,
        JSON.stringify({ compilerId: 'g142', source: 'int main() { return 0; }' }),
        new AbortController().signal,
      ),
    ).rejects.toThrow('CE_UPSTREAM_502');
  });

  it('enforces unconditional onSessionInvalidated with zero cause.retryable retention and verifies src-electron/main.ts wiring', async () => {
    const stopSpy = vi.fn();
    const serveSpy = vi.fn(async () => undefined);
    const resetRendererSpy = vi.fn();

    const lifecycle = createCeSessionLifecycleHandlers({
      createCompanion: () => ({
        serve: serveSpy,
        stop: stopSpy,
      }),
      onResetRenderer: resetRendererSpy,
    });

    const fakeServices = {} as NimiElectronAppBusinessServices;
    lifecycle.onSessionReady(fakeServices);
    expect(lifecycle.hasActiveCompanion()).toBe(true);
    expect(serveSpy).toHaveBeenCalledTimes(1);

    // Even when cause.retryable === true, onSessionInvalidated MUST stop companion and reset renderer unconditionally!
    lifecycle.onSessionInvalidated({
      retryable: true,
      code: 'TRANSIENT_DISCONNECT',
      message: 'Transient transport disconnect',
    } as unknown as NimiElectronLocalAppMaintenanceFailure);
    expect(lifecycle.hasActiveCompanion()).toBe(false);
    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(resetRendererSpy).toHaveBeenCalledTimes(1);

    // Subsequent re-bind + non-retryable invalidation also tears down unconditionally
    lifecycle.onSessionReady(fakeServices);
    expect(lifecycle.hasActiveCompanion()).toBe(true);
    lifecycle.onSessionInvalidated({
      retryable: false,
      code: 'SESSION_REVOKED',
      message: 'Revoked',
    } as unknown as NimiElectronLocalAppMaintenanceFailure);
    expect(lifecycle.hasActiveCompanion()).toBe(false);
    expect(stopSpy).toHaveBeenCalledTimes(2);
    expect(resetRendererSpy).toHaveBeenCalledTimes(2);

    // Guard against future regressions in src-electron/main.ts
    const mainSource = await readFile(
      path.resolve(process.cwd(), 'src-electron/main.ts'),
      'utf8',
    );
    expect(mainSource).toContain('onSessionInvalidated: sessionLifecycle.onSessionInvalidated');
    expect(mainSource).toContain('connectionMutationEpoch');
    expect(mainSource).toContain('getActiveConnectionId');
    expect(mainSource).not.toMatch(/\.retryable\b/u);
  });

  it('preserves local work on transient Nimi disconnect (retained: true) and clears account-scoped state on signed-out/revoked (retained: false)', () => {
    const target = new EventTarget();
    const abortSpy = vi.fn();
    const transientSpy = vi.fn();
    const clearedSpy = vi.fn();
    const cancelOpSpy = vi.fn();

    const detach = attachPassiveNimiLifecycle({
      shell: target as unknown as NimiShellElement,
      onAbortInFlightWork: abortSpy,
      onTransientDisconnect: transientSpy,
      onAccountSessionCleared: clearedSpy,
    });

    const unregister1 = registerActiveNimiOperation(cancelOpSpy);
    target.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: null, retained: true, reason: 'runtime-offline' },
      }),
    );
    expect(cancelOpSpy).toHaveBeenCalledTimes(1);
    expect(abortSpy).toHaveBeenCalledTimes(1);
    expect(transientSpy).toHaveBeenCalledTimes(1);
    expect(clearedSpy).toHaveBeenCalledTimes(0);
    unregister1();

    target.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: null, retained: false, reason: 'signed-out' },
      }),
    );
    expect(clearedSpy).toHaveBeenCalledTimes(1);

    target.dispatchEvent(new CustomEvent('nimi:revoked'));
    expect(clearedSpy).toHaveBeenCalledTimes(2);

    detach();
  });

  it('enforces @nimiplatform/app-shell@0.27.0 unified viewKey precedence, revocation-first across all 6 canonical codes + pendingRevocation, explicit signed-out latch clearing, and Desktop webView === null consistency', () => {
    const fakeScope = (viewKey: string): NimiAppScope =>
      ({
        viewKey,
        signal: new AbortController().signal,
        client: {},
        features: {},
      }) as unknown as NimiAppScope;

    // 1. Unified viewKey precedence: ev.detail.viewKey ?? snapshot?.webView?.viewKey ?? scope?.viewKey ?? null
    const snapshotWithWebView = {
      identity: { status: 'signed-in', user: null, viewKey: 'id-1', signal: new AbortController().signal },
      runtime: { status: 'connected', scope: fakeScope('scope-key') },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      webView: { viewKey: 'webview-key', scope: fakeScope('scope-key') },
    } as unknown as NimiAppSessionSnapshot;

    expect(
      resolveNimiViewKey({
        eventViewKey: 'event-key',
        snapshot: snapshotWithWebView,
        scope: fakeScope('scope-key'),
      }),
    ).toBe('event-key');
    expect(
      resolveNimiViewKey({
        eventViewKey: null,
        snapshot: snapshotWithWebView,
        scope: fakeScope('scope-key'),
      }),
    ).toBe('webview-key');
    expect(
      resolveNimiViewKey({
        eventViewKey: null,
        snapshot: { ...snapshotWithWebView, webView: null },
        scope: fakeScope('scope-key'),
      }),
    ).toBe('scope-key');
    expect(
      resolveNimiViewKey({
        eventViewKey: null,
        snapshot: {
          identity: { status: 'signed-out' },
          runtime: { status: 'disconnected' },
          busy: 'none',
          issue: null,
          pendingRevocation: false,
          webView: null,
        },
        scope: null,
      }),
    ).toBeNull();

    // 2. All 6 canonical app-shell@0.27.0 REVOCATION_REASON_CODES + pendingRevocation trigger revocation-first
    const canonicalCodes = [
      'RUNTIME_CLIENT_SOURCE_PAUSED',
      'RUNTIME_CLIENT_NOT_ADMITTED',
      'SOURCE_NOT_ALLOWED',
      'RUNTIME_CLIENT_CONTEXT_INVALID',
      'PRIMARY_RUNTIME_BINDING_CHANGED',
      'RUNTIME_CLIENT_SOURCE_CHANGED',
    ];
    expect([...NIMI_REVOCATION_REASON_CODES]).toEqual(canonicalCodes);

    for (const code of canonicalCodes) {
      expect(
        isNimiSnapshotRevoked({
          identity: { status: 'signed-out' },
          runtime: { status: 'unavailable' },
          busy: 'none',
          issue: { area: 'runtime', message: 'revoked', reasonCode: code },
          pendingRevocation: false,
          webView: null,
        }),
      ).toBe(true);
    }
    expect(
      isNimiSnapshotRevoked({
        identity: { status: 'signed-out' },
        runtime: { status: 'disconnected' },
        busy: 'none',
        issue: null,
        pendingRevocation: true,
        webView: null,
      }),
    ).toBe(true);

    // 3. Desktop `webView === null` consistent across `nimi:scope-change` + same-tick `nimi:state-change`,
    //    revocation-first latch, and explicit `signed-out` clearing the latch
    class FakeNimiShell extends EventTarget {
      snapshot: NimiAppSessionSnapshot | null = null;
    }

    const shell = new FakeNimiShell();
    const states: PassiveNimiLifecycleState[] = [];
    const clearedSpy = vi.fn();
    const transientSpy = vi.fn();

    const detach = attachPassiveNimiLifecycle({
      shell: shell as unknown as NimiShellElement,
      onAccountSessionCleared: clearedSpy,
      onTransientDisconnect: transientSpy,
      onLifecycleStateChange: (next) => states.push(next),
    });

    // 3a. Desktop connected: scope-change + same-tick state-change with webView === null
    const desktopScope = fakeScope('connection-1');
    const desktopConnectedSnapshot: NimiAppSessionSnapshot = {
      identity: {
        status: 'signed-in',
        user: { displayName: 'Dev', accountId: 'acc-1' },
        viewKey: 'identity-1',
        signal: new AbortController().signal,
      },
      runtime: { status: 'connected', scope: desktopScope },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      webView: null,
    };
    shell.snapshot = desktopConnectedSnapshot;
    shell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: desktopScope, viewKey: 'connection-1', retained: false, reason: 'connected' },
      }),
    );
    shell.dispatchEvent(
      new CustomEvent('nimi:state-change', {
        detail: { snapshot: desktopConnectedSnapshot },
      }),
    );
    expect(states.at(-1)).toEqual({
      connected: true,
      viewKey: 'connection-1',
      revocationLatched: false,
      status: 'connected',
    });
    expect(states).toHaveLength(1);
    expect(clearedSpy).toHaveBeenCalledTimes(0);
    expect(transientSpy).toHaveBeenCalledTimes(0);

    // 3b. Revocation-first: pendingRevocation === true with identity.status === 'signed-out' MUST latch revocation
    const revokedSnapshot: NimiAppSessionSnapshot = {
      identity: { status: 'signed-out' },
      runtime: { status: 'unavailable' },
      busy: 'none',
      issue: {
        area: 'runtime',
        message: 'Paused',
        reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED',
      },
      pendingRevocation: true,
      webView: null,
    };
    shell.snapshot = revokedSnapshot;
    shell.dispatchEvent(
      new CustomEvent('nimi:revoked', {
        detail: { reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' },
      }),
    );
    shell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: null, viewKey: null, retained: false, reason: 'revoked' },
      }),
    );
    shell.dispatchEvent(
      new CustomEvent('nimi:state-change', {
        detail: { snapshot: revokedSnapshot },
      }),
    );
    expect(states.at(-1)).toEqual({
      connected: false,
      viewKey: null,
      revocationLatched: true,
      status: 'revoked',
    });
    expect(clearedSpy).toHaveBeenCalledTimes(1);

    // Non-signed-out disconnect while latched must NOT drop the revocation latch
    shell.dispatchEvent(
      new CustomEvent('nimi:disconnected', {
        detail: { manual: false, retained: false },
      }),
    );
    expect(states.at(-1)?.revocationLatched).toBe(true);

    // Non-explicit identity: signed-out (e.g., same-tick unexpected sign-out without
    // runtime.reason === 'signed-out') MUST preserve the active revocation latch!
    const nonExplicitSignedOutSnapshot: NimiAppSessionSnapshot = {
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      webView: null,
    };
    shell.snapshot = nonExplicitSignedOutSnapshot;
    shell.dispatchEvent(
      new CustomEvent('nimi:state-change', {
        detail: { snapshot: nonExplicitSignedOutSnapshot },
      }),
    );
    expect(states.at(-1)).toEqual({
      connected: false,
      viewKey: null,
      revocationLatched: true,
      status: 'revoked',
    });
    expect(clearedSpy).toHaveBeenCalledTimes(1);

    // 3c. Explicit signed-out clears revocation latch + private state consistently across scope-change & same-tick state-change
    const signedOutSnapshot: NimiAppSessionSnapshot = {
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected', reason: 'signed-out' },
      busy: 'none',
      issue: null,
      pendingRevocation: false,
      webView: null,
    };
    shell.snapshot = signedOutSnapshot;
    shell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: null, viewKey: null, retained: false, reason: 'signed-out' },
      }),
    );
    shell.dispatchEvent(
      new CustomEvent('nimi:state-change', {
        detail: { snapshot: signedOutSnapshot },
      }),
    );
    expect(states.at(-1)).toEqual({
      connected: false,
      viewKey: null,
      revocationLatched: false,
      status: 'signed-out',
    });
    expect(clearedSpy).toHaveBeenCalledTimes(2);
    expect(transientSpy).toHaveBeenCalledTimes(0);

    detach();
  });
});
