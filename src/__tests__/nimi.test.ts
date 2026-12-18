import { describe, expect, it, vi } from 'vitest';
import type { NimiRequireRuntimeOptions, NimiShellElement } from '@nimiplatform/app-shell';
import type { NimiAppIntegrationProvider } from '@nimiplatform/sdk/app';
import { compileSource } from '@/core/compiler';
import { createInitialWorkspace } from '@/core/presets';
import {
  attachPassiveNimiLifecycle,
  CE_AI_MAX_TOKENS,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  registerActiveNimiOperation,
  SLOT_ASM_TUTOR,
  streamAsmTutorTurn,
} from '@/nimi/runtime';
import {
  CE_SNIPPETS_COMPILE_OP,
  CE_SNIPPETS_INTEGRATION_ID,
  CE_SNIPPETS_LIST_OP,
  CE_SNIPPETS_OPERATIONS,
  dispatchCeSnippetsOperation,
  requestCeIntegrationRuntime,
  serveCeSnippetsIntegrationScope,
} from '@/nimi/snippets-provider';
import {
  buildAsmTutorMessages,
  extractFencedJson,
  parseAsmTutorResponse,
  SAMPLE_TUTOR_FOCUS,
} from '@/nimi/tutor';

describe('AI Assembly Tutor parser & runtime streaming', () => {
  it('extracts and parses fenced JSON with multi-line C code and lenient control-char repair', () => {
    const raw = `Here is my optimization analysis:
\`\`\`json
{
  "title": "Branchless Closed-Form Sum",
  "explanation": "Replaces the loop with n*(n+1)/2 using lea, imul, and sar.",
  "bottlenecks": ["O(n) induction loop", "loop back-edge branch"],
  "predictedInstructionReduction": "-60% instructions, 0B stack",
  "recommendedOpt": "O2",
  "optimizedCode": "int sum_fast(int n) {
    return n > 0 ? ((n * (n + 1)) >> 1) : 0;
}"
}
\`\`\``;

    expect(extractFencedJson(raw)).toContain('"Branchless Closed-Form Sum"');
    const parsed = parseAsmTutorResponse(raw);
    expect(parsed.valid).toBe(true);
    expect(parsed.suggestion?.title).toBe('Branchless Closed-Form Sum');
    expect(parsed.suggestion?.bottlenecks).toHaveLength(2);
    expect(parsed.suggestion?.optimizedCode).toContain('int sum_fast');
    expect(parsed.suggestion?.recommendedOpt).toBe('O2');
  });

  it('rejects malformed or incomplete AI responses gracefully', () => {
    expect(parseAsmTutorResponse('no json here').valid).toBe(false);
    expect(parseAsmTutorResponse('```json\n{"explanation": "only text"}\n```').valid).toBe(false);
  });

  it('builds grounded tutor messages and streams via asm_tutor with maxTokens 2400', async () => {
    const ws = createInitialWorkspace();
    const snippet = ws.snippets[0]!;
    const compiled = compileSource(snippet.code, { arch: 'x86_64-intel', optLevel: 'O0' });
    const messages = buildAsmTutorMessages({
      snippet,
      compiled,
      arch: 'x86_64-intel',
      optLevel: 'O0',
      userFocus: SAMPLE_TUTOR_FOCUS,
    });

    expect(messages).toHaveLength(2);
    expect(messages[1]!.text).toContain('sum_to');
    expect(messages[1]!.text).toContain('rbp');

    const streamTurn = vi.fn().mockResolvedValue({
      cancel: vi.fn(),
      async *[Symbol.asyncIterator]() {
        yield { type: 'delta', text: '```json\n{"title":"Fast","explanation":"ok","optimizedCode":"int f(int x){return x;}"}\n```' };
        yield { type: 'completed' };
      },
    });

    const requireFn = vi.fn().mockResolvedValue({
      ok: true,
      scope: {
        signal: new AbortController().signal,
        client: { ai: { text: { streamTurn } } },
      },
    });

    const result = await streamAsmTutorTurn({
      messages,
      requireRuntimeFn: requireFn,
    });

    expect(requireFn).toHaveBeenCalledWith(
      expect.objectContaining({ feature: 'AI Assembly Tutor', slotId: SLOT_ASM_TUTOR }),
    );
    expect(streamTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        selection: { slotId: SLOT_ASM_TUTOR },
        maxTokens: CE_AI_MAX_TOKENS,
      }),
    );
    expect(result.status).toBe('completed');
  });

  it('returns connection-required cleanly when Runtime is disconnected', async () => {
    const result = await streamAsmTutorTurn({
      messages: [{ role: 'user', text: 'explain' }],
      requireRuntimeFn: async () => ({
        ok: false,
        reason: 'disconnected',
        reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
        prompted: true,
      }),
    });
    expect(result.status).toBe('connection-required');
  });
});

