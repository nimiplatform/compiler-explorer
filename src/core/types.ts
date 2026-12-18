export type TargetArch = 'x86_64-intel' | 'x86_64-att' | 'arm64' | 'wasm32';
export type OptLevel = 'O0' | 'O2' | 'O3';
export type SourceLanguage = 'c' | 'cpp' | 'rust';
export type ThemePreference = 'auto' | 'light' | 'dark';
export type WorkbenchView = 'workbench' | 'diff' | 'cfg';

export interface CompilerConfig {
  readonly arch: TargetArch;
  readonly optLevel: OptLevel;
}

export type BinaryOp =
  | '+'
  | '-'
  | '*'
  | '/'
  | '%'
  | '<<'
  | '>>'
  | '&'
  | '|'
  | '^'
  | '=='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | '&&'
  | '||';

export type AssignOp =
  | '='
  | '+='
  | '-='
  | '*='
  | '/='
  | '%='
  | '<<='
  | '>>='
  | '&='
  | '|='
  | '^=';

export type ExprNode =
  | { readonly kind: 'number'; readonly value: number; readonly line: number }
  | { readonly kind: 'ident'; readonly name: string; readonly line: number }
  | {
      readonly kind: 'index';
      readonly array: string;
      readonly index: ExprNode;
      readonly line: number;
    }
  | {
      readonly kind: 'unary';
      readonly op: '-' | '~' | '!' | '++' | '--';
      readonly operand: ExprNode;
      readonly line: number;
    }
  | {
      readonly kind: 'binary';
      readonly op: BinaryOp;
      readonly left: ExprNode;
      readonly right: ExprNode;
      readonly line: number;
    }
  | {
      readonly kind: 'ternary';
      readonly cond: ExprNode;
      readonly thenExpr: ExprNode;
      readonly elseExpr: ExprNode;
      readonly line: number;
    }
  | {
      readonly kind: 'call';
      readonly callee: string;
      readonly args: readonly ExprNode[];
      readonly line: number;
    };

export type AssignTarget =
  | { readonly kind: 'var'; readonly name: string }
  | { readonly kind: 'index'; readonly array: string; readonly index: ExprNode };

export type StatementNode =
  | {
      readonly kind: 'var_decl';
      readonly name: string;
      readonly typeName: string;
      readonly init: ExprNode | null;
      readonly line: number;
    }
  | {
      readonly kind: 'assign';
      readonly target: AssignTarget;
      readonly op: AssignOp;
      readonly value: ExprNode;
      readonly line: number;
    }
  | {
      readonly kind: 'if';
      readonly condition: ExprNode;
      readonly thenBranch: readonly StatementNode[];
      readonly elseBranch: readonly StatementNode[];
      readonly line: number;
    }
  | {
      readonly kind: 'while';
      readonly condition: ExprNode;
      readonly body: readonly StatementNode[];
      readonly line: number;
    }
  | {
      readonly kind: 'for';
      readonly init: StatementNode | null;
      readonly condition: ExprNode | null;
      readonly step: StatementNode | null;
      readonly body: readonly StatementNode[];
      readonly line: number;
    }
  | {
      readonly kind: 'return';
      readonly value: ExprNode | null;
      readonly line: number;
    }
  | { readonly kind: 'expr'; readonly expr: ExprNode; readonly line: number }
  | { readonly kind: 'break'; readonly line: number }
  | { readonly kind: 'continue'; readonly line: number }
  // Optimizer-synthesized IR nodes
  | {
      readonly kind: 'closed_form_sum';
      readonly targetVar: string;
      readonly limitExpr: ExprNode;
      readonly inclusive: boolean;
      readonly line: number;
    }
  | {
      readonly kind: 'popcnt_intrinsic';
      readonly targetVar: string;
      readonly srcExpr: ExprNode;
      readonly line: number;
    }
  | {
      readonly kind: 'cmov_select';
      readonly targetVar: string;
      readonly cond: ExprNode;
      readonly thenExpr: ExprNode;
      readonly elseExpr: ExprNode;
      readonly line: number;
    }
  | {
      readonly kind: 'simd_dot_loop';
      readonly accVar: string;
      readonly leftArr: string;
      readonly rightArr: string;
      readonly lenExpr: ExprNode;
      readonly unrollFactor: number;
      readonly line: number;
    }
  | {
      readonly kind: 'tail_call_loop';
      readonly fnName: string;
      readonly paramNames: readonly string[];
      readonly cond: ExprNode;
      readonly baseReturn: ExprNode;
      readonly nextArgs: readonly ExprNode[];
      readonly line: number;
    }
  | {
      readonly kind: 'unrolled_loop';
      readonly iterVar: string;
      readonly limitExpr: ExprNode;
      readonly inclusive: boolean;
      readonly factor: number;
      readonly body: readonly StatementNode[];
      readonly line: number;
    };

