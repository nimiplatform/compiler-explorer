import type {
  AsmLine,
  BinaryOp,
  ExprNode,
  FunctionNode,
  OptLevel,
  ProgramNode,
  StatementNode,
  TargetArch,
} from './types';

export interface CodegenOutput {
  readonly lines: readonly AsmLine[];
  readonly stackBytes: number;
  readonly sourceLineToAsm: Readonly<Record<number, readonly number[]>>;
  readonly sourceLineColor: Readonly<Record<number, number>>;
}

interface RawLine {
  readonly text: string;
  readonly kind: AsmLine['kind'];
  readonly mnemonic?: string;
  readonly operands?: string;
  readonly comment?: string;
  readonly sourceLine: number | null;
  readonly bytes?: number;
  readonly optTag?: string;
}

class AsmBuilder {
  readonly lines: RawLine[] = [];
  private labelCounter = 0;

  nextLabel(prefix = '.L'): string {
    this.labelCounter += 1;
    return `${prefix}${this.labelCounter}`;
  }

  directive(text: string, sourceLine: number | null = null): void {
    this.lines.push({ text, kind: 'directive', sourceLine });
  }

  comment(text: string, sourceLine: number | null = null): void {
    this.lines.push({ text, kind: 'comment', sourceLine });
  }

  blank(): void {
    this.lines.push({ text: '', kind: 'blank', sourceLine: null });
  }

  label(name: string, sourceLine: number | null = null, suffix = ':'): void {
    this.lines.push({ text: `${name}${suffix}`, kind: 'label', sourceLine });
  }

  inst(
    mnemonic: string,
    operands: string,
    sourceLine: number | null,
    opts: { comment?: string; bytes?: number; optTag?: string; indent?: string } = {},
  ): void {
    const indent = opts.indent ?? '        ';
    const body = operands ? `${indent}${mnemonic.padEnd(7)} ${operands}` : `${indent}${mnemonic}`;
    const text = opts.comment ? `${body.padEnd(44)} ${opts.comment}` : body;
    this.lines.push({
      text,
      kind: 'instruction',
      mnemonic,
      operands,
      comment: opts.comment,
      sourceLine,
      bytes: opts.bytes ?? 3,
      optTag: opts.optTag,
    });
  }
}

function hasAnyCalls(stmts: readonly StatementNode[]): boolean {
  const exprHasCall = (e: ExprNode): boolean => {
    switch (e.kind) {
      case 'call':
        return true;
      case 'index':
        return exprHasCall(e.index);
      case 'unary':
        return exprHasCall(e.operand);
      case 'binary':
        return exprHasCall(e.left) || exprHasCall(e.right);
      case 'ternary':
        return exprHasCall(e.cond) || exprHasCall(e.thenExpr) || exprHasCall(e.elseExpr);
      default:
        return false;
    }
  };
  for (const s of stmts) {
    switch (s.kind) {
      case 'var_decl':
        if (s.init && exprHasCall(s.init)) return true;
        break;
      case 'assign':
        if (exprHasCall(s.value)) return true;
        if (s.target.kind === 'index' && exprHasCall(s.target.index)) return true;
        break;
      case 'return':
        if (s.value && exprHasCall(s.value)) return true;
        break;
      case 'expr':
        if (exprHasCall(s.expr)) return true;
        break;
      case 'if':
        if (exprHasCall(s.condition) || hasAnyCalls(s.thenBranch) || hasAnyCalls(s.elseBranch)) {
          return true;
        }
        break;
      case 'while':
        if (exprHasCall(s.condition) || hasAnyCalls(s.body)) return true;
        break;
      case 'for':
        if (
          (s.init && hasAnyCalls([s.init])) ||
          (s.condition && exprHasCall(s.condition)) ||
          (s.step && hasAnyCalls([s.step])) ||
          hasAnyCalls(s.body)
        ) {
          return true;
        }
        break;
      case 'unrolled_loop':
        if (hasAnyCalls(s.body)) return true;
        break;
      default:
        break;
    }
  }
  return false;
}

function collectLocalNames(stmts: readonly StatementNode[], out: Set<string>): void {
  for (const s of stmts) {
    if (s.kind === 'var_decl') out.add(s.name);
    else if (s.kind === 'closed_form_sum') out.add(s.targetVar);
    else if (s.kind === 'popcnt_intrinsic') out.add(s.targetVar);
    else if (s.kind === 'cmov_select') out.add(s.targetVar);
    else if (s.kind === 'simd_dot_loop') out.add(s.accVar);
    else if (s.kind === 'if') {
      collectLocalNames(s.thenBranch, out);
      collectLocalNames(s.elseBranch, out);
    } else if (s.kind === 'while') {
      collectLocalNames(s.body, out);
    } else if (s.kind === 'for') {
      if (s.init) collectLocalNames([s.init], out);
      collectLocalNames(s.body, out);
    } else if (s.kind === 'unrolled_loop') {
      out.add(s.iterVar);
      collectLocalNames(s.body, out);
    }
  }
}

/* ==========================================================================
 *  X86-64 BACKEND (Intel & AT&T Syntax)
 * ========================================================================== */

const X86_ARG_32 = ['edi', 'esi', 'edx', 'ecx', 'r8d', 'r9d'] as const;
const X86_ARG_64 = ['rdi', 'rsi', 'rdx', 'rcx', 'r8', 'r9'] as const;
const X86_POOL_32 = ['ecx', 'edx', 'esi', 'r8d', 'r9d', 'r10d', 'r11d', 'ebx'] as const;

function to64Reg(reg32: string): string {
  const map: Record<string, string> = {
    eax: 'rax',
    ebx: 'rbx',
    ecx: 'rcx',
    edx: 'rdx',
    esi: 'rsi',
    edi: 'rdi',
    ebp: 'rbp',
    esp: 'rsp',
    r8d: 'r8',
    r9d: 'r9',
    r10d: 'r10',
    r11d: 'r11',
  };
  return map[reg32] ?? reg32;
}

function to32Reg(reg64: string): string {
  const map: Record<string, string> = {
    rax: 'eax',
    rbx: 'ebx',
    rcx: 'ecx',
    rdx: 'edx',
    rsi: 'esi',
    rdi: 'edi',
    rbp: 'ebp',
    rsp: 'esp',
    r8: 'r8d',
    r9: 'r9d',
    r10: 'r10d',
    r11: 'r11d',
  };
  return map[reg64] ?? reg64;
}

function is64Reg(reg: string): boolean {
  return ['rax', 'rbx', 'rcx', 'rdx', 'rsi', 'rdi', 'rbp', 'rsp', 'r8', 'r9', 'r10', 'r11'].includes(reg);
}

function invertRelOp(op: BinaryOp): BinaryOp {
  const inv: Partial<Record<BinaryOp, BinaryOp>> = {
    '==': '!=',
    '!=': '==',
    '<': '>=',
    '<=': '>',
    '>': '<=',
    '>=': '<',
  };
  return inv[op] ?? '==';
}

function x86JumpFor(op: BinaryOp): string {
  switch (op) {
    case '==':
      return 'je';
    case '!=':
      return 'jne';
    case '<':
      return 'jl';
    case '<=':
      return 'jle';
    case '>':
      return 'jg';
    case '>=':
      return 'jge';
    default:
      return 'jne';
  }
}

function x86CmovFor(op: BinaryOp): string {
  switch (op) {
    case '==':
      return 'cmove';
    case '!=':
      return 'cmovne';
    case '<':
      return 'cmovl';
    case '<=':
      return 'cmovle';
    case '>':
      return 'cmovg';
    case '>=':
      return 'cmovge';
    default:
      return 'cmovne';
  }
}

function x86SetFor(op: BinaryOp): string {
  switch (op) {
    case '==':
      return 'sete';
    case '!=':
      return 'setne';
    case '<':
      return 'setl';
    case '<=':
      return 'setle';
    case '>':
      return 'setg';
    case '>=':
      return 'setge';
    default:
      return 'setne';
  }
}

class X86Emitter {
  private readonly b = new AsmBuilder();
  private readonly att: boolean;
  private readonly optLevel: OptLevel;
  totalStackBytes = 0;

  constructor(att: boolean, optLevel: OptLevel) {
    this.att = att;
    this.optLevel = optLevel;
  }

  private fmtReg(r: string): string {
    return this.att ? `%${r}` : r;
  }

  private fmtImm(v: number): string {
    return this.att ? `$${v}` : `${v}`;
  }

  private fmtStack(offset: number, size: 4 | 8 = 4): string {
    if (this.att) {
      return `-${offset}(%rbp)`;
    }
    const prefix = size === 8 ? 'QWORD PTR' : 'DWORD PTR';
    return `${prefix} [rbp-${offset}]`;
  }

  private fmtIndexed(base64: string, idx64: string, scale = 4, disp = 0): string {
    if (this.att) {
      const d = disp !== 0 ? `${disp}` : '';
      return `${d}(%${base64},%${idx64},${scale})`;
    }
    const d = disp > 0 ? `+${disp}` : disp < 0 ? `${disp}` : '';
    return `DWORD PTR [${base64}+${idx64}*${scale}${d}]`;
  }

  private emitOp2(
    intelMnem: string,
    dst: string,
    src: string,
    line: number | null,
    opts: { size?: 'l' | 'q'; comment?: string; bytes?: number; optTag?: string } = {},
  ): void {
    const suffix = opts.size ?? (is64Reg(dst) || is64Reg(src) ? 'q' : 'l');
    const mnem = this.att ? `${intelMnem}${suffix}` : intelMnem;
    const ops = this.att ? `${src}, ${dst}` : `${dst}, ${src}`;
    this.b.inst(mnem, ops, line, {
      comment: opts.comment ? (this.att ? `# ${opts.comment}` : `; ${opts.comment}`) : undefined,
      bytes: opts.bytes ?? 3,
      optTag: opts.optTag,
    });
  }

  private emitOp1(
    intelMnem: string,
    op: string,
    line: number | null,
    opts: { size?: 'l' | 'q' | ''; comment?: string; bytes?: number; optTag?: string } = {},
  ): void {
    const suffix = opts.size !== undefined ? opts.size : is64Reg(op) ? 'q' : 'l';
    const mnem = this.att && suffix ? `${intelMnem}${suffix}` : intelMnem;
    this.b.inst(mnem, op, line, {
      comment: opts.comment ? (this.att ? `# ${opts.comment}` : `; ${opts.comment}`) : undefined,
      bytes: opts.bytes ?? 2,
      optTag: opts.optTag,
    });
  }

  private emitZero(reg32: string, line: number | null, comment?: string): void {
    if (this.optLevel === 'O0') {
      this.emitOp2('mov', this.fmtReg(reg32), this.fmtImm(0), line, { size: 'l', comment, bytes: 5 });
    } else {
      this.emitOp2('xor', this.fmtReg(reg32), this.fmtReg(reg32), line, {
        size: 'l',
        comment: comment ?? 'zero idiom',
        bytes: 2,
      });
    }
  }

  emitProgram(program: ProgramNode): { lines: RawLine[]; stackBytes: number } {
    if (this.att) {
      this.b.comment(`# x86-64 gcc 14.2 (AT&T syntax) -${this.optLevel}`);
    } else {
      this.b.comment(`; x86-64 gcc 14.2 (Intel syntax) -${this.optLevel}`);
    }

    for (let i = 0; i < program.functions.length; i += 1) {
      if (i > 0) this.b.blank();
      this.emitFunction(program.functions[i]!);
    }

    return { lines: this.b.lines, stackBytes: this.totalStackBytes };
  }

