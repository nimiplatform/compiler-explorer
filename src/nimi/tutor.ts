import type { NimiLocalAppTextMessage } from '@nimiplatform/sdk/app';
import type { CodeSnippet, CompileResult, OptLevel, TargetArch } from '@/core/types';
import { CE_AI_MAX_TOKENS } from './runtime';

export { CE_AI_MAX_TOKENS };

export const SAMPLE_TUTOR_FOCUS =
  'Explain the hot path in the emitted assembly, point out any branch misprediction, stack traffic, or strength-reduction opportunities, and rewrite the function to minimize emitted instructions and latency.';

export interface AsmTutorPromptContext {
  readonly snippet: CodeSnippet;
  readonly compiled: CompileResult;
  readonly arch: TargetArch;
  readonly optLevel: OptLevel;
  readonly userFocus: string;
}

export interface AsmTutorSuggestion {
  readonly title: string;
  readonly explanation: string;
  readonly bottlenecks: readonly string[];
  readonly predictedInstructionReduction: string;
  readonly optimizedCode: string;
  readonly recommendedOpt?: OptLevel;
}

export interface ParsedAsmTutorResult {
  readonly valid: boolean;
  readonly suggestion: AsmTutorSuggestion | null;
  readonly errorSummary: string | null;
}

/**
 * Extracts a JSON object string from fenced ```json blocks or mixed prose responses.
 */
export function extractFencedJson(rawText: string): string | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const fencedMatches = [...trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  for (const match of fencedMatches) {
    const inner = match[1]?.trim();
    if (inner && inner.startsWith('{') && inner.endsWith('}')) {
      return inner;
    }
  }
  for (const match of fencedMatches) {
    const inner = match[1]?.trim();
    if (inner) {
      const first = inner.indexOf('{');
      const last = inner.lastIndexOf('}');
      if (first !== -1 && last > first) {
        return inner.slice(first, last + 1);
      }
    }
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return null;
}

/**
 * Repairs unescaped literal newlines/tabs inside JSON string literals when
 * a language model emits raw multi-line C code inside `optimizedCode`.
 */
function repairControlCharsInJsonStrings(jsonText: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  for (let i = 0; i < jsonText.length; i += 1) {
    const ch = jsonText[i]!;
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === '\\') {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\r') {
        out += '\\r';
      } else if (ch === '\t') {
        out += '\\t';
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') {
        inString = true;
      }
      out += ch;
    }
  }
  return out;
}

function parseJsonObjectLenient(rawText: string): Record<string, unknown> | null {
  const candidates: string[] = [];
  const extracted = extractFencedJson(rawText);
  if (extracted) {
    candidates.push(extracted);
    candidates.push(repairControlCharsInJsonStrings(extracted));
  }
  const trimmed = rawText.trim();
  if (trimmed && trimmed !== extracted) {
    candidates.push(trimmed);
    candidates.push(repairControlCharsInJsonStrings(trimmed));
  }

  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try next repair candidate
    }
  }
  return null;
}

export function buildAsmTutorMessages(
  context: AsmTutorPromptContext,
): readonly NimiLocalAppTextMessage[] {
  const systemPrompt = [
    'You are the Compiler Explorer AI Assembly & Optimization Tutor (Godbolt micro-architecture specialist).',
    'Analyze the user source code and its exact emitted assembly for the requested ISA and optimization flag.',
    'Return ONLY a strict ```json``` fenced block matching this exact JSON object schema:',
    '{',
    '  "title": "Short title for the optimized variant (e.g. Fast Closed-Form Sum)",',
    '  "explanation": "Clear, grounded 2-4 sentence explanation of the emitted assembly instructions, register usage, and why your rewrite executes faster.",',
    '  "bottlenecks": ["Concrete bottleneck 1 referencing emitted instructions", "Concrete bottleneck 2"],',
    '  "predictedInstructionReduction": "Concise predicted win (e.g. ~45% fewer instructions, 0 stack spills)",',
    '  "recommendedOpt": "O2",',
    '  "optimizedCode": "int optimized_fn(int n) {\\n    return (n * (n + 1)) >> 1;\\n}"',
    '}',
    '',
    'Rules:',
    '- `optimizedCode` MUST be a self-contained C/C++/Rust-like function using standard integer types, arithmetic, bitwise/shift ops, loops, conditionals, or array indexing (no #include headers or macros required) so it compiles cleanly in the in-browser compiler.',
    '- Escape newlines inside JSON strings as \\n so the JSON parses cleanly.',
    '- Ground every explanation strictly in the provided assembly listing and metrics.',
  ].join('\n');

  const userPrompt = [
    `Focus Question:\n${context.userFocus.trim() || SAMPLE_TUTOR_FOCUS}`,
    '',
    `Target Compiler: ${context.compiled.compilerLabel} (${context.compiled.flags})`,
    `Snippet Title: ${context.snippet.title} (${context.snippet.language})`,
    `Metrics: ${context.compiled.metrics.instructionCount} instructions, ${context.compiled.metrics.stackBytes}B stack, ${context.compiled.metrics.branchCount} branches, ${context.compiled.metrics.callCount} calls, ~${context.compiled.metrics.estimatedCycles} static cycles`,
    '',
    'Active Source Code:',
    '```c',
    context.snippet.code.trim(),
    '```',
    '',
    'Emitted Assembly:',
    '```asm',
    context.compiled.asmText.slice(0, 4000),
    '```',
  ].join('\n');

  return [
    { role: 'system', text: systemPrompt },
    { role: 'user', text: userPrompt },
  ];
}

