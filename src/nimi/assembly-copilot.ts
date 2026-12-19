import type {
  NimiLocalAppTextMessage,
  NimiLocalAppTextTurnEvent,
  NimiLocalAppTextTurnInput,
} from '@nimiplatform/sdk/app';
import type { CeCompileResponse } from '@/core/ce-types';
import {
  isNimiConnectionRequiredResult,
  registerActiveNimiOperation,
  requireNimiRuntime,
  type NimiRequireRuntimeBlockedResult,
  type RequireRuntimeFn,
} from './runtime';

export const ANALYST_SLOT_ID = 'analyst';
export const ANALYST_MAX_TOKENS = 2000;

export type AssemblyCopilotMode = 'explain-asm' | 'opt-review' | 'flag-tuning';

export interface AssemblyCopilotContext {
  readonly serverLabel: string;
  readonly languageId: string;
  readonly languageName: string;
  readonly compilerId: string;
  readonly compilerName: string;
  readonly compilerSemver?: string | null;
  readonly instructionSet?: string | null;
  readonly userArguments: string;
  readonly source: string;
  readonly compileResult: CeCompileResponse | null;
  readonly focusedSourceLine?: number | null;
}

export type AssemblyCopilotOutcome =
  | {
      readonly status: 'completed';
      readonly text: string;
    }
  | {
      readonly status: 'cancelled';
      readonly partialText: string;
    }
  | {
      readonly status: 'connection-required';
      readonly blocked: NimiRequireRuntimeBlockedResult;
    }
  | {
      readonly status: 'failed';
      readonly message: string;
      readonly partialText: string;
    };

function formatNumberedSource(source: string, maxChars = 6000): string {
  const clipped = source.slice(0, maxChars);
  const lines = clipped.split(/\r?\n/u);
  const numbered = lines.map((line, index) => `${String(index + 1).padStart(3, ' ')} | ${line}`);
  if (source.length > maxChars) {
    numbered.push('... (source truncated for prompt budget)');
  }
  return numbered.join('\n');
}

function formatLiveAssembly(compileResult: CeCompileResponse | null, maxLines = 180): string {
  if (!compileResult) {
    return '(not compiled yet — run Compile against the connected Compiler Explorer server first)';
  }
  if (compileResult.asm.length === 0) {
    return '(compiler returned 0 assembly lines)';
  }
  const lines = compileResult.asm.slice(0, maxLines).map((entry) => {
    const srcTag =
      entry.source?.line && entry.source.mainsource !== false
        ? `[L${entry.source.line}]`.padEnd(7, ' ')
        : '       ';
    return `${srcTag}${entry.text}`;
  });
  if (compileResult.asm.length > maxLines) {
    lines.push(`... (${compileResult.asm.length - maxLines} more assembly lines omitted)`);
  }
  return lines.join('\n');
}

function formatDiagnostics(compileResult: CeCompileResponse | null, maxLines = 40): string {
  if (!compileResult) {
    return '(none)';
  }
  const diag = compileResult.stderr
    .map((line) => line.text.trimEnd())
    .filter((text) => text.length > 0);
  if (diag.length === 0) {
    return '(no stderr diagnostics)';
  }
  const clipped = diag.slice(0, maxLines);
  if (diag.length > maxLines) {
    clipped.push(`... (${diag.length - maxLines} more diagnostic lines omitted)`);
  }
  return clipped.join('\n');
}

export function buildAssemblyCopilotMessages(options: {
  readonly mode: AssemblyCopilotMode;
  readonly prompt: string;
  readonly context: AssemblyCopilotContext;
}): readonly NimiLocalAppTextMessage[] {
  const { mode, context } = options;

  const modeInstructions: Record<AssemblyCopilotMode, string> = {
    'explain-asm': [
      'Mode: Grounded Line-by-Line Assembly Explanation.',
      'Explain the emitted assembly instructions step by step, mapping each instruction group back to its real source line (`[L#]`) and calling convention / register usage.',
      'If compilation failed (`exit code != 0`), explain the real stderr compiler diagnostics first.',
      'NEVER fabricate instructions, registers, source lines, or compiler passes not present in the live Compiler Explorer output below.',
    ].join('\n'),
    'opt-review': [
      'Mode: Vectorization, Inlining & Branch-Elimination Audit.',
      'Inspect the real emitted assembly below and evaluate:',
      '1) Whether loops were vectorized (SIMD registers/instructions) or remained scalar,',
      '2) Inlining, stack frame overhead, and register allocation / spills,',
      '3) Conditional branches vs branchless `cmov`/predicated sequences and redundant loads/stores.',
      'Cite ONLY the actual instructions and labels present in the live Compiler Explorer output below.',
    ].join('\n'),
    'flag-tuning': [
      'Mode: Compiler Flag & Target Optimization Suggestions.',
      'Based strictly on the connected compiler ID, language, current flags, and emitted assembly below, propose concrete, valid compiler flags for this exact compiler (for example `-O3`, `-march=...`, `-fno-exceptions`, `-ffast-math` with IEEE-754 caveats, or `-C target-cpu=...` for rustc) and explain what instruction changes to verify when re-compiling.',
      'NEVER invent nonexistent compiler flags or fabricate assembly output you have not observed.',
    ].join('\n'),
  };

  const defaultPrompts: Record<AssemblyCopilotMode, string> = {
    'explain-asm':
      'Explain the emitted assembly line by line and map it back to my source code.',
    'opt-review':
      'Audit this assembly for vectorization, inlining, stack spills, and branch elimination opportunities.',
    'flag-tuning':
      'Suggest concrete compiler flags for this exact compiler and explain what changes to inspect in the output.',
  };

  const metaLines = [
    `Connected Compiler Explorer Server: ${context.serverLabel}`,
    `Language: ${context.languageName} (${context.languageId})`,
    `Compiler: ${context.compilerName} [id=${context.compilerId}${context.compilerSemver ? `, semver=${context.compilerSemver}` : ''}${context.instructionSet ? `, isa=${context.instructionSet}` : ''}]`,
    `Compiler Flags: ${context.userArguments.trim() || '(none)'}`,
    `Compiler Exit Code: ${context.compileResult ? String(context.compileResult.code) : 'not compiled yet'}`,
    ...(context.focusedSourceLine
      ? [`User Focused Source Line: Line ${context.focusedSourceLine}`]
      : []),
  ];

  const systemText = [
    `You are Compiler Explorer Assembly & Optimization Copilot grounded strictly in live output from "${context.serverLabel}".`,
    'Respond in the same language as the user prompt. Be precise, concise, and strictly factual.',
    modeInstructions[mode],
    '',
    'Live Compilation Metadata:',
    ...metaLines,
    '',
    'Source Code:',
    formatNumberedSource(context.source),
    '',
    'Real Emitted Assembly (from connected Compiler Explorer server):',
    formatLiveAssembly(context.compileResult),
    '',
    'Compiler Diagnostics (stderr):',
    formatDiagnostics(context.compileResult),
  ].join('\n');

  const userPrompt = options.prompt.trim().slice(0, 1600) || defaultPrompts[mode];

  return [
    { role: 'system', text: systemText },
    { role: 'user', text: userPrompt },
  ];
}