  private emitFunction(fn: FunctionNode): void {
    this.b.label(fn.name, fn.line);
    const useStack = this.optLevel === 'O0';
    const calls = hasAnyCalls(fn.body);

    const varSlot = new Map<string, { offset: number; size: 4 | 8 }>();
    const varReg = new Map<string, string>();
    const ptrVars = new Set<string>();

    // Track pointer params
    for (const p of fn.params) {
      if (p.isPointer) ptrVars.add(p.name);
    }

    const locals = new Set<string>();
    collectLocalNames(fn.body, locals);

    let frameSize = 0;

    if (useStack) {
      // Allocate stack slots for all params + locals
      let offset = 0;
      for (const p of fn.params) {
        const size: 4 | 8 = p.isPointer ? 8 : 4;
        offset = size === 8 ? Math.ceil((offset + 8) / 8) * 8 : offset + 4;
        varSlot.set(p.name, { offset, size });
      }
      for (const name of locals) {
        if (!varSlot.has(name)) {
          offset += 4;
          varSlot.set(name, { offset, size: 4 });
        }
      }
      frameSize = Math.max(16, Math.ceil(offset / 16) * 16);
      this.totalStackBytes += frameSize;

      this.emitOp1('push', this.fmtReg('rbp'), fn.line, { size: 'q', bytes: 1 });
      this.emitOp2('mov', this.fmtReg('rbp'), this.fmtReg('rsp'), fn.line, { size: 'q', bytes: 3 });
      this.emitOp2('sub', this.fmtReg('rsp'), this.fmtImm(frameSize), fn.line, {
        size: 'q',
        bytes: 4,
        comment: `${frameSize}-byte stack frame`,
      });

      // Spill incoming ABI args to stack
      fn.params.forEach((p, idx) => {
        const slot = varSlot.get(p.name)!;
        const reg = p.isPointer ? (X86_ARG_64[idx] ?? 'rax') : (X86_ARG_32[idx] ?? 'eax');
        this.emitOp2('mov', this.fmtStack(slot.offset, slot.size), this.fmtReg(reg), p.line, {
          size: slot.size === 8 ? 'q' : 'l',
          comment: `spill param '${p.name}'`,
          bytes: 3,
        });
      });
    } else {
      // -O2 / -O3 Register allocation!
      if (calls) {
        frameSize = 16;
        this.totalStackBytes += frameSize;
        this.emitOp1('push', this.fmtReg('rbx'), fn.line, { size: 'q', bytes: 1 });
      }
      const usedRegs = new Set<string>();
      fn.params.forEach((p, idx) => {
        const r = p.isPointer ? (X86_ARG_64[idx] ?? 'rdi') : (X86_ARG_32[idx] ?? 'edi');
        varReg.set(p.name, r);
        usedRegs.add(to32Reg(r));
      });
      for (const name of locals) {
        if (!varReg.has(name)) {
          const free = X86_POOL_32.find((r) => !usedRegs.has(r)) ?? 'r10d';
          varReg.set(name, free);
          usedRegs.add(free);
        }
      }
    }

    const epilogueLabel = this.b.nextLabel('.Lret');
    let usedEpilogue = false;

    const loadVar = (name: string, target32: string, line: number): void => {
      if (useStack) {
        const slot = varSlot.get(name);
        if (slot) {
          const dst = slot.size === 8 ? to64Reg(target32) : target32;
          this.emitOp2('mov', this.fmtReg(dst), this.fmtStack(slot.offset, slot.size), line, {
            size: slot.size === 8 ? 'q' : 'l',
            bytes: 3,
          });
          return;
        }
      } else {
        const r = varReg.get(name);
        if (r) {
          const src32 = is64Reg(r) ? to32Reg(r) : r;
          if (src32 !== target32) {
            this.emitOp2('mov', this.fmtReg(target32), this.fmtReg(src32), line, {
              size: 'l',
              bytes: 2,
            });
          }
          return;
        }
      }
      this.emitZero(target32, line);
    };

    const storeVar = (name: string, src32: string, line: number): void => {
      if (useStack) {
        const slot = varSlot.get(name);
        if (slot) {
          const src = slot.size === 8 ? to64Reg(src32) : src32;
          this.emitOp2('mov', this.fmtStack(slot.offset, slot.size), this.fmtReg(src), line, {
            size: slot.size === 8 ? 'q' : 'l',
            bytes: 3,
          });
        }
      } else {
        const r = varReg.get(name);
        if (r) {
          const dst32 = is64Reg(r) ? to32Reg(r) : r;
          if (dst32 !== src32) {
            this.emitOp2('mov', this.fmtReg(dst32), this.fmtReg(src32), line, {
              size: 'l',
              bytes: 2,
            });
          }
        }
      }
    };

    const getVarReg = (name: string): string | null => {
      if (useStack) return null;
      return varReg.get(name) ?? null;
    };

    const evalExpr = (expr: ExprNode, target32 = 'eax'): void => {
      switch (expr.kind) {
        case 'number':
          if (expr.value === 0) {
            this.emitZero(target32, expr.line);
          } else {
            this.emitOp2('mov', this.fmtReg(target32), this.fmtImm(expr.value), expr.line, {
              size: 'l',
              bytes: 5,
            });
          }
          return;

        case 'ident':
          loadVar(expr.name, target32, expr.line);
          return;

        case 'index': {
          // Load array base into r11 (or use its allocated 64-bit reg directly)
          let base64 = 'r11';
          if (useStack) {
            const slot = varSlot.get(expr.array);
            if (slot) {
              this.emitOp2('mov', this.fmtReg('r11'), this.fmtStack(slot.offset, 8), expr.line, {
                size: 'q',
                bytes: 4,
              });
            }
          } else {
            const allocated = varReg.get(expr.array);
            base64 = allocated ? to64Reg(allocated) : 'rdi';
          }
          const idxReg = target32 === 'r10d' ? 'eax' : 'r10d';
          evalExpr(expr.index, idxReg);
          const idx64 = to64Reg(idxReg);
          if (useStack) {
            this.emitOp2('movsxd', this.fmtReg(idx64), this.fmtReg(idxReg), expr.line, {
              size: 'q',
              bytes: 3,
            });
          }
          this.emitOp2(
            'mov',
            this.fmtReg(target32),
            this.fmtIndexed(base64, idx64, 4),
            expr.line,
            { size: 'l', bytes: 4, comment: `${expr.array}[...]` },
          );
          return;
        }

        case 'unary': {
          evalExpr(expr.operand, target32);
          if (expr.op === '-') {
            this.emitOp1('neg', this.fmtReg(target32), expr.line, { size: 'l', bytes: 2 });
          } else if (expr.op === '~') {
            this.emitOp1('not', this.fmtReg(target32), expr.line, { size: 'l', bytes: 2 });
          } else if (expr.op === '!') {
            this.emitOp2('test', this.fmtReg(target32), this.fmtReg(target32), expr.line, { size: 'l', bytes: 2 });
            this.emitOp1('sete', this.fmtReg('al'), expr.line, { size: '', bytes: 3 });
            this.emitOp2('movzx', this.fmtReg(target32), this.fmtReg('al'), expr.line, { size: 'l', bytes: 3 });
          }
          return;
        }

        case 'binary': {
          // Optimize LEA for `x * 3`, `x * 5`, `x * 9` or `reg + reg` at -O2/-O3
          if (
            this.optLevel !== 'O0' &&
            expr.op === '*' &&
            expr.left.kind === 'ident' &&
            expr.right.kind === 'number' &&
            (expr.right.value === 3 || expr.right.value === 5 || expr.right.value === 9)
          ) {
            const lr = getVarReg(expr.left.name);
            if (lr) {
              const scale = expr.right.value - 1;
              const r64 = to64Reg(lr);
              const addr = this.att ? `(%${r64},%${r64},${scale})` : `[${r64}+${r64}*${scale}]`;
              this.emitOp2('lea', this.fmtReg(target32), addr, expr.line, {
                size: 'l',
                comment: `strength-red *${expr.right.value}`,
                bytes: 3,
                optTag: 'strength-red',
              });
              return;
            }
          }

          if (
            this.optLevel !== 'O0' &&
            expr.op === '+' &&
            expr.left.kind === 'ident' &&
            expr.right.kind === 'ident'
          ) {
            const lr = getVarReg(expr.left.name);
            const rr = getVarReg(expr.right.name);
            if (lr && rr && target32 !== to32Reg(lr) && target32 !== to32Reg(rr)) {
              const l64 = to64Reg(lr);
              const r64 = to64Reg(rr);
              const addr = this.att ? `(%${l64},%${r64})` : `[${l64}+${r64}]`;
              this.emitOp2('lea', this.fmtReg(target32), addr, expr.line, {
                size: 'l',
                comment: '3-op add via lea',
                bytes: 3,
              });
              return;
            }
          }

          evalExpr(expr.left, target32);

          // Immediate right operand fast paths
          if (expr.right.kind === 'number') {
            const imm = expr.right.value;
            if (expr.op === '+') {
              this.emitOp2('add', this.fmtReg(target32), this.fmtImm(imm), expr.line, { size: 'l', bytes: 3 });
              return;
            }
            if (expr.op === '-') {
              this.emitOp2('sub', this.fmtReg(target32), this.fmtImm(imm), expr.line, { size: 'l', bytes: 3 });
              return;
            }
            if (expr.op === '*') {
              const ops = this.att
                ? `${this.fmtImm(imm)}, ${this.fmtReg(target32)}, ${this.fmtReg(target32)}`
                : `${this.fmtReg(target32)}, ${this.fmtReg(target32)}, ${this.fmtImm(imm)}`;
              this.b.inst(this.att ? 'imull' : 'imul', ops, expr.line, { bytes: 3 });
              return;
            }
            if (expr.op === '<<') {
              this.emitOp2('shl', this.fmtReg(target32), this.fmtImm(imm), expr.line, {
                size: 'l',
                bytes: 3,
                optTag: this.optLevel !== 'O0' ? 'strength-red' : undefined,
              });
              return;
            }
            if (expr.op === '>>') {
              this.emitOp2('sar', this.fmtReg(target32), this.fmtImm(imm), expr.line, { size: 'l', bytes: 3 });
              return;
            }
            if (expr.op === '&') {
              this.emitOp2('and', this.fmtReg(target32), this.fmtImm(imm), expr.line, { size: 'l', bytes: 3 });
              return;
            }
            if (expr.op === '|') {
              this.emitOp2('or', this.fmtReg(target32), this.fmtImm(imm), expr.line, { size: 'l', bytes: 3 });
              return;
            }
            if (expr.op === '^') {
              this.emitOp2('xor', this.fmtReg(target32), this.fmtImm(imm), expr.line, { size: 'l', bytes: 3 });
              return;
            }
          }

          // General register-register binary op
          const rhsReg = target32 === 'r11d' ? 'r10d' : 'r11d';
          const directRhs =
            expr.right.kind === 'ident' && !useStack ? getVarReg(expr.right.name) : null;
          const rhs = directRhs ? to32Reg(directRhs) : rhsReg;
          if (!directRhs) {
            // Preserve target32 if complex rhs
            if (expr.right.kind !== 'ident' && expr.right.kind !== 'number') {
              this.emitOp1('push', this.fmtReg(to64Reg(target32)), expr.line, { size: 'q', bytes: 1 });
              evalExpr(expr.right, rhsReg);
              this.emitOp1('pop', this.fmtReg(to64Reg(target32)), expr.line, { size: 'q', bytes: 1 });
            } else {
              evalExpr(expr.right, rhsReg);
            }
          }

          switch (expr.op) {
            case '+':
              this.emitOp2('add', this.fmtReg(target32), this.fmtReg(rhs), expr.line, { size: 'l', bytes: 2 });
              break;
            case '-':
              this.emitOp2('sub', this.fmtReg(target32), this.fmtReg(rhs), expr.line, { size: 'l', bytes: 2 });
              break;
            case '*':
              this.emitOp2('imul', this.fmtReg(target32), this.fmtReg(rhs), expr.line, { size: 'l', bytes: 3 });
              break;
            case '/':
            case '%':
              if (target32 !== 'eax') {
                this.emitOp2('mov', this.fmtReg('eax'), this.fmtReg(target32), expr.line, { size: 'l', bytes: 2 });
              }
              this.b.inst(this.att ? 'cltd' : 'cdq', '', expr.line, { bytes: 1 });
              this.emitOp1('idiv', this.fmtReg(rhs), expr.line, { size: 'l', bytes: 2 });
              if (expr.op === '%' && target32 !== 'edx') {
                this.emitOp2('mov', this.fmtReg(target32), this.fmtReg('edx'), expr.line, { size: 'l', bytes: 2 });
              } else if (expr.op === '/' && target32 !== 'eax') {
                this.emitOp2('mov', this.fmtReg(target32), this.fmtReg('eax'), expr.line, { size: 'l', bytes: 2 });
              }
              break;
            case '&':
              this.emitOp2('and', this.fmtReg(target32), this.fmtReg(rhs), expr.line, { size: 'l', bytes: 2 });
              break;
            case '|':
              this.emitOp2('or', this.fmtReg(target32), this.fmtReg(rhs), expr.line, { size: 'l', bytes: 2 });
              break;
            case '^':
              this.emitOp2('xor', this.fmtReg(target32), this.fmtReg(rhs), expr.line, { size: 'l', bytes: 2 });
              break;
            case '<<':
              if (rhs !== 'ecx') {
                this.emitOp2('mov', this.fmtReg('ecx'), this.fmtReg(rhs), expr.line, { size: 'l', bytes: 2 });
              }
              this.emitOp2('shl', this.fmtReg(target32), this.fmtReg('cl'), expr.line, { size: 'l', bytes: 2 });
              break;
            case '>>':
              if (rhs !== 'ecx') {
                this.emitOp2('mov', this.fmtReg('ecx'), this.fmtReg(rhs), expr.line, { size: 'l', bytes: 2 });
              }
              this.emitOp2('sar', this.fmtReg(target32), this.fmtReg('cl'), expr.line, { size: 'l', bytes: 2 });
              break;
            case '==':
            case '!=':
            case '<':
            case '<=':
            case '>':
            case '>=':
              this.emitOp2('cmp', this.fmtReg(target32), this.fmtReg(rhs), expr.line, { size: 'l', bytes: 2 });
              this.emitOp1(x86SetFor(expr.op), this.fmtReg('al'), expr.line, { size: '', bytes: 3 });
              this.emitOp2('movzx', this.fmtReg(target32), this.fmtReg('al'), expr.line, { size: 'l', bytes: 3 });
              break;
            case '&&':
              this.emitOp2('and', this.fmtReg(target32), this.fmtReg(rhs), expr.line, { size: 'l', bytes: 2 });
              break;
            case '||':
              this.emitOp2('or', this.fmtReg(target32), this.fmtReg(rhs), expr.line, { size: 'l', bytes: 2 });
              break;
          }
          return;
        }

        case 'ternary': {
          const altReg = target32 === 'r11d' ? 'r10d' : 'r11d';
          evalExpr(expr.elseExpr, target32);
          evalExpr(expr.thenExpr, altReg);
          const cc = emitCompare(expr.cond);
          this.emitOp2(x86CmovFor(cc), this.fmtReg(target32), this.fmtReg(altReg), expr.line, {
            size: 'l',
            comment: 'branchless select',
            bytes: 3,
            optTag: 'branchless',
          });
          return;
        }

        case 'call': {
          // Evaluate args into ABI regs
          for (let i = expr.args.length - 1; i >= 0; i -= 1) {
            const argReg = X86_ARG_32[i] ?? 'eax';
            evalExpr(expr.args[i]!, argReg);
          }
          this.b.inst('call', expr.callee, expr.line, { bytes: 5 });
          if (target32 !== 'eax') {
            this.emitOp2('mov', this.fmtReg(target32), this.fmtReg('eax'), expr.line, { size: 'l', bytes: 2 });
          }
          return;
        }
      }
    };

    const emitCompare = (cond: ExprNode): BinaryOp => {
      if (
        cond.kind === 'binary' &&
        (cond.op === '==' ||
          cond.op === '!=' ||
          cond.op === '<' ||
          cond.op === '<=' ||
          cond.op === '>' ||
          cond.op === '>=')
      ) {
        const directLeft = cond.left.kind === 'ident' && !useStack ? getVarReg(cond.left.name) : null;
        const leftReg = directLeft ? to32Reg(directLeft) : 'eax';
        if (!directLeft) evalExpr(cond.left, 'eax');

        if (cond.right.kind === 'number') {
          if (cond.right.value === 0 && (cond.op === '==' || cond.op === '!=' || cond.op === '<=' || cond.op === '>')) {
            this.emitOp2('test', this.fmtReg(leftReg), this.fmtReg(leftReg), cond.line, {
              size: 'l',
              bytes: 2,
            });
          } else {
            this.emitOp2('cmp', this.fmtReg(leftReg), this.fmtImm(cond.right.value), cond.line, {
              size: 'l',
              bytes: 3,
            });
          }
          return cond.op;
        }

        const directRight = cond.right.kind === 'ident' && !useStack ? getVarReg(cond.right.name) : null;
        const rightReg = directRight ? to32Reg(directRight) : 'r11d';
        if (!directRight) evalExpr(cond.right, rightReg);
        this.emitOp2('cmp', this.fmtReg(leftReg), this.fmtReg(rightReg), cond.line, {
          size: 'l',
          bytes: 2,
        });
        return cond.op;
      }

      const direct = cond.kind === 'ident' && !useStack ? getVarReg(cond.name) : null;
      const reg = direct ? to32Reg(direct) : 'eax';
      if (!direct) evalExpr(cond, 'eax');
      this.emitOp2('test', this.fmtReg(reg), this.fmtReg(reg), cond.line, { size: 'l', bytes: 2 });
      return '!=';
    };

    const emitStmts = (stmts: readonly StatementNode[], breakLabel?: string, contLabel?: string): void => {
      for (const stmt of stmts) {
        switch (stmt.kind) {
          case 'var_decl': {
            if (stmt.init) {
              const directDst = getVarReg(stmt.name);
              if (directDst && !is64Reg(directDst)) {
                evalExpr(stmt.init, directDst);
              } else {
                evalExpr(stmt.init, 'eax');
                storeVar(stmt.name, 'eax', stmt.line);
              }
            }
            break;
          }

          case 'assign': {
            if (stmt.target.kind === 'var') {
              const vname = stmt.target.name;
              const directReg = getVarReg(vname);
              if (stmt.op === '=') {
                if (directReg && !is64Reg(directReg)) {
                  evalExpr(stmt.value, directReg);
                } else {
                  evalExpr(stmt.value, 'eax');
                  storeVar(vname, 'eax', stmt.line);
                }
              } else {
                const binOp = stmt.op.slice(0, -1) as BinaryOp;
                const synthetic: ExprNode = {
                  kind: 'binary',
                  op: binOp,
                  left: { kind: 'ident', name: vname, line: stmt.line },
                  right: stmt.value,
                  line: stmt.line,
                };
                if (directReg && !is64Reg(directReg)) {
                  evalExpr(synthetic, directReg);
                } else {
                  evalExpr(synthetic, 'eax');
                  storeVar(vname, 'eax', stmt.line);
                }
              }
            } else {
              // Array store: arr[idx] = val
              evalExpr(stmt.value, 'eax');
              evalExpr(stmt.target.index, 'r10d');
              const base64 = !useStack && varReg.get(stmt.target.array)
                ? to64Reg(varReg.get(stmt.target.array)!)
                : 'r11';
              if (useStack) {
                const slot = varSlot.get(stmt.target.array);
                if (slot) {
                  this.emitOp2('mov', this.fmtReg('r11'), this.fmtStack(slot.offset, 8), stmt.line, { size: 'q', bytes: 4 });
                }
              }
              this.emitOp2(
                'mov',
                this.fmtIndexed(base64, 'r10', 4),
                this.fmtReg('eax'),
                stmt.line,
                { size: 'l', bytes: 4 },
              );
            }
            break;
          }

          case 'return': {
            if (stmt.value) {
              evalExpr(stmt.value, 'eax');
            }
            if (useStack || calls) {
              usedEpilogue = true;
              this.b.inst('jmp', epilogueLabel, stmt.line, { bytes: 2 });
            } else {
              this.b.inst('ret', '', stmt.line, { bytes: 1 });
            }
            break;
          }

          case 'break':
            if (breakLabel) this.b.inst('jmp', breakLabel, stmt.line, { bytes: 2 });
            break;

          case 'continue':
            if (contLabel) this.b.inst('jmp', contLabel, stmt.line, { bytes: 2 });
            break;

          case 'expr':
            evalExpr(stmt.expr, 'eax');
            break;

          case 'if': {
            const elseLabel = this.b.nextLabel('.Lelse');
            const endLabel = this.b.nextLabel('.Lend');
            const cc = emitCompare(stmt.condition);
            const jumpFalse = x86JumpFor(invertRelOp(cc));
            this.b.inst(jumpFalse, stmt.elseBranch.length > 0 ? elseLabel : endLabel, stmt.line, { bytes: 2 });
            emitStmts(stmt.thenBranch, breakLabel, contLabel);
            if (stmt.elseBranch.length > 0) {
              this.b.inst('jmp', endLabel, stmt.line, { bytes: 2 });
              this.b.label(elseLabel, stmt.line);
              emitStmts(stmt.elseBranch, breakLabel, contLabel);
            }
            this.b.label(endLabel, stmt.line);
            break;
          }

          case 'while': {
            const condLabel = this.b.nextLabel('.Lloop');
            const endLabel = this.b.nextLabel('.Ldone');
            this.b.label(condLabel, stmt.line);
            const cc = emitCompare(stmt.condition);
            this.b.inst(x86JumpFor(invertRelOp(cc)), endLabel, stmt.line, { bytes: 2 });
            emitStmts(stmt.body, endLabel, condLabel);
            this.b.inst('jmp', condLabel, stmt.line, { bytes: 2 });
            this.b.label(endLabel, stmt.line);
            break;
          }

          case 'for': {
            if (stmt.init) emitStmts([stmt.init], breakLabel, contLabel);
            const loopLabel = this.b.nextLabel('.Lfor');
            const stepLabel = this.b.nextLabel('.Lstep');
            const endLabel = this.b.nextLabel('.Lend');
            this.b.label(loopLabel, stmt.line);
            if (stmt.condition) {
              const cc = emitCompare(stmt.condition);
              this.b.inst(x86JumpFor(invertRelOp(cc)), endLabel, stmt.line, { bytes: 2 });
            }
            emitStmts(stmt.body, endLabel, stepLabel);
            if (stmt.step) {
              this.b.label(stepLabel, stmt.step.line);
              emitStmts([stmt.step], endLabel, loopLabel);
            }
            this.b.inst('jmp', loopLabel, stmt.line, { bytes: 2 });
            this.b.label(endLabel, stmt.line);
            break;
          }

          case 'closed_form_sum': {
            // Gauss O(1) closed-form: n <= 0 ? 0 : n * (n +/- 1) / 2
            const dst = getVarReg(stmt.targetVar) ?? 'eax';
            const zeroLabel = this.b.nextLabel('.Lzero');
            const doneLabel = this.b.nextLabel('.Lsum');
            const directLimit =
              stmt.limitExpr.kind === 'ident' ? getVarReg(stmt.limitExpr.name) : null;
            const nReg = directLimit ? to32Reg(directLimit) : 'edi';
            if (!directLimit) evalExpr(stmt.limitExpr, nReg);

            this.emitOp2('test', this.fmtReg(nReg), this.fmtReg(nReg), stmt.line, {
              size: 'l',
              bytes: 2,
              comment: 'O(1) Gauss guard (n <= 0)',
              optTag: 'gauss-o1',
            });
            this.b.inst('jle', zeroLabel, stmt.line, { bytes: 2 });
            const n64 = to64Reg(nReg);
            const delta = stmt.inclusive ? '+1' : '-1';
            const leaAddr = this.att ? `${delta}(%${n64})` : `[${n64}${delta}]`;
            this.emitOp2('lea', this.fmtReg('r10d'), leaAddr, stmt.line, {
              size: 'l',
              comment: stmt.inclusive ? 'n + 1' : 'n - 1',
              bytes: 3,
              optTag: 'gauss-o1',
            });
            this.emitOp2('mov', this.fmtReg(dst), this.fmtReg(nReg), stmt.line, { size: 'l', bytes: 2 });
            this.emitOp2('imul', this.fmtReg(dst), this.fmtReg('r10d'), stmt.line, {
              size: 'l',
              comment: stmt.inclusive ? 'n * (n + 1)' : 'n * (n - 1)',
              bytes: 3,
              optTag: 'gauss-o1',
            });
            this.emitOp2('sar', this.fmtReg(dst), this.fmtImm(1), stmt.line, {
              size: 'l',
              comment: 'divide by 2 (closed form)',
              bytes: 2,
              optTag: 'gauss-o1',
            });
            this.b.inst('jmp', doneLabel, stmt.line, { bytes: 2 });
            this.b.label(zeroLabel, stmt.line);
            this.emitZero(dst, stmt.line);
            this.b.label(doneLabel, stmt.line);
            break;
          }

          case 'popcnt_intrinsic': {
            const dst = getVarReg(stmt.targetVar) ?? 'eax';
            const directSrc = stmt.srcExpr.kind === 'ident' ? getVarReg(stmt.srcExpr.name) : null;
            const src = directSrc ? to32Reg(directSrc) : 'edi';
            if (!directSrc) evalExpr(stmt.srcExpr, src);
            this.emitOp2('popcnt', this.fmtReg(dst), this.fmtReg(src), stmt.line, {
              size: 'l',
              comment: 'hardware popcount intrinsic',
              bytes: 4,
              optTag: 'popcnt',
            });
            break;
          }

          case 'cmov_select': {
            const dst = getVarReg(stmt.targetVar) ?? 'eax';
            const thenIsSelf = stmt.thenExpr.kind === 'ident' && stmt.thenExpr.name === stmt.targetVar;
            const elseIsSelf = stmt.elseExpr.kind === 'ident' && stmt.elseExpr.name === stmt.targetVar;
            const cc = emitCompare(stmt.cond);
            if (elseIsSelf) {
              evalExpr(stmt.thenExpr, 'r10d');
              this.emitOp2(x86CmovFor(cc), this.fmtReg(dst), this.fmtReg('r10d'), stmt.line, {
                size: 'l',
                comment: `branchless ${stmt.targetVar} update`,
                bytes: 3,
                optTag: 'branchless',
              });
            } else if (thenIsSelf) {
              evalExpr(stmt.elseExpr, 'r10d');
              this.emitOp2(x86CmovFor(invertRelOp(cc)), this.fmtReg(dst), this.fmtReg('r10d'), stmt.line, {
                size: 'l',
                comment: `branchless ${stmt.targetVar} update`,
                bytes: 3,
                optTag: 'branchless',
              });
            } else {
              evalExpr(stmt.elseExpr, dst);
              evalExpr(stmt.thenExpr, 'r10d');
              this.emitOp2(x86CmovFor(cc), this.fmtReg(dst), this.fmtReg('r10d'), stmt.line, {
                size: 'l',
                comment: `branchless select -> ${stmt.targetVar}`,
                bytes: 3,
                optTag: 'branchless',
              });
            }
            break;
          }

          case 'simd_dot_loop': {
            const acc = getVarReg(stmt.accVar) ?? 'eax';
            const aPtr = to64Reg(varReg.get(stmt.leftArr) ?? 'rdi');
            const bPtr = to64Reg(varReg.get(stmt.rightArr) ?? 'rsi');
            const nReg =
              stmt.lenExpr.kind === 'ident' && varReg.get(stmt.lenExpr.name)
                ? to32Reg(varReg.get(stmt.lenExpr.name)!)
                : 'edx';
            if (stmt.lenExpr.kind !== 'ident') evalExpr(stmt.lenExpr, nReg);

            const vecLoop = this.b.nextLabel('.Lvec');
            const tailCheck = this.b.nextLabel('.Ltail');
            const scalarLoop = this.b.nextLabel('.Lscalar');
            const done = this.b.nextLabel('.Ldone');

            this.b.inst('pxor', this.att ? '%xmm0, %xmm0' : 'xmm0, xmm0', stmt.line, {
              comment: this.att ? '# 4x i32 SIMD accumulator' : '; 4x i32 SIMD accumulator',
              bytes: 4,
              optTag: 'simd-4x',
            });
            this.emitZero('ecx', stmt.line, 'vector index i = 0');
            this.emitOp2('mov', this.fmtReg('r8d'), this.fmtReg(nReg), stmt.line, { size: 'l', bytes: 2 });
            this.emitOp2('and', this.fmtReg('r8d'), this.fmtImm(-4), stmt.line, {
              size: 'l',
              comment: 'n & ~3 (4-lane SIMD bound)',
              bytes: 3,
              optTag: 'simd-4x',
            });
            this.b.inst('je', tailCheck, stmt.line, { bytes: 2 });

            this.b.label(vecLoop, stmt.line);
            const aMem = this.att ? `(%${aPtr},%rcx,4)` : `XMMWORD PTR [${aPtr}+rcx*4]`;
            const bMem = this.att ? `(%${bPtr},%rcx,4)` : `XMMWORD PTR [${bPtr}+rcx*4]`;
            this.b.inst('movdqu', this.att ? `${aMem}, %xmm1` : `xmm1, ${aMem}`, stmt.line, {
              bytes: 5,
              optTag: 'simd-4x',
            });
            this.b.inst('movdqu', this.att ? `${bMem}, %xmm2` : `xmm2, ${bMem}`, stmt.line, {
              bytes: 5,
              optTag: 'simd-4x',
            });
            this.b.inst('pmulld', this.att ? '%xmm2, %xmm1' : 'xmm1, xmm2', stmt.line, {
              comment: this.att ? '# 4 parallel i32 multiplies' : '; 4 parallel i32 multiplies',
              bytes: 5,
              optTag: 'simd-4x',
            });
            this.b.inst('paddd', this.att ? '%xmm1, %xmm0' : 'xmm0, xmm1', stmt.line, {
              comment: this.att ? '# accumulate 4 lanes' : '; accumulate 4 lanes',
              bytes: 4,
              optTag: 'simd-4x',
            });
            this.emitOp2('add', this.fmtReg('rcx'), this.fmtImm(4), stmt.line, { size: 'q', bytes: 4 });
            this.emitOp2('cmp', this.fmtReg('ecx'), this.fmtReg('r8d'), stmt.line, { size: 'l', bytes: 2 });
            this.b.inst('jl', vecLoop, stmt.line, { bytes: 2 });

            // Horizontal SIMD reduction
            this.b.inst('pshufd', this.att ? '$78, %xmm0, %xmm1' : 'xmm1, xmm0, 78', stmt.line, {
              comment: this.att ? '# horizontal reduce [2,3,0,1]' : '; horizontal reduce [2,3,0,1]',
              bytes: 5,
              optTag: 'simd-4x',
            });
            this.b.inst('paddd', this.att ? '%xmm1, %xmm0' : 'xmm0, xmm1', stmt.line, { bytes: 4 });
            this.b.inst('pshufd', this.att ? '$229, %xmm0, %xmm1' : 'xmm1, xmm0, 229', stmt.line, { bytes: 5 });
            this.b.inst('paddd', this.att ? '%xmm1, %xmm0' : 'xmm0, xmm1', stmt.line, { bytes: 4 });
            this.b.inst('movd', this.att ? `%xmm0, ${this.fmtReg(acc)}` : `${this.fmtReg(acc)}, xmm0`, stmt.line, {
              bytes: 4,
            });

            // Scalar cleanup tail
            this.b.label(tailCheck, stmt.line);
            this.emitOp2('cmp', this.fmtReg('ecx'), this.fmtReg(nReg), stmt.line, { size: 'l', bytes: 2 });
            this.b.inst('jge', done, stmt.line, { bytes: 2 });
            this.b.label(scalarLoop, stmt.line);
            this.emitOp2('mov', this.fmtReg('r10d'), this.fmtIndexed(aPtr, 'rcx', 4), stmt.line, { size: 'l', bytes: 4 });
            this.emitOp2('imul', this.fmtReg('r10d'), this.fmtIndexed(bPtr, 'rcx', 4), stmt.line, { size: 'l', bytes: 5 });
            this.emitOp2('add', this.fmtReg(acc), this.fmtReg('r10d'), stmt.line, { size: 'l', bytes: 3 });
            this.emitOp2('add', this.fmtReg('rcx'), this.fmtImm(1), stmt.line, { size: 'q', bytes: 4 });
            this.emitOp2('cmp', this.fmtReg('ecx'), this.fmtReg(nReg), stmt.line, { size: 'l', bytes: 2 });
            this.b.inst('jl', scalarLoop, stmt.line, { bytes: 2 });
            this.b.label(done, stmt.line);
            break;
          }

          case 'tail_call_loop': {
            const loopLabel = this.b.nextLabel('.Ltco');
            const doneLabel = this.b.nextLabel('.Lret');
            this.b.label(loopLabel, stmt.line);
            const cc = emitCompare(stmt.cond);
            this.b.inst(x86JumpFor(cc), doneLabel, stmt.line, { bytes: 2 });

            // Compute next arguments into scratch regs, then rotate into param regs
            const tmpRegs = ['r8d', 'r9d', 'r10d', 'r11d', 'ecx'];
            stmt.nextArgs.forEach((argExpr, i) => {
              evalExpr(argExpr, tmpRegs[i] ?? 'r10d');
            });
            stmt.paramNames.forEach((pname, i) => {
              const preg = varReg.get(pname) ?? X86_ARG_32[i] ?? 'edi';
              const treg = tmpRegs[i] ?? 'r10d';
              if (to32Reg(preg) !== treg) {
                this.emitOp2('mov', this.fmtReg(to32Reg(preg)), this.fmtReg(treg), stmt.line, {
                  size: 'l',
                  bytes: 2,
                  optTag: 'tco',
                });
              }
            });
            this.b.inst('jmp', loopLabel, stmt.line, {
              comment: this.att ? '# tail-call loop (0 stack growth)' : '; tail-call loop (0 stack growth)',
              bytes: 2,
              optTag: 'tco',
            });
            this.b.label(doneLabel, stmt.line);
            evalExpr(stmt.baseReturn, 'eax');
            this.b.inst('ret', '', stmt.line, { bytes: 1 });
            break;
          }

          case 'unrolled_loop': {
            const iterReg = getVarReg(stmt.iterVar) ?? 'ecx';
            const loopLabel = this.b.nextLabel('.Lunroll');
            const endLabel = this.b.nextLabel('.Ldone');
            this.emitZero(iterReg, stmt.line);
            this.b.label(loopLabel, stmt.line);
            const limitReg =
              stmt.limitExpr.kind === 'ident' && getVarReg(stmt.limitExpr.name)
                ? to32Reg(getVarReg(stmt.limitExpr.name)!)
                : 'r9d';
            if (stmt.limitExpr.kind !== 'ident') evalExpr(stmt.limitExpr, limitReg);
            this.emitOp2('cmp', this.fmtReg(iterReg), this.fmtReg(limitReg), stmt.line, { size: 'l', bytes: 2 });
            this.b.inst(stmt.inclusive ? 'jg' : 'jge', endLabel, stmt.line, { bytes: 2 });
            // Unrolled iteration 1
            emitStmts(stmt.body, endLabel, loopLabel);
            this.emitOp2('add', this.fmtReg(iterReg), this.fmtImm(1), stmt.line, {
              size: 'l',
              bytes: 3,
              comment: 'unroll lane 0',
              optTag: 'loop-unroll',
            });
            this.emitOp2('cmp', this.fmtReg(iterReg), this.fmtReg(limitReg), stmt.line, { size: 'l', bytes: 2 });
            this.b.inst(stmt.inclusive ? 'jg' : 'jge', endLabel, stmt.line, { bytes: 2 });
            // Unrolled iteration 2
            emitStmts(stmt.body, endLabel, loopLabel);
            this.emitOp2('add', this.fmtReg(iterReg), this.fmtImm(1), stmt.line, {
              size: 'l',
              bytes: 3,
              comment: 'unroll lane 1',
              optTag: 'loop-unroll',
            });
            this.b.inst('jmp', loopLabel, stmt.line, { bytes: 2 });
            this.b.label(endLabel, stmt.line);
            break;
          }
        }
      }
    };

    emitStmts(fn.body);

    const lastLine = this.b.lines[this.b.lines.length - 1];
    if (useStack) {
      if (usedEpilogue) this.b.label(epilogueLabel, fn.endLine);
      this.b.inst('leave', '', fn.endLine, { bytes: 1 });
      this.b.inst('ret', '', fn.endLine, { bytes: 1 });
    } else if (calls) {
      if (usedEpilogue) this.b.label(epilogueLabel, fn.endLine);
      this.emitOp1('pop', this.fmtReg('rbx'), fn.endLine, { size: 'q', bytes: 1 });
      this.b.inst('ret', '', fn.endLine, { bytes: 1 });
    } else if (lastLine?.mnemonic !== 'ret') {
      this.b.inst('ret', '', fn.endLine, { bytes: 1 });
    }
  }
}