export interface ParamNode {
  readonly name: string;
  readonly typeName: string;
  readonly isPointer: boolean;
  readonly line: number;
}

export interface FunctionNode {
  readonly name: string;
  readonly returnType: string;
  readonly params: readonly ParamNode[];
  readonly body: readonly StatementNode[];
  readonly line: number;
  readonly endLine: number;
}

export interface ProgramNode {
  readonly functions: readonly FunctionNode[];
}

export interface CompileDiagnostic {
  readonly severity: 'error' | 'warning';
  readonly line: number;
  readonly message: string;
}

export interface OptimizationRemark {
  readonly pass: string;
  readonly line: number;
  readonly summary: string;
  readonly impact: 'high' | 'medium' | 'info';
}

export interface AsmLine {
  readonly index: number;
  readonly text: string;
  readonly kind: 'label' | 'instruction' | 'directive' | 'comment' | 'blank';
  readonly mnemonic?: string;
  readonly operands?: string;
  readonly comment?: string;
  readonly sourceLine: number | null;
  readonly colorIndex: number | null;
  readonly blockId?: string;
  readonly bytes?: number;
  readonly optTag?: string;
}

export interface CompileMetrics {
  readonly instructionCount: number;
  readonly totalLines: number;
  readonly stackBytes: number;
  readonly branchCount: number;
  readonly callCount: number;
  readonly basicBlockCount: number;
  readonly estimatedCycles: number;
  readonly codeBytes: number;
}

export interface CfgBlock {
  readonly id: string;
  readonly label: string;
  readonly functionName: string;
  readonly instructions: readonly AsmLine[];
  readonly sourceLines: readonly number[];
  readonly isEntry: boolean;
  readonly isExit: boolean;
  readonly isLoopHeader: boolean;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly layer: number;
}

export interface CfgEdge {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly kind: 'fallthrough' | 'branch-true' | 'branch-false' | 'unconditional' | 'back-edge';
  readonly label?: string;
}

export interface CfgGraph {
  readonly blocks: readonly CfgBlock[];
  readonly edges: readonly CfgEdge[];
  readonly width: number;
  readonly height: number;
}

export interface CompileResult {
  readonly ok: boolean;
  readonly arch: TargetArch;
  readonly optLevel: OptLevel;
  readonly compilerLabel: string;
  readonly flags: string;
  readonly lines: readonly AsmLine[];
  readonly sourceLineToAsm: Readonly<Record<number, readonly number[]>>;
  readonly sourceLineColor: Readonly<Record<number, number>>;
  readonly metrics: CompileMetrics;
  readonly cfg: CfgGraph;
  readonly remarks: readonly OptimizationRemark[];
  readonly diagnostics: readonly CompileDiagnostic[];
  readonly functions: readonly string[];
  readonly asmText: string;
}

export interface CodeSnippet {
  readonly id: string;
  readonly title: string;
  readonly language: SourceLanguage;
  readonly description: string;
  readonly code: string;
  readonly recommendedArch?: TargetArch;
  readonly recommendedOpt?: OptLevel;
  readonly builtin?: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface WorkspaceState {
  readonly snippets: readonly CodeSnippet[];
  readonly activeSnippetId: string;
  readonly arch: TargetArch;
  readonly optLevel: OptLevel;
  readonly diffBaselineOpt: OptLevel;
  readonly diffCompareOpt: OptLevel;
  readonly theme: ThemePreference;
  readonly activeView: WorkbenchView;
  readonly showOpcodes: boolean;
}
