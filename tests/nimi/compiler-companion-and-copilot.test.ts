import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NimiRequireRuntimeResult } from '@nimiplatform/app-shell';
import type { NimiIntegrationProviderCall } from '@nimiplatform/sdk/app';
import {
  ANALYST_SLOT_ID,
  buildAssemblyCopilotMessages,
  runAssemblyCopilotStream,
  type AssemblyCopilotContext,
} from '../../src/nimi/assembly-copilot';
import {
  CE_COMPILER_INTEGRATION_ID,
  CeCompilerCompanion,
  COMPILER_COMPILE_SNIPPET_OP,
  COMPILER_LIST_OP,
  type CeCompilerIntegrationClient,
} from '../../src-electron/ce-compiler-companion';
import { CeConnectionStore, CeServerOriginAllowlist } from '../../src-electron/ce-proxy';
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
});