/* ==========================================================================
 *  ARM64 (AArch64) BACKEND
 * ========================================================================== */

const ARM_ARG_W = ['w0', 'w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7'] as const;
const ARM_ARG_X = ['x0', 'x1', 'x2', 'x3', 'x4', 'x5', 'x6', 'x7'] as const;
const ARM_POOL_W = ['w8', 'w9', 'w10', 'w11', 'w12', 'w13', 'w14', 'w15'] as const;

function armCondFor(op: BinaryOp): string {
  switch (op) {
    case '==':
      return 'eq';
    case '!=':
      return 'ne';
    case '<':
      return 'lt';
    case '<=':
      return 'le';
    case '>':
      return 'gt';
    case '>=':
      return 'ge';
    default:
      return 'ne';
  }
}

function armToX(reg: string): string {
  return reg.startsWith('w') ? `x${reg.slice(1)}` : reg;
}

function armToW(reg: string): string {
  return reg.startsWith('x') ? `w${reg.slice(1)}` : reg;
}

class Arm64Emitter {
  private readonly b = new AsmBuilder();
  private readonly optLevel: OptLevel;
  totalStackBytes = 0;

  constructor(optLevel: OptLevel) {
    this.optLevel = optLevel;
  }

  emitProgram(program: ProgramNode): { lines: RawLine[]; stackBytes: number } {
    this.b.comment(`// ARM64 clang 19.1 (AArch64) -${this.optLevel}`);
    for (let i = 0; i < program.functions.length; i += 1) {
      if (i > 0) this.b.blank();
      this.emitFunction(program.functions[i]!);
    }
    return { lines: this.b.lines, stackBytes: this.totalStackBytes };
  }