export function parseAsmTutorResponse(rawText: string): ParsedAsmTutorResult {
  const obj = parseJsonObjectLenient(rawText);
  if (!obj) {
    return {
      valid: false,
      suggestion: null,
      errorSummary:
        'Could not locate a valid structured JSON analysis in the AI response. Please retry.',
    };
  }

  const explanation =
    typeof obj.explanation === 'string'
      ? obj.explanation.trim()
      : typeof obj.analysis === 'string'
        ? obj.analysis.trim()
        : typeof obj.summary === 'string'
          ? obj.summary.trim()
          : '';

  const optimizedCodeRaw =
    typeof obj.optimizedCode === 'string'
      ? obj.optimizedCode.trim()
      : typeof obj.optimized_code === 'string'
        ? obj.optimized_code.trim()
        : typeof obj.code === 'string'
          ? obj.code.trim()
          : '';

  if (!explanation || !optimizedCodeRaw) {
    return {
      valid: false,
      suggestion: null,
      errorSummary:
        'The AI response JSON must include both a non-empty `explanation` and `optimizedCode`.',
    };
  }

  const title =
    typeof obj.title === 'string' && obj.title.trim()
      ? obj.title.trim()
      : 'AI Optimized Variant';

  const rawBottlenecks = Array.isArray(obj.bottlenecks)
    ? obj.bottlenecks
    : Array.isArray(obj.findings)
      ? obj.findings
      : [];
  const bottlenecks = rawBottlenecks
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim())
    .slice(0, 6);

  const predictedInstructionReduction =
    typeof obj.predictedInstructionReduction === 'string' &&
    obj.predictedInstructionReduction.trim()
      ? obj.predictedInstructionReduction.trim()
      : typeof obj.predicted_reduction === 'string' && obj.predicted_reduction.trim()
        ? obj.predicted_reduction.trim()
        : 'Reduced instruction & cycle count';

  const rawOpt = obj.recommendedOpt ?? obj.recommended_opt;
  const recommendedOpt: OptLevel | undefined =
    rawOpt === 'O0' || rawOpt === 'O2' || rawOpt === 'O3'
      ? rawOpt
      : rawOpt === '-O0'
        ? 'O0'
        : rawOpt === '-O2'
          ? 'O2'
          : rawOpt === '-O3'
            ? 'O3'
            : undefined;

  return {
    valid: true,
    suggestion: {
      title,
      explanation,
      bottlenecks,
      predictedInstructionReduction,
      optimizedCode: optimizedCodeRaw.endsWith('\n')
        ? optimizedCodeRaw
        : `${optimizedCodeRaw}\n`,
      recommendedOpt,
    },
    errorSummary: null,
  };
}

export function createSnippetFromTutorSuggestion(
  suggestion: AsmTutorSuggestion,
  baseSnippet: CodeSnippet,
): CodeSnippet {
  const now = new Date().toISOString();
  return {
    id: `snippet-ai-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    title: suggestion.title,
    language: baseSnippet.language,
    description: `${suggestion.predictedInstructionReduction} — ${suggestion.explanation.slice(0, 140)}`,
    code: suggestion.optimizedCode,
    recommendedOpt: suggestion.recommendedOpt ?? baseSnippet.recommendedOpt,
    recommendedArch: baseSnippet.recommendedArch,
    builtin: false,
    createdAt: now,
    updatedAt: now,
  };
}