describe('compiler_explorer.snippets.v1 Integration Provider', () => {
  it('declares compliant operation metadata with retryPolicy none and supportsCancel false', () => {
    expect(CE_SNIPPETS_INTEGRATION_ID).toBe(
      'io.github.nimiplatform.compiler_explorer.snippets.v1',
    );
    expect(CE_SNIPPETS_OPERATIONS.map((o) => o.name)).toEqual([
      CE_SNIPPETS_LIST_OP,
      CE_SNIPPETS_COMPILE_OP,
    ]);
    for (const op of CE_SNIPPETS_OPERATIONS) {
      expect(op.retryPolicy).toBe('none');
      expect(op.supportsCancel).toBe(false);
    }
  });

  it('dispatches snippets.list and snippets.compile deterministically', () => {
    const ws = createInitialWorkspace();
    const store = { readWorkspace: () => ws };

    const listed = dispatchCeSnippetsOperation(
      store,
      CE_SNIPPETS_LIST_OP,
      JSON.stringify({ query: 'popcount' }),
    ) as { totalSnippets: number; snippets: { id: string }[] };
    expect(listed.totalSnippets).toBe(5);
    expect(listed.snippets).toHaveLength(1);
    expect(listed.snippets[0]!.id).toBe('builtin-popcount');

    const compiled = dispatchCeSnippetsOperation(
      store,
      CE_SNIPPETS_COMPILE_OP,
      JSON.stringify({
        source: 'int mul4(int x) { return x * 4; }',
        arch: 'arm64',
        optLevel: 'O2',
      }),
    ) as { ok: boolean; asmText: string; functions: string[] };
    expect(compiled.ok).toBe(true);
    expect(compiled.functions).toEqual(['mul4']);
    expect(compiled.asmText).toContain('lsl');
  });

  it('serves register -> poll -> complete -> unregister lifecycle and omits action in requireNimiRuntime', async () => {
    const ws = createInitialWorkspace();
    const store = { readWorkspace: () => ws };
    const ac = new AbortController();

    const completed: Array<{ callId: string; resultJson: string; errorCode: string }> = [];
    let pollCount = 0;

    const provider: NimiAppIntegrationProvider = {
      registerProvider: vi.fn().mockResolvedValue({ targetRef: 'target-ce-1' }),
      unregisterProvider: vi.fn().mockResolvedValue(undefined),
      pollProvider: vi.fn().mockImplementation(async () => {
        pollCount += 1;
        if (pollCount === 1) {
          return {
            calls: [
              {
                callId: 'c1',
                targetRef: 'target-ce-1',
                operation: CE_SNIPPETS_LIST_OP,
                inputJson: '{}',
              },
              {
                callId: 'c2',
                targetRef: 'target-ce-1',
                operation: CE_SNIPPETS_COMPILE_OP,
                inputJson: JSON.stringify({ snippetId: 'builtin-sum-gauss', optLevel: 'O2' }),
              },
            ],
          };
        }
        ac.abort();
        return { calls: [] };
      }),
      completeProvider: vi.fn().mockImplementation(async (args) => {
        completed.push(args);
      }),
    };

    await serveCeSnippetsIntegrationScope(provider, store, ac.signal);

    expect(provider.registerProvider).toHaveBeenCalledWith(
      expect.objectContaining({ integrationId: CE_SNIPPETS_INTEGRATION_ID }),
    );
    expect(completed).toHaveLength(2);
    expect(completed[0]!.errorCode).toBe('');
    expect(JSON.parse(completed[0]!.resultJson).totalSnippets).toBe(5);
    expect(JSON.parse(completed[1]!.resultJson).ok).toBe(true);
    expect(provider.unregisterProvider).toHaveBeenCalledWith({ targetRef: 'target-ce-1' });

    // Verify requestCeIntegrationRuntime omits `action`
    let capturedOpts: NimiRequireRuntimeOptions | undefined;
    await requestCeIntegrationRuntime({
      silent: true,
      requireRuntimeFn: async (opts) => {
        capturedOpts = opts;
        return {
          ok: false,
          reason: 'disconnected',
          reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
          prompted: false,
        };
      },
    });
    expect(capturedOpts).toBeDefined();
    expect('action' in (capturedOpts ?? {})).toBe(false);
  });
});

describe('Passive Nimi Lifecycle Retention', () => {
  it('retains local state and aborts in-flight AI work on transient disconnect (retained: true)', () => {
    const fakeShell = document.createElement('div') as unknown as NimiShellElement;
    const cancelSpy = vi.fn();
    registerActiveNimiOperation(cancelSpy);

    const onTransient = vi.fn();
    const onCleared = vi.fn();

    const detach = attachPassiveNimiLifecycle(
      {
        onTransientDisconnect: onTransient,
        onAccountSessionCleared: onCleared,
      },
      { shell: fakeShell },
    );

    fakeShell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: null, retained: true, reason: 'transient-disconnect' },
      }),
    );

    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(onTransient).toHaveBeenCalledTimes(1);
    expect(onCleared).not.toHaveBeenCalled();

    detach();
  });
});