  private emitFunction(fn: FunctionNode): void {
    this.b.label(fn.name, fn.line);
    const useStack = this.optLevel === 'O0';
    const calls = hasAnyCalls(fn.body);

    const varSlot = new Map<string, { offset: number; size: 4 | 8 }>();
    const varReg = new Map<string, string>();
    const locals = new Set<string>();
    collectLocalNames(fn.body, locals);

    let frameSize = 0;

    if (useStack) {
      let offset = calls ? 16 : 0;
      for (const p of fn.params) {
        const size: 4 | 8 = p.isPointer ? 8 : 4;
        if (size === 8) offset = Math.ceil(offset / 8) * 8;
        varSlot.set(p.name, { offset, size });
        offset += size;
      }
      for (const name of locals) {
        if (!varSlot.has(name)) {
          varSlot.set(name, { offset, size: 4 });
          offset += 4;
        }
      }
      frameSize = Math.max(16, Math.ceil((offset + 8) / 16) * 16);
      this.totalStackBytes += frameSize;

      if (calls) {
        this.b.inst('stp', `x29, x30, [sp, #-${frameSize}]!`, fn.line, { bytes: 4 });
        this.b.inst('mov', 'x29, sp', fn.line, { bytes: 4 });
      } else {
        this.b.inst('sub', `sp, sp, #${frameSize}`, fn.line, {
          bytes: 4,
          comment: `// ${frameSize}-byte frame`,
        });
      }

      fn.params.forEach((p, idx) => {
        const slot = varSlot.get(p.name)!;
        const reg = p.isPointer ? (ARM_ARG_X[idx] ?? 'x0') : (ARM_ARG_W[idx] ?? 'w0');
        this.b.inst('str', `${reg}, [sp, #${slot.offset}]`, p.line, {
          bytes: 4,
          comment: `// spill '${p.name}'`,
        });
      });
    } else {
      if (calls) {
        frameSize = 16;
        this.totalStackBytes += frameSize;
        this.b.inst('stp', 'x29, x30, [sp, #-16]!', fn.line, { bytes: 4 });
      }
      const used = new Set<string>();
      fn.params.forEach((p, idx) => {
        const reg = p.isPointer ? (ARM_ARG_X[idx] ?? 'x0') : (ARM_ARG_W[idx] ?? 'w0');
        varReg.set(p.name, reg);
        used.add(armToW(reg));
      });
      for (const name of locals) {
        if (!varReg.has(name)) {
          const free = ARM_POOL_W.find((r) => !used.has(r)) ?? 'w14';
          varReg.set(name, free);
          used.add(free);
        }
      }
    }

    const epilogueLabel = this.b.nextLabel('.Lret');
    let usedEpilogue = false;

    const loadVar = (name: string, dstW: string, line: number): void => {
      if (useStack) {
        const slot = varSlot.get(name);
        if (slot) {
          const reg = slot.size === 8 ? armToX(dstW) : dstW;
          this.b.inst('ldr', `${reg}, [sp, #${slot.offset}]`, line, { bytes: 4 });
          return;
        }
      } else {
        const r = varReg.get(name);
        if (r) {
          const rw = armToW(r);
          if (rw !== dstW) this.b.inst('mov', `${dstW}, ${rw}`, line, { bytes: 4 });
          return;
        }
      }
      this.b.inst('mov', `${dstW}, wzr`, line, { bytes: 4 });
    };

    const storeVar = (name: string, srcW: string, line: number): void => {
      if (useStack) {
        const slot = varSlot.get(name);
        if (slot) {
          const reg = slot.size === 8 ? armToX(srcW) : srcW;
          this.b.inst('str', `${reg}, [sp, #${slot.offset}]`, line, { bytes: 4 });
        }
      } else {
        const r = varReg.get(name);
        if (r && armToW(r) !== srcW) {
          this.b.inst('mov', `${armToW(r)}, ${srcW}`, line, { bytes: 4 });
        }
      }
    };

    const evalExpr = (expr: ExprNode, dstW = 'w0'): void => {
      switch (expr.kind) {
        case 'number':
          if (expr.value === 0) {
            this.b.inst('mov', `${dstW}, wzr`, expr.line, { bytes: 4 });
          } else {
            this.b.inst('mov', `${dstW}, #${expr.value}`, expr.line, { bytes: 4 });
          }
          return;
        case 'ident':
          loadVar(expr.name, dstW, expr.line);
          return;
        case 'index': {
          let baseX = 'x16';
          if (useStack) {
            const slot = varSlot.get(expr.array);
            if (slot) this.b.inst('ldr', `x16, [sp, #${slot.offset}]`, expr.line, { bytes: 4 });
          } else {
            baseX = armToX(varReg.get(expr.array) ?? 'x0');
          }
          const idxW = dstW === 'w17' ? 'w15' : 'w17';
          evalExpr(expr.index, idxW);
          this.b.inst('ldr', `${dstW}, [${baseX}, ${idxW}, sxtw #2]`, expr.line, {
            bytes: 4,
            comment: `// ${expr.array}[...]`,
          });
          return;
        }
        case 'unary':
          evalExpr(expr.operand, dstW);
          if (expr.op === '-') this.b.inst('neg', `${dstW}, ${dstW}`, expr.line, { bytes: 4 });
          else if (expr.op === '~') this.b.inst('mvn', `${dstW}, ${dstW}`, expr.line, { bytes: 4 });
          else if (expr.op === '!') {
            this.b.inst('cmp', `${dstW}, #0`, expr.line, { bytes: 4 });
            this.b.inst('cset', `${dstW}, eq`, expr.line, { bytes: 4 });
          }
          return;
        case 'binary': {
          // Detect fused multiply-add: `a + (b * c)` at -O2/-O3 -> `madd`
          if (
            this.optLevel !== 'O0' &&
            expr.op === '+' &&
            expr.right.kind === 'binary' &&
            expr.right.op === '*'
          ) {
            evalExpr(expr.left, dstW);
            evalExpr(expr.right.left, 'w15');
            evalExpr(expr.right.right, 'w16');
            this.b.inst('madd', `${dstW}, w15, w16, ${dstW}`, expr.line, {
              bytes: 4,
              comment: '// fused multiply-add',
              optTag: 'madd',
            });
            return;
          }

          const directL = !useStack && expr.left.kind === 'ident' ? varReg.get(expr.left.name) : null;
          const lhsW = directL ? armToW(directL) : dstW;
          if (!directL) evalExpr(expr.left, dstW);

          if (expr.right.kind === 'number') {
            const imm = expr.right.value;
            if (expr.op === '+') {
              this.b.inst('add', `${dstW}, ${lhsW}, #${imm}`, expr.line, { bytes: 4 });
              return;
            }
            if (expr.op === '-') {
              this.b.inst('sub', `${dstW}, ${lhsW}, #${imm}`, expr.line, { bytes: 4 });
              return;
            }
            if (expr.op === '<<') {
              this.b.inst('lsl', `${dstW}, ${lhsW}, #${imm}`, expr.line, {
                bytes: 4,
                optTag: this.optLevel !== 'O0' ? 'strength-red' : undefined,
              });
              return;
            }
            if (expr.op === '>>') {
              this.b.inst('asr', `${dstW}, ${lhsW}, #${imm}`, expr.line, { bytes: 4 });
              return;
            }
            if (expr.op === '&') {
              this.b.inst('and', `${dstW}, ${lhsW}, #${imm}`, expr.line, { bytes: 4 });
              return;
            }
            if (expr.op === '|') {
              this.b.inst('orr', `${dstW}, ${lhsW}, #${imm}`, expr.line, { bytes: 4 });
              return;
            }
            if (expr.op === '^') {
              this.b.inst('eor', `${dstW}, ${lhsW}, #${imm}`, expr.line, { bytes: 4 });
              return;
            }
          }

          const directR = !useStack && expr.right.kind === 'ident' ? varReg.get(expr.right.name) : null;
          const rhsW = directR ? armToW(directR) : dstW === 'w16' ? 'w15' : 'w16';
          if (!directR) evalExpr(expr.right, rhsW);

          switch (expr.op) {
            case '+':
              this.b.inst('add', `${dstW}, ${lhsW}, ${rhsW}`, expr.line, { bytes: 4 });
              break;
            case '-':
              this.b.inst('sub', `${dstW}, ${lhsW}, ${rhsW}`, expr.line, { bytes: 4 });
              break;
            case '*':
              this.b.inst('mul', `${dstW}, ${lhsW}, ${rhsW}`, expr.line, { bytes: 4 });
              break;
            case '/':
              this.b.inst('sdiv', `${dstW}, ${lhsW}, ${rhsW}`, expr.line, { bytes: 4 });
              break;
            case '%':
              this.b.inst('sdiv', `w17, ${lhsW}, ${rhsW}`, expr.line, { bytes: 4 });
              this.b.inst('msub', `${dstW}, w17, ${rhsW}, ${lhsW}`, expr.line, { bytes: 4 });
              break;
            case '&':
              this.b.inst('and', `${dstW}, ${lhsW}, ${rhsW}`, expr.line, { bytes: 4 });
              break;
            case '|':
              this.b.inst('orr', `${dstW}, ${lhsW}, ${rhsW}`, expr.line, { bytes: 4 });
              break;
            case '^':
              this.b.inst('eor', `${dstW}, ${lhsW}, ${rhsW}`, expr.line, { bytes: 4 });
              break;
            case '<<':
              this.b.inst('lsl', `${dstW}, ${lhsW}, ${rhsW}`, expr.line, { bytes: 4 });
              break;
            case '>>':
              this.b.inst('asr', `${dstW}, ${lhsW}, ${rhsW}`, expr.line, { bytes: 4 });
              break;
            case '==':
            case '!=':
            case '<':
            case '<=':
            case '>':
            case '>=':
              this.b.inst('cmp', `${lhsW}, ${rhsW}`, expr.line, { bytes: 4 });
              this.b.inst('cset', `${dstW}, ${armCondFor(expr.op)}`, expr.line, { bytes: 4 });
              break;
            case '&&':
              this.b.inst('and', `${dstW}, ${lhsW}, ${rhsW}`, expr.line, { bytes: 4 });
              break;
            case '||':
              this.b.inst('orr', `${dstW}, ${lhsW}, ${rhsW}`, expr.line, { bytes: 4 });
              break;
          }
          return;
        }
        case 'ternary': {
          const cc = emitCompare(expr.cond);
          evalExpr(expr.thenExpr, 'w15');
          evalExpr(expr.elseExpr, 'w16');
          this.b.inst('csel', `${dstW}, w15, w16, ${armCondFor(cc)}`, expr.line, {
            bytes: 4,
            comment: '// branchless csel',
            optTag: 'branchless',
          });
          return;
        }
        case 'call':
          for (let i = expr.args.length - 1; i >= 0; i -= 1) {
            evalExpr(expr.args[i]!, ARM_ARG_W[i] ?? 'w0');
          }
          this.b.inst('bl', expr.callee, expr.line, { bytes: 4 });
          if (dstW !== 'w0') this.b.inst('mov', `${dstW}, w0`, expr.line, { bytes: 4 });
          return;
      }
    };

    const emitCompare = (cond: ExprNode): BinaryOp => {
      if (
        cond.kind === 'binary' &&
        (cond.op === '==' ||
          cond.op === '!=' ||
          cond.op === '<' ||
          cond.op === '<=' ||
          cond.op === '>' ||
          cond.op === '>=')
      ) {
        const directL = !useStack && cond.left.kind === 'ident' ? varReg.get(cond.left.name) : null;
        const lhsW = directL ? armToW(directL) : 'w15';
        if (!directL) evalExpr(cond.left, lhsW);
        if (cond.right.kind === 'number') {
          this.b.inst('cmp', `${lhsW}, #${cond.right.value}`, cond.line, { bytes: 4 });
          return cond.op;
        }
        const directR = !useStack && cond.right.kind === 'ident' ? varReg.get(cond.right.name) : null;
        const rhsW = directR ? armToW(directR) : 'w16';
        if (!directR) evalExpr(cond.right, rhsW);
        this.b.inst('cmp', `${lhsW}, ${rhsW}`, cond.line, { bytes: 4 });
        return cond.op;
      }
      const direct = !useStack && cond.kind === 'ident' ? varReg.get(cond.name) : null;
      const regW = direct ? armToW(direct) : 'w15';
      if (!direct) evalExpr(cond, regW);
      this.b.inst('cmp', `${regW}, #0`, cond.line, { bytes: 4 });
      return '!=';
    };

    const emitStmts = (stmts: readonly StatementNode[], breakLabel?: string, contLabel?: string): void => {
      for (const stmt of stmts) {
        switch (stmt.kind) {
          case 'var_decl':
            if (stmt.init) {
              const dst = !useStack ? varReg.get(stmt.name) : null;
              if (dst) {
                evalExpr(stmt.init, armToW(dst));
              } else {
                evalExpr(stmt.init, 'w8');
                storeVar(stmt.name, 'w8', stmt.line);
              }
            }
            break;

          case 'assign': {
            if (stmt.target.kind === 'var') {
              const vname = stmt.target.name;
              const dst = !useStack ? varReg.get(vname) : null;
              const dstW = dst ? armToW(dst) : 'w8';
              if (stmt.op === '=') {
                evalExpr(stmt.value, dstW);
              } else {
                const binOp = stmt.op.slice(0, -1) as BinaryOp;
                evalExpr(
                  {
                    kind: 'binary',
                    op: binOp,
                    left: { kind: 'ident', name: vname, line: stmt.line },
                    right: stmt.value,
                    line: stmt.line,
                  },
                  dstW,
                );
              }
              if (useStack) storeVar(vname, dstW, stmt.line);
            } else {
              evalExpr(stmt.value, 'w15');
              evalExpr(stmt.target.index, 'w17');
              const baseX = !useStack && varReg.get(stmt.target.array)
                ? armToX(varReg.get(stmt.target.array)!)
                : 'x16';
              if (useStack) {
                const slot = varSlot.get(stmt.target.array);
                if (slot) this.b.inst('ldr', `x16, [sp, #${slot.offset}]`, stmt.line, { bytes: 4 });
              }
              this.b.inst('str', `w15, [${baseX}, w17, sxtw #2]`, stmt.line, { bytes: 4 });
            }
            break;
          }

          case 'return':
            if (stmt.value) evalExpr(stmt.value, 'w0');
            if (useStack || calls) {
              usedEpilogue = true;
              this.b.inst('b', epilogueLabel, stmt.line, { bytes: 4 });
            } else {
              this.b.inst('ret', '', stmt.line, { bytes: 4 });
            }
            break;

          case 'break':
            if (breakLabel) this.b.inst('b', breakLabel, stmt.line, { bytes: 4 });
            break;

          case 'continue':
            if (contLabel) this.b.inst('b', contLabel, stmt.line, { bytes: 4 });
            break;

          case 'expr':
            evalExpr(stmt.expr, 'w0');
            break;

          case 'if': {
            const elseLabel = this.b.nextLabel('.Lelse');
            const endLabel = this.b.nextLabel('.Lend');
            const cc = emitCompare(stmt.condition);
            this.b.inst(`b.${armCondFor(invertRelOp(cc))}`, stmt.elseBranch.length > 0 ? elseLabel : endLabel, stmt.line, {
              bytes: 4,
            });
            emitStmts(stmt.thenBranch, breakLabel, contLabel);
            if (stmt.elseBranch.length > 0) {
              this.b.inst('b', endLabel, stmt.line, { bytes: 4 });
              this.b.label(elseLabel, stmt.line);
              emitStmts(stmt.elseBranch, breakLabel, contLabel);
            }
            this.b.label(endLabel, stmt.line);
            break;
          }

          case 'while': {
            const loopLabel = this.b.nextLabel('.Lloop');
            const endLabel = this.b.nextLabel('.Ldone');
            this.b.label(loopLabel, stmt.line);
            const cc = emitCompare(stmt.condition);
            this.b.inst(`b.${armCondFor(invertRelOp(cc))}`, endLabel, stmt.line, { bytes: 4 });
            emitStmts(stmt.body, endLabel, loopLabel);
            this.b.inst('b', loopLabel, stmt.line, { bytes: 4 });
            this.b.label(endLabel, stmt.line);
            break;
          }

          case 'for': {
            if (stmt.init) emitStmts([stmt.init], breakLabel, contLabel);
            const loopLabel = this.b.nextLabel('.Lfor');
            const stepLabel = this.b.nextLabel('.Lstep');
            const endLabel = this.b.nextLabel('.Lend');
            this.b.label(loopLabel, stmt.line);
            if (stmt.condition) {
              const cc = emitCompare(stmt.condition);
              this.b.inst(`b.${armCondFor(invertRelOp(cc))}`, endLabel, stmt.line, { bytes: 4 });
            }
            emitStmts(stmt.body, endLabel, stepLabel);
            if (stmt.step) {
              this.b.label(stepLabel, stmt.step.line);
              emitStmts([stmt.step], endLabel, loopLabel);
            }
            this.b.inst('b', loopLabel, stmt.line, { bytes: 4 });
            this.b.label(endLabel, stmt.line);
            break;
          }

          case 'closed_form_sum': {
            const dstW = armToW(varReg.get(stmt.targetVar) ?? 'w0');
            const nW =
              stmt.limitExpr.kind === 'ident' && varReg.get(stmt.limitExpr.name)
                ? armToW(varReg.get(stmt.limitExpr.name)!)
                : 'w0';
            if (stmt.limitExpr.kind !== 'ident') evalExpr(stmt.limitExpr, nW);
            const zeroLabel = this.b.nextLabel('.Lzero');
            const doneLabel = this.b.nextLabel('.Lsum');
            this.b.inst('cmp', `${nW}, #0`, stmt.line, {
              bytes: 4,
              comment: '// O(1) Gauss guard',
              optTag: 'gauss-o1',
            });
            this.b.inst('b.le', zeroLabel, stmt.line, { bytes: 4 });
            this.b.inst(stmt.inclusive ? 'add' : 'sub', `w9, ${nW}, #1`, stmt.line, {
              bytes: 4,
              optTag: 'gauss-o1',
            });
            this.b.inst('mul', `${dstW}, ${nW}, w9`, stmt.line, { bytes: 4, optTag: 'gauss-o1' });
            this.b.inst('asr', `${dstW}, ${dstW}, #1`, stmt.line, {
              bytes: 4,
              comment: '// n*(n+1)/2',
              optTag: 'gauss-o1',
            });
            this.b.inst('b', doneLabel, stmt.line, { bytes: 4 });
            this.b.label(zeroLabel, stmt.line);
            this.b.inst('mov', `${dstW}, wzr`, stmt.line, { bytes: 4 });
            this.b.label(doneLabel, stmt.line);
            break;
          }

          case 'popcnt_intrinsic': {
            const dstW = armToW(varReg.get(stmt.targetVar) ?? 'w0');
            const srcW =
              stmt.srcExpr.kind === 'ident' && varReg.get(stmt.srcExpr.name)
                ? armToW(varReg.get(stmt.srcExpr.name)!)
                : 'w0';
            if (stmt.srcExpr.kind !== 'ident') evalExpr(stmt.srcExpr, srcW);
            this.b.inst('fmov', `s0, ${srcW}`, stmt.line, { bytes: 4, optTag: 'popcnt' });
            this.b.inst('cnt', 'v0.8b, v0.8b', stmt.line, {
              bytes: 4,
              comment: '// NEON hardware popcount',
              optTag: 'popcnt',
            });
            this.b.inst('addv', 'b0, v0.8b', stmt.line, { bytes: 4, optTag: 'popcnt' });
            this.b.inst('umov', `${dstW}, v0.b[0]`, stmt.line, { bytes: 4, optTag: 'popcnt' });
            break;
          }

          case 'cmov_select': {
            const dstW = armToW(varReg.get(stmt.targetVar) ?? 'w8');
            const cc = emitCompare(stmt.cond);
            evalExpr(stmt.thenExpr, 'w15');
            evalExpr(stmt.elseExpr, 'w16');
            this.b.inst('csel', `${dstW}, w15, w16, ${armCondFor(cc)}`, stmt.line, {
              bytes: 4,
              comment: `// branchless ${stmt.targetVar}`,
              optTag: 'branchless',
            });
            break;
          }

          case 'simd_dot_loop': {
            const accW = armToW(varReg.get(stmt.accVar) ?? 'w0');
            const aX = armToX(varReg.get(stmt.leftArr) ?? 'x0');
            const bX = armToX(varReg.get(stmt.rightArr) ?? 'x1');
            const nW =
              stmt.lenExpr.kind === 'ident' && varReg.get(stmt.lenExpr.name)
                ? armToW(varReg.get(stmt.lenExpr.name)!)
                : 'w2';
            const vecLoop = this.b.nextLabel('.Lneon');
            const tailLabel = this.b.nextLabel('.Ltail');
            const scalarLoop = this.b.nextLabel('.Lscalar');
            const done = this.b.nextLabel('.Ldone');

            this.b.inst('movi', 'v2.4s, #0', stmt.line, {
              bytes: 4,
              comment: '// 4x i32 NEON acc',
              optTag: 'simd-4x',
            });
            this.b.inst('mov', 'w9, wzr', stmt.line, { bytes: 4 });
            this.b.inst('and', `w10, ${nW}, #-4`, stmt.line, { bytes: 4, optTag: 'simd-4x' });
            this.b.inst('cbz', `w10, ${tailLabel}`, stmt.line, { bytes: 4 });

            this.b.label(vecLoop, stmt.line);
            this.b.inst('ld1', `{v0.4s}, [${aX}], #16`, stmt.line, { bytes: 4, optTag: 'simd-4x' });
            this.b.inst('ld1', `{v1.4s}, [${bX}], #16`, stmt.line, { bytes: 4, optTag: 'simd-4x' });
            this.b.inst('mla', 'v2.4s, v0.4s, v1.4s', stmt.line, {
              bytes: 4,
              comment: '// 4x fused multiply-add',
              optTag: 'simd-4x',
            });
            this.b.inst('add', 'w9, w9, #4', stmt.line, { bytes: 4 });
            this.b.inst('cmp', 'w9, w10', stmt.line, { bytes: 4 });
            this.b.inst('b.lt', vecLoop, stmt.line, { bytes: 4 });

            this.b.inst('addv', 's2, v2.4s', stmt.line, {
              bytes: 4,
              comment: '// horizontal lane sum',
              optTag: 'simd-4x',
            });
            this.b.inst('fmov', `${accW}, s2`, stmt.line, { bytes: 4 });

            this.b.label(tailLabel, stmt.line);
            this.b.inst('cmp', `w9, ${nW}`, stmt.line, { bytes: 4 });
            this.b.inst('b.ge', done, stmt.line, { bytes: 4 });
            this.b.label(scalarLoop, stmt.line);
            this.b.inst('ldr', `w11, [${aX}], #4`, stmt.line, { bytes: 4 });
            this.b.inst('ldr', `w12, [${bX}], #4`, stmt.line, { bytes: 4 });
            this.b.inst('madd', `${accW}, w11, w12, ${accW}`, stmt.line, { bytes: 4 });
            this.b.inst('add', 'w9, w9, #1', stmt.line, { bytes: 4 });
            this.b.inst('cmp', `w9, ${nW}`, stmt.line, { bytes: 4 });
            this.b.inst('b.lt', scalarLoop, stmt.line, { bytes: 4 });
            this.b.label(done, stmt.line);
            break;
          }

          case 'tail_call_loop': {
            const loopLabel = this.b.nextLabel('.Ltco');
            const doneLabel = this.b.nextLabel('.Lret');
            this.b.label(loopLabel, stmt.line);
            const cc = emitCompare(stmt.cond);
            this.b.inst(`b.${armCondFor(cc)}`, doneLabel, stmt.line, { bytes: 4 });
            const tmps = ['w9', 'w10', 'w11', 'w12'];
            stmt.nextArgs.forEach((argExpr, i) => evalExpr(argExpr, tmps[i] ?? 'w12'));
            stmt.paramNames.forEach((pname, i) => {
              const pReg = armToW(varReg.get(pname) ?? ARM_ARG_W[i] ?? 'w0');
              this.b.inst('mov', `${pReg}, ${tmps[i] ?? 'w12'}`, stmt.line, {
                bytes: 4,
                optTag: 'tco',
              });
            });
            this.b.inst('b', loopLabel, stmt.line, {
              bytes: 4,
              comment: '// tail-call loop (no bl)',
              optTag: 'tco',
            });
            this.b.label(doneLabel, stmt.line);
            evalExpr(stmt.baseReturn, 'w0');
            this.b.inst('ret', '', stmt.line, { bytes: 4 });
            break;
          }

          case 'unrolled_loop': {
            const iterW = armToW(varReg.get(stmt.iterVar) ?? 'w9');
            const loopLabel = this.b.nextLabel('.Lunroll');
            const endLabel = this.b.nextLabel('.Ldone');
            this.b.inst('mov', `${iterW}, wzr`, stmt.line, { bytes: 4 });
            this.b.label(loopLabel, stmt.line);
            const limitW =
              stmt.limitExpr.kind === 'ident' && varReg.get(stmt.limitExpr.name)
                ? armToW(varReg.get(stmt.limitExpr.name)!)
                : 'w14';
            if (stmt.limitExpr.kind !== 'ident') evalExpr(stmt.limitExpr, limitW);
            this.b.inst('cmp', `${iterW}, ${limitW}`, stmt.line, { bytes: 4 });
            this.b.inst(stmt.inclusive ? 'b.gt' : 'b.ge', endLabel, stmt.line, { bytes: 4 });
            emitStmts(stmt.body, endLabel, loopLabel);
            this.b.inst('add', `${iterW}, ${iterW}, #1`, stmt.line, { bytes: 4, optTag: 'loop-unroll' });
            this.b.inst('cmp', `${iterW}, ${limitW}`, stmt.line, { bytes: 4 });
            this.b.inst(stmt.inclusive ? 'b.gt' : 'b.ge', endLabel, stmt.line, { bytes: 4 });
            emitStmts(stmt.body, endLabel, loopLabel);
            this.b.inst('add', `${iterW}, ${iterW}, #1`, stmt.line, { bytes: 4, optTag: 'loop-unroll' });
            this.b.inst('b', loopLabel, stmt.line, { bytes: 4 });
            this.b.label(endLabel, stmt.line);
            break;
          }
        }
      }
    };

    emitStmts(fn.body);

    const lastLine = this.b.lines[this.b.lines.length - 1];
    if (useStack) {
      if (usedEpilogue) this.b.label(epilogueLabel, fn.endLine);
      if (calls) {
        this.b.inst('ldp', `x29, x30, [sp], #${frameSize}`, fn.endLine, { bytes: 4 });
      } else {
        this.b.inst('add', `sp, sp, #${frameSize}`, fn.endLine, { bytes: 4 });
      }
      this.b.inst('ret', '', fn.endLine, { bytes: 4 });
    } else if (calls) {
      if (usedEpilogue) this.b.label(epilogueLabel, fn.endLine);
      this.b.inst('ldp', 'x29, x30, [sp], #16', fn.endLine, { bytes: 4 });
      this.b.inst('ret', '', fn.endLine, { bytes: 4 });
    } else if (lastLine?.mnemonic !== 'ret') {
      this.b.inst('ret', '', fn.endLine, { bytes: 4 });
    }
  }
}

