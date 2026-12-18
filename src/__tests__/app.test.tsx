import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { CE_STORAGE_KEY } from '@/core/storage';
import { setRequireRuntimeOverride } from '@/nimi/runtime';

describe('Compiler Explorer Workbench UI', () => {
  beforeEach(() => {
    window.localStorage.removeItem(CE_STORAGE_KEY);
    setRequireRuntimeOverride(null);
    // Provide empty sibling `<nimi-shell>` in test DOM if absent
    if (!document.querySelector('nimi-shell')) {
      const shell = document.createElement('nimi-shell');
      shell.setAttribute('app-id', 'io.github.nimiplatform.compiler-explorer');
      document.body.prepend(shell);
    }
  });

  it('works 100% locally without Nimi login, mounts zero workspace pills, and live-compiles across ISAs & opt levels', () => {
    render(<App />);

    expect(screen.getByTestId('ce-snippet-count')).toHaveTextContent('5');
    expect(screen.getByTestId('ce-source-editor')).toBeInTheDocument();
    expect(screen.getByTestId('ce-asm-pane')).toBeInTheDocument();
    // Non-intrusive: AI drawer and model pill are NOT mounted until user opens AI Tutor
    expect(screen.queryByTestId('ce-ai-drawer')).not.toBeInTheDocument();
    expect(document.querySelector('nimi-model-pill')).toBeNull();

    // Default Sum 1..N at -O2 shows Gauss O(1) assembly
    expect(screen.getByTestId('ce-asm-pane').textContent).toContain('sum_to:');
    expect(screen.getByTestId('ce-asm-pane').textContent).toContain('imul');

    // Switch to -O0 and verify stack-frame codegen appears
    fireEvent.change(screen.getByTestId('ce-opt-select'), { target: { value: 'O0' } });
    expect(screen.getByTestId('ce-asm-pane').textContent).toContain('push');
    expect(screen.getByTestId('ce-asm-pane').textContent).toContain('rbp');

    // Switch to ARM64 and WebAssembly WAT
    fireEvent.change(screen.getByTestId('ce-arch-select'), { target: { value: 'arm64' } });
    expect(screen.getByTestId('ce-asm-pane').textContent).toContain('ARM64');

    fireEvent.change(screen.getByTestId('ce-arch-select'), { target: { value: 'wasm32' } });
    expect(screen.getByTestId('ce-asm-pane').textContent).toContain('(func $sum_to');
  });

  it('opens on-demand AI Assembly Tutor, analyzes, and loads optimized snippet incrementing ce-snippet-count', async () => {
    const optimizedJson = JSON.stringify({
      title: 'Branchless Mul Shift Fastpath',
      explanation: 'Replaces repeated multiplication with a 1-cycle shift left and addition.',
      bottlenecks: ['Unnecessary stack spills at -O0', '3-cycle imul replaced by 1-cycle shl'],
      predictedInstructionReduction: '-70% instructions',
      recommendedOpt: 'O2',
      optimizedCode: 'int fast_scale(int x, int y) {\n    return (x << 4) + y;\n}',
    });

    setRequireRuntimeOverride(
      vi.fn().mockResolvedValue({
        ok: true,
        scope: {
          signal: new AbortController().signal,
          client: {
            ai: {
              text: {
                streamTurn: vi.fn().mockResolvedValue({
                  cancel: vi.fn(),
                  async *[Symbol.asyncIterator]() {
                    yield { type: 'delta', text: `\`\`\`json\n${optimizedJson}\n\`\`\`` };
                    yield { type: 'completed' };
                  },
                }),
              },
            },
          },
        },
      }),
    );

    render(<App />);
    expect(screen.getByTestId('ce-snippet-count')).toHaveTextContent('5');

    fireEvent.click(screen.getByTestId('ce-open-ai-btn'));
    const drawer = screen.getByTestId('ce-ai-drawer');
    expect(drawer).toBeInTheDocument();
    expect(drawer.querySelector('nimi-model-pill[slot-id="asm_tutor"]')).not.toBeNull();

    // Populate sample focus and trigger analysis
    fireEvent.click(screen.getByTestId('ce-ai-sample-btn'));
    expect((screen.getByTestId('ce-ai-input') as HTMLTextAreaElement).value).toContain(
      'emitted assembly',
    );

    fireEvent.click(screen.getByTestId('ce-ai-generate-btn'));

    const applyBtn = await screen.findByTestId('ce-ai-apply-btn');
    expect(drawer.textContent).toContain('Branchless Mul Shift Fastpath');

    // Click Load Optimized Snippet into Editor
    fireEvent.click(applyBtn);

    await waitFor(() => {
      expect(screen.getByTestId('ce-snippet-count')).toHaveTextContent('6');
    });
    expect((screen.getByTestId('ce-source-editor') as HTMLTextAreaElement).value).toContain(
      'int fast_scale',
    );
    expect(screen.getByTestId('ce-asm-pane').textContent).toContain('fast_scale:');
    expect(screen.getByTestId('ce-asm-pane').textContent).toContain('shl');
  });

  it('surfaces ce-ai-error when AI response cannot be parsed', async () => {
    setRequireRuntimeOverride(
      vi.fn().mockResolvedValue({
        ok: true,
        scope: {
          signal: new AbortController().signal,
          client: {
            ai: {
              text: {
                streamTurn: vi.fn().mockResolvedValue({
                  cancel: vi.fn(),
                  async *[Symbol.asyncIterator]() {
                    yield { type: 'delta', text: 'Unstructured prose without JSON.' };
                    yield { type: 'completed' };
                  },
                }),
              },
            },
          },
        },
      }),
    );

    render(<App />);
    fireEvent.click(screen.getByTestId('ce-open-ai-btn'));
    fireEvent.click(screen.getByTestId('ce-ai-generate-btn'));

    const err = await screen.findByTestId('ce-ai-error');
    expect(err.textContent).toContain('JSON');
  });

  it('retains edited local source code and settings across transient Nimi disconnect (retained: true)', () => {
    render(<App />);
    const editor = screen.getByTestId('ce-source-editor') as HTMLTextAreaElement;
    const customCode = 'int retained_fn(int v) {\n    return v * 16 + 7;\n}\n';
    fireEvent.change(editor, { target: { value: customCode } });
    fireEvent.change(screen.getByTestId('ce-arch-select'), { target: { value: 'arm64' } });

    const shell = document.querySelector('nimi-shell')!;
    shell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: { scope: null, retained: true, reason: 'transient-disconnect' },
      }),
    );

    expect((screen.getByTestId('ce-source-editor') as HTMLTextAreaElement).value).toBe(customCode);
    expect((screen.getByTestId('ce-arch-select') as HTMLSelectElement).value).toBe('arm64');
    expect(screen.getByTestId('ce-asm-pane').textContent).toContain('retained_fn:');
  });
});