export async function runAssemblyCopilotStream(options: {
  readonly mode: AssemblyCopilotMode;
  readonly prompt: string;
  readonly context: AssemblyCopilotContext;
  readonly onDelta?: (delta: string, accumulated: string) => void;
  readonly signal?: AbortSignal;
  readonly requireRuntimeFn?: RequireRuntimeFn;
}): Promise<AssemblyCopilotOutcome> {
  const requireFn = options.requireRuntimeFn ?? requireNimiRuntime;
  const runtime = await requireFn({
    feature: 'Assembly & Optimization Copilot',
    action: 'ai',
    slotId: ANALYST_SLOT_ID,
    ...(options.signal ? { signal: options.signal } : {}),
  });

  if (isNimiConnectionRequiredResult(runtime) || !runtime.ok) {
    return { status: 'connection-required', blocked: runtime };
  }

  const { scope } = runtime;
  if (scope.signal.aborted || options.signal?.aborted) {
    return { status: 'cancelled', partialText: '' };
  }

  const messages = buildAssemblyCopilotMessages({
    mode: options.mode,
    prompt: options.prompt,
    context: options.context,
  });

  let cancelled = false;
  let cancelStreamFn: (() => Promise<void>) | null = null;
  const triggerCancel = () => {
    if (cancelled) return;
    cancelled = true;
    void cancelStreamFn?.().catch(() => undefined);
  };

  const unregister = registerActiveNimiOperation(triggerCancel);
  options.signal?.addEventListener('abort', triggerCancel, { once: true });
  scope.signal.addEventListener('abort', triggerCancel, { once: true });

  let accumulated = '';
  try {
    const turnInput: NimiLocalAppTextTurnInput = {
      selection: { slotId: ANALYST_SLOT_ID },
      messages: [...messages],
      maxTokens: ANALYST_MAX_TOKENS,
      temperature: options.mode === 'flag-tuning' ? 0.25 : 0.35,
    };

    const stream = await scope.client.ai.text.streamTurn(turnInput);
    cancelStreamFn = () => stream.cancel();

    if (cancelled || scope.signal.aborted || options.signal?.aborted) {
      await stream.cancel().catch(() => undefined);
      return { status: 'cancelled', partialText: accumulated };
    }

    for await (const event of stream as AsyncIterable<NimiLocalAppTextTurnEvent>) {
      if (cancelled || scope.signal.aborted || options.signal?.aborted) {
        await stream.cancel().catch(() => undefined);
        return { status: 'cancelled', partialText: accumulated };
      }

      if (event.type === 'delta' && event.text) {
        accumulated += event.text;
        options.onDelta?.(event.text, accumulated);
      } else if (event.type === 'failed') {
        const hint = event.actionHint ? ` (${event.actionHint})` : '';
        return {
          status: 'failed',
          message: `${event.reasonCode || 'Assembly & Optimization Copilot request failed'}${hint}`,
          partialText: accumulated,
        };
      } else if (event.type === 'completed') {
        break;
      }
    }

    if (cancelled || scope.signal.aborted || options.signal?.aborted) {
      return { status: 'cancelled', partialText: accumulated };
    }

    if (!accumulated.trim()) {
      return {
        status: 'failed',
        message: 'Assembly & Optimization Copilot finished without returning any text.',
        partialText: accumulated,
      };
    }

    return {
      status: 'completed',
      text: accumulated.trim(),
    };
  } catch (error) {
    if (cancelled || scope.signal.aborted || options.signal?.aborted) {
      return { status: 'cancelled', partialText: accumulated };
    }
    return {
      status: 'failed',
      message: error instanceof Error ? error.message : String(error),
      partialText: accumulated,
    };
  } finally {
    unregister();
    options.signal?.removeEventListener('abort', triggerCancel);
    scope.signal?.removeEventListener('abort', triggerCancel);
  }
}