/* ==========================================================================
 *  WEBASSEMBLY WAT BACKEND
 * ========================================================================== */

function watBinOp(op: BinaryOp): string {
  switch (op) {
    case '+':
      return 'i32.add';
    case '-':
      return 'i32.sub';
    case '*':
      return 'i32.mul';
    case '/':
      return 'i32.div_s';
    case '%':
      return 'i32.rem_s';
    case '&':
      return 'i32.and';
    case '|':
      return 'i32.or';
    case '^':
      return 'i32.xor';
    case '<<':
      return 'i32.shl';
    case '>>':
      return 'i32.shr_s';
    case '==':
      return 'i32.eq';
    case '!=':
      return 'i32.ne';
    case '<':
      return 'i32.lt_s';
    case '<=':
      return 'i32.le_s';
    case '>':
      return 'i32.gt_s';
    case '>=':
      return 'i32.ge_s';
    case '&&':
      return 'i32.and';
    case '||':
      return 'i32.or';
  }
}

class WatEmitter {
  private readonly b = new AsmBuilder();
  private readonly optLevel: OptLevel;
  totalStackBytes = 0;

  constructor(optLevel: OptLevel) {
    this.optLevel = optLevel;
  }

  emitProgram(program: ProgramNode): { lines: RawLine[]; stackBytes: number } {
    this.b.comment(`;; wasm32 clang 19.1 (WebAssembly Text Format) -${this.optLevel}`);
    this.b.directive('(module');
    this.b.directive('  (memory (export "memory") 1)');
    for (const fn of program.functions) {
      this.b.blank();
      this.emitFunction(fn);
    }
    this.b.directive(')');
    return { lines: this.b.lines, stackBytes: this.totalStackBytes };
  }

  private emitFunction(fn: FunctionNode): void {
    const paramSig = fn.params.map((p) => `(param $${p.name} i32)`).join(' ');
    const retSig = fn.returnType === 'void' ? '' : ' (result i32)';
    this.b.label(
      `  (func $${fn.name} (export "${fn.name}")${paramSig ? ` ${paramSig}` : ''}${retSig}`,
      fn.line,
      '',
    );

    const locals = new Set<string>();
    collectLocalNames(fn.body, locals);
    const paramNames = new Set(fn.params.map((p) => p.name));
    const localList = [...locals].filter((l) => !paramNames.has(l));
    if (this.optLevel === 'O0') {
      // Unoptimized shadow stack frame pointer simulation
      this.totalStackBytes += Math.max(16, (fn.params.length + localList.length) * 4);
      this.b.directive('    (local $__sp i32)', fn.line);
    }
    for (const l of localList) {
      this.b.directive(`    (local $${l} i32)`, fn.line);
    }
    if (fn.body.some((s) => s.kind === 'simd_dot_loop')) {
      this.b.directive('    (local $v_acc v128)', fn.line);
      this.b.directive('    (local $i i32)', fn.line);
      this.b.directive('    (local $vec_end i32)', fn.line);
    }

    const emitExpr = (expr: ExprNode): void => {
      switch (expr.kind) {
        case 'number':
          this.b.inst('i32.const', String(expr.value), expr.line, { indent: '    ', bytes: 2 });
          return;
        case 'ident':
          this.b.inst('local.get', `$${expr.name}`, expr.line, { indent: '    ', bytes: 2 });
          return;
        case 'index':
          this.b.inst('local.get', `$${expr.array}`, expr.line, { indent: '    ', bytes: 2 });
          emitExpr(expr.index);
          this.b.inst('i32.const', '2', expr.line, { indent: '    ', bytes: 2 });
          this.b.inst('i32.shl', '', expr.line, { indent: '    ', bytes: 1 });
          this.b.inst('i32.add', '', expr.line, { indent: '    ', bytes: 1 });
          this.b.inst('i32.load', 'align=4', expr.line, { indent: '    ', bytes: 3 });
          return;
        case 'unary':
          if (expr.op === '-') {
            this.b.inst('i32.const', '0', expr.line, { indent: '    ', bytes: 2 });
            emitExpr(expr.operand);
            this.b.inst('i32.sub', '', expr.line, { indent: '    ', bytes: 1 });
          } else if (expr.op === '~') {
            emitExpr(expr.operand);
            this.b.inst('i32.const', '-1', expr.line, { indent: '    ', bytes: 2 });
            this.b.inst('i32.xor', '', expr.line, { indent: '    ', bytes: 1 });
          } else if (expr.op === '!') {
            emitExpr(expr.operand);
            this.b.inst('i32.eqz', '', expr.line, { indent: '    ', bytes: 1 });
          }
          return;
        case 'binary':
          emitExpr(expr.left);
          emitExpr(expr.right);
          this.b.inst(watBinOp(expr.op), '', expr.line, { indent: '    ', bytes: 1 });
          return;
        case 'ternary':
          emitExpr(expr.thenExpr);
          emitExpr(expr.elseExpr);
          emitExpr(expr.cond);
          this.b.inst('select', '', expr.line, { indent: '    ', bytes: 1, optTag: 'branchless' });
          return;
        case 'call':
          for (const a of expr.args) emitExpr(a);
          this.b.inst('call', `$${expr.callee}`, expr.line, { indent: '    ', bytes: 2 });
          return;
      }
    };

    const emitStmts = (stmts: readonly StatementNode[], brBreak?: string, brCont?: string): void => {
      for (const stmt of stmts) {
        switch (stmt.kind) {
          case 'var_decl':
            if (stmt.init) {
              emitExpr(stmt.init);
              this.b.inst('local.set', `$${stmt.name}`, stmt.line, { indent: '    ', bytes: 2 });
            }
            break;

          case 'assign':
            if (stmt.target.kind === 'var') {
              if (stmt.op === '=') {
                emitExpr(stmt.value);
              } else {
                const binOp = stmt.op.slice(0, -1) as BinaryOp;
                this.b.inst('local.get', `$${stmt.target.name}`, stmt.line, { indent: '    ', bytes: 2 });
                emitExpr(stmt.value);
                this.b.inst(watBinOp(binOp), '', stmt.line, { indent: '    ', bytes: 1 });
              }
              this.b.inst('local.set', `$${stmt.target.name}`, stmt.line, { indent: '    ', bytes: 2 });
            } else {
              this.b.inst('local.get', `$${stmt.target.array}`, stmt.line, { indent: '    ', bytes: 2 });
              emitExpr(stmt.target.index);
              this.b.inst('i32.const', '2', stmt.line, { indent: '    ', bytes: 2 });
              this.b.inst('i32.shl', '', stmt.line, { indent: '    ', bytes: 1 });
              this.b.inst('i32.add', '', stmt.line, { indent: '    ', bytes: 1 });
              emitExpr(stmt.value);
              this.b.inst('i32.store', 'align=4', stmt.line, { indent: '    ', bytes: 3 });
            }
            break;

          case 'return':
            if (stmt.value) emitExpr(stmt.value);
            this.b.inst('return', '', stmt.line, { indent: '    ', bytes: 1 });
            break;

          case 'break':
            if (brBreak) this.b.inst('br', brBreak, stmt.line, { indent: '    ', bytes: 2 });
            break;

          case 'continue':
            if (brCont) this.b.inst('br', brCont, stmt.line, { indent: '    ', bytes: 2 });
            break;

          case 'expr':
            emitExpr(stmt.expr);
            break;

          case 'if': {
            emitExpr(stmt.condition);
            this.b.label('    (if', stmt.line, '');
            this.b.directive('      (then', stmt.line);
            emitStmts(stmt.thenBranch, brBreak, brCont);
            this.b.directive('      )', stmt.line);
            if (stmt.elseBranch.length > 0) {
              this.b.directive('      (else', stmt.line);
              emitStmts(stmt.elseBranch, brBreak, brCont);
              this.b.directive('      )', stmt.line);
            }
            this.b.directive('    )', stmt.line);
            break;
          }

          case 'while': {
            const blk = this.b.nextLabel('$exit');
            const lp = this.b.nextLabel('$loop');
            this.b.label(`    (block ${blk}`, stmt.line, '');
            this.b.label(`      (loop ${lp}`, stmt.line, '');
            emitExpr(stmt.condition);
            this.b.inst('i32.eqz', '', stmt.line, { indent: '        ', bytes: 1 });
            this.b.inst('br_if', blk, stmt.line, { indent: '        ', bytes: 2 });
            emitStmts(stmt.body, blk, lp);
            this.b.inst('br', lp, stmt.line, { indent: '        ', bytes: 2 });
            this.b.directive('      )', stmt.line);
            this.b.directive('    )', stmt.line);
            break;
          }

          case 'for': {
            if (stmt.init) emitStmts([stmt.init], brBreak, brCont);
            const blk = this.b.nextLabel('$exit');
            const lp = this.b.nextLabel('$for');
            this.b.label(`    (block ${blk}`, stmt.line, '');
            this.b.label(`      (loop ${lp}`, stmt.line, '');
            if (stmt.condition) {
              emitExpr(stmt.condition);
              this.b.inst('i32.eqz', '', stmt.line, { indent: '        ', bytes: 1 });
              this.b.inst('br_if', blk, stmt.line, { indent: '        ', bytes: 2 });
            }
            emitStmts(stmt.body, blk, lp);
            if (stmt.step) emitStmts([stmt.step], blk, lp);
            this.b.inst('br', lp, stmt.line, { indent: '        ', bytes: 2 });
            this.b.directive('      )', stmt.line);
            this.b.directive('    )', stmt.line);
            break;
          }

          case 'closed_form_sum': {
            emitExpr(stmt.limitExpr);
            emitExpr(stmt.limitExpr);
            this.b.inst('i32.const', '1', stmt.line, { indent: '    ', bytes: 2, optTag: 'gauss-o1' });
            this.b.inst(stmt.inclusive ? 'i32.add' : 'i32.sub', '', stmt.line, {
              indent: '    ',
              bytes: 1,
              optTag: 'gauss-o1',
            });
            this.b.inst('i32.mul', '', stmt.line, { indent: '    ', bytes: 1, optTag: 'gauss-o1' });
            this.b.inst('i32.const', '1', stmt.line, { indent: '    ', bytes: 2 });
            this.b.inst('i32.shr_s', '', stmt.line, {
              indent: '    ',
              bytes: 1,
              comment: ';; O(1) Gauss sum',
              optTag: 'gauss-o1',
            });
            this.b.inst('i32.const', '0', stmt.line, { indent: '    ', bytes: 2 });
            emitExpr(stmt.limitExpr);
            this.b.inst('i32.const', '0', stmt.line, { indent: '    ', bytes: 2 });
            this.b.inst('i32.gt_s', '', stmt.line, { indent: '    ', bytes: 1 });
            this.b.inst('select', '', stmt.line, { indent: '    ', bytes: 1, optTag: 'gauss-o1' });
            this.b.inst('local.set', `$${stmt.targetVar}`, stmt.line, { indent: '    ', bytes: 2 });
            break;
          }

          case 'popcnt_intrinsic':
            emitExpr(stmt.srcExpr);
            this.b.inst('i32.popcnt', '', stmt.line, {
              indent: '    ',
              bytes: 1,
              comment: ';; native Wasm popcnt',
              optTag: 'popcnt',
            });
            this.b.inst('local.set', `$${stmt.targetVar}`, stmt.line, { indent: '    ', bytes: 2 });
            break;

          case 'cmov_select':
            emitExpr(stmt.thenExpr);
            emitExpr(stmt.elseExpr);
            emitExpr(stmt.cond);
            this.b.inst('select', '', stmt.line, {
              indent: '    ',
              bytes: 1,
              comment: `;; branchless ${stmt.targetVar}`,
              optTag: 'branchless',
            });
            this.b.inst('local.set', `$${stmt.targetVar}`, stmt.line, { indent: '    ', bytes: 2 });
            break;

          case 'simd_dot_loop': {
            const blk = this.b.nextLabel('$simd_done');
            const lp = this.b.nextLabel('$simd_loop');
            this.b.inst('v128.const', 'i32x4 0 0 0 0', stmt.line, {
              indent: '    ',
              bytes: 17,
              optTag: 'simd-4x',
            });
            this.b.inst('local.set', '$v_acc', stmt.line, { indent: '    ', bytes: 2 });
            emitExpr(stmt.lenExpr);
            this.b.inst('i32.const', '-4', stmt.line, { indent: '    ', bytes: 2 });
            this.b.inst('i32.and', '', stmt.line, { indent: '    ', bytes: 1 });
            this.b.inst('local.set', '$vec_end', stmt.line, { indent: '    ', bytes: 2 });

            this.b.label(`    (block ${blk}`, stmt.line, '');
            this.b.label(`      (loop ${lp}`, stmt.line, '');
            this.b.inst('local.get', '$i', stmt.line, { indent: '        ', bytes: 2 });
            this.b.inst('local.get', '$vec_end', stmt.line, { indent: '        ', bytes: 2 });
            this.b.inst('i32.ge_s', '', stmt.line, { indent: '        ', bytes: 1 });
            this.b.inst('br_if', blk, stmt.line, { indent: '        ', bytes: 2 });
            this.b.inst('local.get', '$v_acc', stmt.line, { indent: '        ', bytes: 2 });
            this.b.inst('local.get', `$${stmt.leftArr}`, stmt.line, { indent: '        ', bytes: 2 });
            this.b.inst('v128.load', 'align=4', stmt.line, { indent: '        ', bytes: 3, optTag: 'simd-4x' });
            this.b.inst('local.get', `$${stmt.rightArr}`, stmt.line, { indent: '        ', bytes: 2 });
            this.b.inst('v128.load', 'align=4', stmt.line, { indent: '        ', bytes: 3, optTag: 'simd-4x' });
            this.b.inst('i32x4.mul', '', stmt.line, {
              indent: '        ',
              bytes: 2,
              comment: ';; 4x i32 SIMD multiply',
              optTag: 'simd-4x',
            });
            this.b.inst('i32x4.add', '', stmt.line, { indent: '        ', bytes: 2, optTag: 'simd-4x' });
            this.b.inst('local.set', '$v_acc', stmt.line, { indent: '        ', bytes: 2 });
            this.b.inst('local.get', '$i', stmt.line, { indent: '        ', bytes: 2 });
            this.b.inst('i32.const', '4', stmt.line, { indent: '        ', bytes: 2 });
            this.b.inst('i32.add', '', stmt.line, { indent: '        ', bytes: 1 });
            this.b.inst('local.set', '$i', stmt.line, { indent: '        ', bytes: 2 });
            this.b.inst('br', lp, stmt.line, { indent: '        ', bytes: 2 });
            this.b.directive('      )', stmt.line);
            this.b.directive('    )', stmt.line);

            // Reduce 4 lanes into accVar
            this.b.inst('local.get', '$v_acc', stmt.line, { indent: '    ', bytes: 2 });
            this.b.inst('i32x4.extract_lane', '0', stmt.line, { indent: '    ', bytes: 3 });
            this.b.inst('local.get', '$v_acc', stmt.line, { indent: '    ', bytes: 2 });
            this.b.inst('i32x4.extract_lane', '1', stmt.line, { indent: '    ', bytes: 3 });
            this.b.inst('i32.add', '', stmt.line, { indent: '    ', bytes: 1 });
            this.b.inst('local.get', '$v_acc', stmt.line, { indent: '    ', bytes: 2 });
            this.b.inst('i32x4.extract_lane', '2', stmt.line, { indent: '    ', bytes: 3 });
            this.b.inst('i32.add', '', stmt.line, { indent: '    ', bytes: 1 });
            this.b.inst('local.get', '$v_acc', stmt.line, { indent: '    ', bytes: 2 });
            this.b.inst('i32x4.extract_lane', '3', stmt.line, { indent: '    ', bytes: 3 });
            this.b.inst('i32.add', '', stmt.line, { indent: '    ', bytes: 1 });
            this.b.inst('local.set', `$${stmt.accVar}`, stmt.line, { indent: '    ', bytes: 2 });
            break;
          }

          case 'tail_call_loop': {
            const blk = this.b.nextLabel('$tco_exit');
            const lp = this.b.nextLabel('$tco_loop');
            this.b.label(`    (block ${blk}`, stmt.line, '');
            this.b.label(`      (loop ${lp}`, stmt.line, '');
            emitExpr(stmt.cond);
            this.b.inst('br_if', blk, stmt.line, { indent: '        ', bytes: 2 });
            stmt.nextArgs.forEach((a) => emitExpr(a));
            for (let i = stmt.paramNames.length - 1; i >= 0; i -= 1) {
              this.b.inst('local.set', `$${stmt.paramNames[i]}`, stmt.line, {
                indent: '        ',
                bytes: 2,
                optTag: 'tco',
              });
            }
            this.b.inst('br', lp, stmt.line, {
              indent: '        ',
              bytes: 2,
              comment: ';; tail-call loop',
              optTag: 'tco',
            });
            this.b.directive('      )', stmt.line);
            this.b.directive('    )', stmt.line);
            emitExpr(stmt.baseReturn);
            this.b.inst('return', '', stmt.line, { indent: '    ', bytes: 1 });
            break;
          }

          case 'unrolled_loop': {
            const blk = this.b.nextLabel('$unroll_exit');
            const lp = this.b.nextLabel('$unroll');
            this.b.label(`    (block ${blk}`, stmt.line, '');
            this.b.label(`      (loop ${lp}`, stmt.line, '');
            this.b.inst('local.get', `$${stmt.iterVar}`, stmt.line, { indent: '        ', bytes: 2 });
            emitExpr(stmt.limitExpr);
            this.b.inst(stmt.inclusive ? 'i32.gt_s' : 'i32.ge_s', '', stmt.line, { indent: '        ', bytes: 1 });
            this.b.inst('br_if', blk, stmt.line, { indent: '        ', bytes: 2 });
            emitStmts(stmt.body, blk, lp);
            this.b.inst('local.get', `$${stmt.iterVar}`, stmt.line, { indent: '        ', bytes: 2 });
            this.b.inst('i32.const', '1', stmt.line, { indent: '        ', bytes: 2 });
            this.b.inst('i32.add', '', stmt.line, { indent: '        ', bytes: 1, optTag: 'loop-unroll' });
            this.b.inst('local.tee', `$${stmt.iterVar}`, stmt.line, { indent: '        ', bytes: 2 });
            emitExpr(stmt.limitExpr);
            this.b.inst(stmt.inclusive ? 'i32.gt_s' : 'i32.ge_s', '', stmt.line, { indent: '        ', bytes: 1 });
            this.b.inst('br_if', blk, stmt.line, { indent: '        ', bytes: 2 });
            emitStmts(stmt.body, blk, lp);
            this.b.inst('local.get', `$${stmt.iterVar}`, stmt.line, { indent: '        ', bytes: 2 });
            this.b.inst('i32.const', '1', stmt.line, { indent: '        ', bytes: 2 });
            this.b.inst('i32.add', '', stmt.line, { indent: '        ', bytes: 1, optTag: 'loop-unroll' });
            this.b.inst('local.set', `$${stmt.iterVar}`, stmt.line, { indent: '        ', bytes: 2 });
            this.b.inst('br', lp, stmt.line, { indent: '        ', bytes: 2 });
            this.b.directive('      )', stmt.line);
            this.b.directive('    )', stmt.line);
            break;
          }
        }
      }
    };

    emitStmts(fn.body);
    this.b.directive('  )', fn.endLine);
  }
}

/* ==========================================================================
 *  PUBLIC CODEGEN ENTRYPOINT + RAINBOW COLOR MAPPING
 * ========================================================================== */

export function generateAssembly(
  program: ProgramNode,
  arch: TargetArch,
  optLevel: OptLevel,
): CodegenOutput {
  let raw: { lines: RawLine[]; stackBytes: number };
  if (arch === 'x86_64-intel') {
    raw = new X86Emitter(false, optLevel).emitProgram(program);
  } else if (arch === 'x86_64-att') {
    raw = new X86Emitter(true, optLevel).emitProgram(program);
  } else if (arch === 'arm64') {
    raw = new Arm64Emitter(optLevel).emitProgram(program);
  } else {
    raw = new WatEmitter(optLevel).emitProgram(program);
  }

  // Assign deterministic Godbolt 12-color rainbow index per unique active source line
  const sourceLineColor: Record<number, number> = {};
  const sourceLineToAsm: Record<number, number[]> = {};
  let nextColor = 0;

  for (const line of raw.lines) {
    if (line.kind === 'instruction' && line.sourceLine !== null) {
      if (sourceLineColor[line.sourceLine] === undefined) {
        sourceLineColor[line.sourceLine] = nextColor % 12;
        nextColor += 1;
      }
    }
  }

  const lines: AsmLine[] = raw.lines.map((line, index) => {
    const colorIndex =
      line.kind === 'instruction' && line.sourceLine !== null
        ? (sourceLineColor[line.sourceLine] ?? null)
        : null;

    if (line.kind === 'instruction' && line.sourceLine !== null) {
      if (!sourceLineToAsm[line.sourceLine]) {
        sourceLineToAsm[line.sourceLine] = [];
      }
      sourceLineToAsm[line.sourceLine]!.push(index);
    }

    return {
      index,
      text: line.text,
      kind: line.kind,
      mnemonic: line.mnemonic,
      operands: line.operands,
      comment: line.comment,
      sourceLine: line.sourceLine,
      colorIndex,
      bytes: line.bytes,
      optTag: line.optTag,
    };
  });

  return {
    lines,
    stackBytes: raw.stackBytes,
    sourceLineToAsm,
    sourceLineColor,
  };
}
