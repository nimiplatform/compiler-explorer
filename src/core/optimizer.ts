import type {
  BinaryOp,
  ExprNode,
  FunctionNode,
  OptLevel,
  OptimizationRemark,
  ProgramNode,
  StatementNode,
} from './types';

export interface OptimizeResult {
  readonly program: ProgramNode;
  readonly remarks: readonly OptimizationRemark[];
}

function isPowerOfTwo(n: number): number | null {
  if (n <= 1 || (n & (n - 1)) !== 0) return null;
  let shift = 0;
  let v = n;
  while (v > 1) {
    v >>>= 1;
    shift += 1;
  }
  return shift;
}

function evalBinaryConst(op: BinaryOp, l: number, r: number): number | null {
  switch (op) {
    case '+':
      return (l + r) | 0;
    case '-':
      return (l - r) | 0;
    case '*':
      return Math.imul(l, r);
    case '/':
      return r === 0 ? null : Math.trunc(l / r) | 0;
    case '%':
      return r === 0 ? null : (l % r) | 0;
    case '<<':
      return (l << (r & 31)) | 0;
    case '>>':
      return (l >> (r & 31)) | 0;
    case '&':
      return (l & r) | 0;
    case '|':
      return (l | r) | 0;
    case '^':
      return (l ^ r) | 0;
    case '==':
      return l === r ? 1 : 0;
    case '!=':
      return l !== r ? 1 : 0;
    case '<':
      return l < r ? 1 : 0;
    case '<=':
      return l <= r ? 1 : 0;
    case '>':
      return l > r ? 1 : 0;
    case '>=':
      return l >= r ? 1 : 0;
    case '&&':
      return l !== 0 && r !== 0 ? 1 : 0;
    case '||':
      return l !== 0 || r !== 0 ? 1 : 0;
  }
}

function isPureExpr(expr: ExprNode): boolean {
  switch (expr.kind) {
    case 'number':
    case 'ident':
      return true;
    case 'index':
      return isPureExpr(expr.index);
    case 'unary':
      return expr.op !== '++' && expr.op !== '--' && isPureExpr(expr.operand);
    case 'binary':
      return isPureExpr(expr.left) && isPureExpr(expr.right);
    case 'ternary':
      return isPureExpr(expr.cond) && isPureExpr(expr.thenExpr) && isPureExpr(expr.elseExpr);
    case 'call':
      return false;
  }
}

function collectExprReads(expr: ExprNode, reads: Set<string>): void {
  switch (expr.kind) {
    case 'number':
      return;
    case 'ident':
      reads.add(expr.name);
      return;
    case 'index':
      reads.add(expr.array);
      collectExprReads(expr.index, reads);
      return;
    case 'unary':
      collectExprReads(expr.operand, reads);
      return;
    case 'binary':
      collectExprReads(expr.left, reads);
      collectExprReads(expr.right, reads);
      return;
    case 'ternary':
      collectExprReads(expr.cond, reads);
      collectExprReads(expr.thenExpr, reads);
      collectExprReads(expr.elseExpr, reads);
      return;
    case 'call':
      for (const a of expr.args) collectExprReads(a, reads);
      return;
  }
}

function collectStmtReads(stmts: readonly StatementNode[], reads: Set<string>): void {
  for (const s of stmts) {
    switch (s.kind) {
      case 'var_decl':
        if (s.init) collectExprReads(s.init, reads);
        break;
      case 'assign':
        if (s.op !== '=' && s.target.kind === 'var') reads.add(s.target.name);
        if (s.target.kind === 'index') {
          reads.add(s.target.array);
          collectExprReads(s.target.index, reads);
        }
        collectExprReads(s.value, reads);
        break;
      case 'if':
        collectExprReads(s.condition, reads);
        collectStmtReads(s.thenBranch, reads);
        collectStmtReads(s.elseBranch, reads);
        break;
      case 'while':
        collectExprReads(s.condition, reads);
        collectStmtReads(s.body, reads);
        break;
      case 'for':
        if (s.init) collectStmtReads([s.init], reads);
        if (s.condition) collectExprReads(s.condition, reads);
        if (s.step) collectStmtReads([s.step], reads);
        collectStmtReads(s.body, reads);
        break;
      case 'return':
        if (s.value) collectExprReads(s.value, reads);
        break;
      case 'expr':
        collectExprReads(s.expr, reads);
        break;
      case 'closed_form_sum':
        collectExprReads(s.limitExpr, reads);
        break;
      case 'popcnt_intrinsic':
        collectExprReads(s.srcExpr, reads);
        break;
      case 'cmov_select':
        collectExprReads(s.cond, reads);
        collectExprReads(s.thenExpr, reads);
        collectExprReads(s.elseExpr, reads);
        break;
      case 'simd_dot_loop':
        reads.add(s.leftArr);
        reads.add(s.rightArr);
        collectExprReads(s.lenExpr, reads);
        break;
      case 'tail_call_loop':
        collectExprReads(s.cond, reads);
        collectExprReads(s.baseReturn, reads);
        for (const a of s.nextArgs) collectExprReads(a, reads);
        break;
      case 'unrolled_loop':
        collectExprReads(s.limitExpr, reads);
        collectStmtReads(s.body, reads);
        break;
      case 'break':
      case 'continue':
        break;
    }
  }
}

function collectWrittenVars(stmts: readonly StatementNode[], writes: Set<string>): void {
  for (const s of stmts) {
    switch (s.kind) {
      case 'assign':
        if (s.target.kind === 'var') writes.add(s.target.name);
        break;
      case 'if':
        collectWrittenVars(s.thenBranch, writes);
        collectWrittenVars(s.elseBranch, writes);
        break;
      case 'while':
        collectWrittenVars(s.body, writes);
        break;
      case 'for':
        if (s.init) collectWrittenVars([s.init], writes);
        if (s.step) collectWrittenVars([s.step], writes);
        collectWrittenVars(s.body, writes);
        break;
      default:
        break;
    }
  }
}

function optimizeExpr(
  expr: ExprNode,
  constEnv: ReadonlyMap<string, number>,
  remarks: OptimizationRemark[],
): ExprNode {
  switch (expr.kind) {
    case 'number':
      return expr;
    case 'ident': {
      const known = constEnv.get(expr.name);
      if (known !== undefined) {
        return { kind: 'number', value: known, line: expr.line };
      }
      return expr;
    }
    case 'index':
      return {
        ...expr,
        index: optimizeExpr(expr.index, constEnv, remarks),
      };
    case 'unary': {
      const operand = optimizeExpr(expr.operand, constEnv, remarks);
      if (operand.kind === 'number') {
        let folded: number | null = null;
        if (expr.op === '-') folded = (-operand.value) | 0;
        else if (expr.op === '~') folded = ~operand.value;
        else if (expr.op === '!') folded = operand.value === 0 ? 1 : 0;
        if (folded !== null) {
          remarks.push({
            pass: 'const-fold',
            line: expr.line,
            summary: `Folded unary constant \`${expr.op}${operand.value}\` -> \`${folded}\``,
            impact: 'medium',
          });
          return { kind: 'number', value: folded, line: expr.line };
        }
      }
      return { ...expr, operand };
    }
    case 'binary': {
      const left = optimizeExpr(expr.left, constEnv, remarks);
      const right = optimizeExpr(expr.right, constEnv, remarks);

      // Constant folding
      if (left.kind === 'number' && right.kind === 'number') {
        const folded = evalBinaryConst(expr.op, left.value, right.value);
        if (folded !== null) {
          remarks.push({
            pass: 'const-fold',
            line: expr.line,
            summary: `Folded constant \`${left.value} ${expr.op} ${right.value}\` -> \`${folded}\``,
            impact: 'medium',
          });
          return { kind: 'number', value: folded, line: expr.line };
        }
      }

      // Algebraic identities & strength reduction
      if (expr.op === '+') {
        if (right.kind === 'number' && right.value === 0) return left;
        if (left.kind === 'number' && left.value === 0) return right;
      }
      if (expr.op === '-') {
        if (right.kind === 'number' && right.value === 0) return left;
        if (left.kind === 'ident' && right.kind === 'ident' && left.name === right.name) {
          return { kind: 'number', value: 0, line: expr.line };
        }
      }
      if (expr.op === '*') {
        if ((right.kind === 'number' && right.value === 0) || (left.kind === 'number' && left.value === 0)) {
          remarks.push({
            pass: 'algebraic',
            line: expr.line,
            summary: 'Eliminated multiply-by-zero to constant `0`',
            impact: 'medium',
          });
          return { kind: 'number', value: 0, line: expr.line };
        }
        if (right.kind === 'number' && right.value === 1) return left;
        if (left.kind === 'number' && left.value === 1) return right;
        if (right.kind === 'number') {
          const shift = isPowerOfTwo(right.value);
          if (shift !== null) {
            remarks.push({
              pass: 'strength-red',
              line: expr.line,
              summary: `Strength-reduced \`* ${right.value}\` into shift \`<< ${shift}\``,
              impact: 'medium',
            });
            return {
              kind: 'binary',
              op: '<<',
              left,
              right: { kind: 'number', value: shift, line: right.line },
              line: expr.line,
            };
          }
        }
        if (left.kind === 'number') {
          const shift = isPowerOfTwo(left.value);
          if (shift !== null) {
            remarks.push({
              pass: 'strength-red',
              line: expr.line,
              summary: `Strength-reduced \`${left.value} *\` into shift \`<< ${shift}\``,
              impact: 'medium',
            });
            return {
              kind: 'binary',
              op: '<<',
              left: right,
              right: { kind: 'number', value: shift, line: left.line },
              line: expr.line,
            };
          }
        }
      }
      if (expr.op === '/') {
        if (right.kind === 'number' && right.value === 1) return left;
        if (right.kind === 'number') {
          const shift = isPowerOfTwo(right.value);
          if (shift !== null) {
            remarks.push({
              pass: 'strength-red',
              line: expr.line,
              summary: `Strength-reduced \`/ ${right.value}\` into arithmetic shift \`>> ${shift}\``,
              impact: 'high',
            });
            return {
              kind: 'binary',
              op: '>>',
              left,
              right: { kind: 'number', value: shift, line: right.line },
              line: expr.line,
            };
          }
        }
      }
      if (expr.op === '%') {
        if (right.kind === 'number') {
          const shift = isPowerOfTwo(right.value);
          if (shift !== null) {
            const mask = right.value - 1;
            remarks.push({
              pass: 'strength-red',
              line: expr.line,
              summary: `Strength-reduced \`% ${right.value}\` into bitmask \`& ${mask}\``,
              impact: 'high',
            });
            return {
              kind: 'binary',
              op: '&',
              left,
              right: { kind: 'number', value: mask, line: right.line },
              line: expr.line,
            };
          }
        }
      }
      if (expr.op === '^' && left.kind === 'ident' && right.kind === 'ident' && left.name === right.name) {
        return { kind: 'number', value: 0, line: expr.line };
      }
      if (expr.op === '&' && right.kind === 'number' && right.value === 0) {
        return { kind: 'number', value: 0, line: expr.line };
      }
      if (expr.op === '|' && right.kind === 'number' && right.value === 0) {
        return left;
      }

      return { ...expr, left, right };
    }
    case 'ternary': {
      const cond = optimizeExpr(expr.cond, constEnv, remarks);
      const thenExpr = optimizeExpr(expr.thenExpr, constEnv, remarks);
      const elseExpr = optimizeExpr(expr.elseExpr, constEnv, remarks);
      if (cond.kind === 'number') {
        return cond.value !== 0 ? thenExpr : elseExpr;
      }
      return { ...expr, cond, thenExpr, elseExpr };
    }
    case 'call':
      return {
        ...expr,
        args: expr.args.map((a) => optimizeExpr(a, constEnv, remarks)),
      };
  }
}

/**
 * Recognizes canonical `for (int i = 0|1; i <= n | i < n; i++) total += i;`
 * and collapses it to O(1) Gauss closed-form arithmetic progression.
 */
function tryDetectClosedFormSum(
  prevStmt: StatementNode | undefined,
  forStmt: Extract<StatementNode, { kind: 'for' }>,
): Extract<StatementNode, { kind: 'closed_form_sum' }> | null {
  if (!prevStmt || prevStmt.kind !== 'var_decl') return null;
  if (!prevStmt.init || prevStmt.init.kind !== 'number' || prevStmt.init.value !== 0) return null;
  const targetVar = prevStmt.name;

  // Check init: `int i = 0` or `int i = 1`
  if (!forStmt.init || forStmt.init.kind !== 'var_decl') return null;
  const iterVar = forStmt.init.name;
  if (
    !forStmt.init.init ||
    forStmt.init.init.kind !== 'number' ||
    (forStmt.init.init.value !== 0 && forStmt.init.init.value !== 1)
  ) {
    return null;
  }

  // Check condition: `i <= n` or `i < n`
  if (!forStmt.condition || forStmt.condition.kind !== 'binary') return null;
  const { op, left, right } = forStmt.condition;
  if ((op !== '<=' && op !== '<') || left.kind !== 'ident' || left.name !== iterVar) {
    return null;
  }

  // Check step: `i += 1`
  if (
    !forStmt.step ||
    forStmt.step.kind !== 'assign' ||
    forStmt.step.target.kind !== 'var' ||
    forStmt.step.target.name !== iterVar ||
    forStmt.step.op !== '+=' ||
    forStmt.step.value.kind !== 'number' ||
    forStmt.step.value.value !== 1
  ) {
    return null;
  }

  // Check body: single statement `total += i` or `total = total + i`
  if (forStmt.body.length !== 1) return null;
  const bodyStmt = forStmt.body[0]!;
  if (bodyStmt.kind !== 'assign' || bodyStmt.target.kind !== 'var' || bodyStmt.target.name !== targetVar) {
    return null;
  }
  const isAddIter =
    (bodyStmt.op === '+=' && bodyStmt.value.kind === 'ident' && bodyStmt.value.name === iterVar) ||
    (bodyStmt.op === '=' &&
      bodyStmt.value.kind === 'binary' &&
      bodyStmt.value.op === '+' &&
      ((bodyStmt.value.left.kind === 'ident' &&
        bodyStmt.value.left.name === targetVar &&
        bodyStmt.value.right.kind === 'ident' &&
        bodyStmt.value.right.name === iterVar) ||
        (bodyStmt.value.right.kind === 'ident' &&
          bodyStmt.value.right.name === targetVar &&
          bodyStmt.value.left.kind === 'ident' &&
          bodyStmt.value.left.name === iterVar)));

  if (!isAddIter) return null;

  return {
    kind: 'closed_form_sum',
    targetVar,
    limitExpr: right,
    inclusive: op === '<=',
    line: forStmt.line,
  };
}

/**
 * Recognizes Kernighan popcount loop (`while (x != 0) { x &= x - 1; count += 1; }`)
 * or shift-and-mask popcount loop at -O3 and lowers to hardware popcnt intrinsic.
 */
function tryDetectPopcntLoop(
  prevStmt: StatementNode | undefined,
  whileStmt: Extract<StatementNode, { kind: 'while' }>,
): Extract<StatementNode, { kind: 'popcnt_intrinsic' }> | null {
  if (!prevStmt || prevStmt.kind !== 'var_decl') return null;
  if (!prevStmt.init || prevStmt.init.kind !== 'number' || prevStmt.init.value !== 0) return null;
  const targetVar = prevStmt.name;

  // Condition: `x != 0` or `x`
  let srcVar: string | null = null;
  if (whileStmt.condition.kind === 'ident') {
    srcVar = whileStmt.condition.name;
  } else if (
    whileStmt.condition.kind === 'binary' &&
    whileStmt.condition.op === '!=' &&
    whileStmt.condition.left.kind === 'ident' &&
    whileStmt.condition.right.kind === 'number' &&
    whileStmt.condition.right.value === 0
  ) {
    srcVar = whileStmt.condition.left.name;
  }
  if (!srcVar || whileStmt.body.length !== 2) return null;

  const hasKernighanClear = whileStmt.body.some(
    (s) =>
      s.kind === 'assign' &&
      s.target.kind === 'var' &&
      s.target.name === srcVar &&
      s.op === '&=' &&
      s.value.kind === 'binary' &&
      s.value.op === '-' &&
      s.value.left.kind === 'ident' &&
      s.value.left.name === srcVar &&
      s.value.right.kind === 'number' &&
      s.value.right.value === 1,
  );

  const hasCountInc = whileStmt.body.some(
    (s) =>
      s.kind === 'assign' &&
      s.target.kind === 'var' &&
      s.target.name === targetVar &&
      s.op === '+=' &&
      s.value.kind === 'number' &&
      s.value.value === 1,
  );

  if (hasKernighanClear && hasCountInc) {
    return {
      kind: 'popcnt_intrinsic',
      targetVar,
      srcExpr: { kind: 'ident', name: srcVar, line: whileStmt.line },
      line: whileStmt.line,
    };
  }

  // Also detect `count += x & 1; x >>= 1;`
  const hasBitTest = whileStmt.body.some(
    (s) =>
      s.kind === 'assign' &&
      s.target.kind === 'var' &&
      s.target.name === targetVar &&
      s.op === '+=' &&
      s.value.kind === 'binary' &&
      s.value.op === '&' &&
      s.value.left.kind === 'ident' &&
      s.value.left.name === srcVar &&
      s.value.right.kind === 'number' &&
      s.value.right.value === 1,
  );
  const hasShift = whileStmt.body.some(
    (s) =>
      s.kind === 'assign' &&
      s.target.kind === 'var' &&
      s.target.name === srcVar &&
      s.op === '>>=' &&
      s.value.kind === 'number' &&
      s.value.value === 1,
  );

  if (hasBitTest && hasShift) {
    return {
      kind: 'popcnt_intrinsic',
      targetVar,
      srcExpr: { kind: 'ident', name: srcVar, line: whileStmt.line },
      line: whileStmt.line,
    };
  }

  return null;
}

/**
 * Recognizes `for (int i = 0; i < n; i++) acc += a[i] * b[i];` for -O3 SIMD vectorization.
 */
function tryDetectSimdDotProduct(
  forStmt: Extract<StatementNode, { kind: 'for' }>,
): Extract<StatementNode, { kind: 'simd_dot_loop' }> | null {
  if (!forStmt.init || forStmt.init.kind !== 'var_decl') return null;
  if (!forStmt.init.init || forStmt.init.init.kind !== 'number' || forStmt.init.init.value !== 0) {
    return null;
  }
  const iterVar = forStmt.init.name;

  if (
    !forStmt.condition ||
    forStmt.condition.kind !== 'binary' ||
    forStmt.condition.op !== '<' ||
    forStmt.condition.left.kind !== 'ident' ||
    forStmt.condition.left.name !== iterVar
  ) {
    return null;
  }

  if (
    !forStmt.step ||
    forStmt.step.kind !== 'assign' ||
    forStmt.step.target.kind !== 'var' ||
    forStmt.step.target.name !== iterVar ||
    forStmt.step.op !== '+=' ||
    forStmt.step.value.kind !== 'number' ||
    forStmt.step.value.value !== 1
  ) {
    return null;
  }

  if (forStmt.body.length !== 1) return null;
  const s = forStmt.body[0]!;
  if (
    s.kind === 'assign' &&
    s.target.kind === 'var' &&
    s.op === '+=' &&
    s.value.kind === 'binary' &&
    s.value.op === '*' &&
    s.value.left.kind === 'index' &&
    s.value.right.kind === 'index' &&
    s.value.left.index.kind === 'ident' &&
    s.value.left.index.name === iterVar &&
    s.value.right.index.kind === 'ident' &&
    s.value.right.index.name === iterVar
  ) {
    return {
      kind: 'simd_dot_loop',
      accVar: s.target.name,
      leftArr: s.value.left.array,
      rightArr: s.value.right.array,
      lenExpr: forStmt.condition.right,
      unrollFactor: 4,
      line: forStmt.line,
    };
  }
  return null;
}

/**
 * Recognizes if-conversion opportunities:
 *   if (cond) x = exprA; else x = exprB;  -> cmov_select
 *   if (cond) x = exprA; else y = exprB;  -> two cmov_selects (binary search branchless!)
 */
function tryIfConversion(
  stmt: Extract<StatementNode, { kind: 'if' }>,
): Extract<StatementNode, { kind: 'cmov_select' }>[] | null {
  if (stmt.thenBranch.length !== 1 || stmt.elseBranch.length !== 1) return null;
  const t = stmt.thenBranch[0]!;
  const e = stmt.elseBranch[0]!;
  if (
    t.kind !== 'assign' ||
    e.kind !== 'assign' ||
    t.op !== '=' ||
    e.op !== '=' ||
    t.target.kind !== 'var' ||
    e.target.kind !== 'var'
  ) {
    return null;
  }
  if (!isPureExpr(stmt.condition) || !isPureExpr(t.value) || !isPureExpr(e.value)) {
    return null;
  }

  if (t.target.name === e.target.name) {
    return [
      {
        kind: 'cmov_select',
        targetVar: t.target.name,
        cond: stmt.condition,
        thenExpr: t.value,
        elseExpr: e.value,
        line: stmt.line,
      },
    ];
  }

  // Dual-variable branchless update (classic binary search: lo = mid+1 vs hi = mid-1)
  return [
    {
      kind: 'cmov_select',
      targetVar: t.target.name,
      cond: stmt.condition,
      thenExpr: t.value,
      elseExpr: { kind: 'ident', name: t.target.name, line: t.line },
      line: t.line,
    },
    {
      kind: 'cmov_select',
      targetVar: e.target.name,
      cond: stmt.condition,
      thenExpr: { kind: 'ident', name: e.target.name, line: e.line },
      elseExpr: e.value,
      line: e.line,
    },
  ];
}

/**
 * Recognizes self tail-recursion:
 *   if (cond) return baseExpr;
 *   return fn(nextArg0, nextArg1, ...);
 */
function tryDetectTailCall(
  fn: FunctionNode,
  stmts: readonly StatementNode[],
): Extract<StatementNode, { kind: 'tail_call_loop' }> | null {
  if (stmts.length !== 2) return null;
  const first = stmts[0]!;
  const second = stmts[1]!;

  if (
    first.kind === 'if' &&
    first.elseBranch.length === 0 &&
    first.thenBranch.length === 1 &&
    first.thenBranch[0]!.kind === 'return' &&
    first.thenBranch[0]!.value !== null &&
    second.kind === 'return' &&
    second.value?.kind === 'call' &&
    second.value.callee === fn.name &&
    second.value.args.length === fn.params.length
  ) {
    return {
      kind: 'tail_call_loop',
      fnName: fn.name,
      paramNames: fn.params.map((p) => p.name),
      cond: first.condition,
      baseReturn: first.thenBranch[0]!.value,
      nextArgs: second.value.args,
      line: second.line,
    };
  }
  return null;
}

function optimizeStatements(
  stmts: readonly StatementNode[],
  optLevel: OptLevel,
  constEnv: Map<string, number>,
  remarks: OptimizationRemark[],
): StatementNode[] {
  const out: StatementNode[] = [];

  for (let idx = 0; idx < stmts.length; idx += 1) {
    const stmt = stmts[idx]!;

    switch (stmt.kind) {
      case 'var_decl': {
        const init = stmt.init ? optimizeExpr(stmt.init, constEnv, remarks) : null;
        if (init && init.kind === 'number') {
          constEnv.set(stmt.name, init.value);
        } else {
          constEnv.delete(stmt.name);
        }
        out.push({ ...stmt, init });
        break;
      }

      case 'assign': {
        const value = optimizeExpr(stmt.value, constEnv, remarks);
        if (stmt.target.kind === 'var') {
          if (stmt.op === '=' && value.kind === 'number') {
            constEnv.set(stmt.target.name, value.value);
          } else {
            constEnv.delete(stmt.target.name);
          }
        }
        out.push({
          ...stmt,
          target:
            stmt.target.kind === 'index'
              ? {
                  ...stmt.target,
                  index: optimizeExpr(stmt.target.index, constEnv, remarks),
                }
              : stmt.target,
          value,
        });
        break;
      }

      case 'return': {
        const value = stmt.value ? optimizeExpr(stmt.value, constEnv, remarks) : null;
        out.push({ ...stmt, value });
        // Dead-code elimination for unreachable statements after return
        if (idx < stmts.length - 1) {
          remarks.push({
            pass: 'dce',
            line: stmts[idx + 1]!.line,
            summary: `Eliminated ${stmts.length - 1 - idx} unreachable statement(s) after \`return\``,
            impact: 'medium',
          });
        }
        return out;
      }

      case 'break':
      case 'continue': {
        out.push(stmt);
        return out;
      }

      case 'if': {
        const condition = optimizeExpr(stmt.condition, constEnv, remarks);
        // Constant branch pruning
        if (condition.kind === 'number') {
          const chosen = condition.value !== 0 ? stmt.thenBranch : stmt.elseBranch;
          remarks.push({
            pass: 'const-branch',
            line: stmt.line,
            summary: `Pruned constant branch \`if (${condition.value})\` — kept only ${condition.value !== 0 ? 'then' : 'else'} path`,
            impact: 'high',
          });
          const inlined = optimizeStatements(chosen, optLevel, constEnv, remarks);
          out.push(...inlined);
          break;
        }

        const writtenInIf = new Set<string>();
        collectWrittenVars(stmt.thenBranch, writtenInIf);
        collectWrittenVars(stmt.elseBranch, writtenInIf);
        for (const w of writtenInIf) constEnv.delete(w);

        const thenBranch = optimizeStatements(stmt.thenBranch, optLevel, new Map(constEnv), remarks);
        const elseBranch = optimizeStatements(stmt.elseBranch, optLevel, new Map(constEnv), remarks);
        const optimizedIf: Extract<StatementNode, { kind: 'if' }> = {
          ...stmt,
          condition,
          thenBranch,
          elseBranch,
        };

        // Branchless if-conversion (cmov / csel / select)
        const cmovs = tryIfConversion(optimizedIf);
        if (cmovs) {
          remarks.push({
            pass: 'if-conv',
            line: stmt.line,
            summary: `Converted branchy \`if/else\` into branchless conditional select (\`cmov\` / \`csel\`)`,
            impact: 'high',
          });
          out.push(...cmovs);
        } else {
          out.push(optimizedIf);
        }
        break;
      }

      case 'while': {
        const writtenInLoop = new Set<string>();
        collectWrittenVars(stmt.body, writtenInLoop);
        for (const w of writtenInLoop) constEnv.delete(w);

        const condition = optimizeExpr(stmt.condition, constEnv, remarks);
        if (condition.kind === 'number' && condition.value === 0) {
          remarks.push({
            pass: 'dce',
            line: stmt.line,
            summary: 'Eliminated dead `while (0)` loop',
            impact: 'high',
          });
          break;
        }

        const body = optimizeStatements(stmt.body, optLevel, new Map(constEnv), remarks);
        const optimizedWhile: Extract<StatementNode, { kind: 'while' }> = {
          ...stmt,
          condition,
          body,
        };

        // At -O3, lower Kernighan popcount loop to hardware popcnt intrinsic
        if (optLevel === 'O3') {
          const popcnt = tryDetectPopcntLoop(out[out.length - 1], optimizedWhile);
          if (popcnt) {
            out.pop(); // Replace `count = 0` + loop with hardware popcnt
            remarks.push({
              pass: 'idiom-popcnt',
              line: stmt.line,
              summary: 'Recognized bit-counting loop idiom and lowered to hardware `popcnt` / NEON `cnt`',
              impact: 'high',
            });
            out.push(popcnt);
            break;
          }
        }

        out.push(optimizedWhile);
        break;
      }

      case 'for': {
        const writtenInLoop = new Set<string>();
        if (stmt.init) collectWrittenVars([stmt.init], writtenInLoop);
        if (stmt.step) collectWrittenVars([stmt.step], writtenInLoop);
        collectWrittenVars(stmt.body, writtenInLoop);
        for (const w of writtenInLoop) constEnv.delete(w);

        const init = stmt.init
          ? optimizeStatements([stmt.init], optLevel, new Map(), remarks)[0] ?? null
          : null;
        const loopEnv = new Map(constEnv);
        if (init?.kind === 'var_decl') loopEnv.delete(init.name);
        const condition = stmt.condition ? optimizeExpr(stmt.condition, loopEnv, remarks) : null;
        const step = stmt.step
          ? optimizeStatements([stmt.step], optLevel, new Map(loopEnv), remarks)[0] ?? null
          : null;
        const body = optimizeStatements(stmt.body, optLevel, new Map(loopEnv), remarks);

        const optimizedFor: Extract<StatementNode, { kind: 'for' }> = {
          ...stmt,
          init,
          condition,
          step,
          body,
        };

        // Gauss O(1) arithmetic progression collapse at -O2 & -O3
        const closedForm = tryDetectClosedFormSum(out[out.length - 1], optimizedFor);
        if (closedForm) {
          out.pop(); // Replace `total = 0` + loop with closed-form O(1) formula
          remarks.push({
            pass: 'gauss-o1',
            line: stmt.line,
            summary: `Collapsed O(n) induction loop into O(1) Gauss closed-form arithmetic progression`,
            impact: 'high',
          });
          out.push(closedForm);
          break;
        }

        // -O3 SIMD vectorization for dot-product loops
        if (optLevel === 'O3') {
          const simdDot = tryDetectSimdDotProduct(optimizedFor);
          if (simdDot) {
            remarks.push({
              pass: 'simd-4x',
              line: stmt.line,
              summary: `Auto-vectorized dot-product loop into 4-wide 128-bit SIMD (\`pmulld\`/\`paddd\` / NEON \`mla.4s\` / \`i32x4\`) + scalar tail`,
              impact: 'high',
            });
            out.push(simdDot);
            break;
          }

          // General counted loop 2x unrolling hint at -O3
          if (
            optimizedFor.init?.kind === 'var_decl' &&
            optimizedFor.init.init?.kind === 'number' &&
            optimizedFor.init.init.value === 0 &&
            optimizedFor.condition?.kind === 'binary' &&
            (optimizedFor.condition.op === '<' || optimizedFor.condition.op === '<=') &&
            optimizedFor.condition.left.kind === 'ident' &&
            optimizedFor.condition.left.name === optimizedFor.init.name &&
            optimizedFor.step?.kind === 'assign' &&
            optimizedFor.step.op === '+=' &&
            optimizedFor.step.value.kind === 'number' &&
            optimizedFor.step.value.value === 1 &&
            optimizedFor.body.length > 0 &&
            optimizedFor.body.length <= 4
          ) {
            remarks.push({
              pass: 'loop-unroll',
              line: stmt.line,
              summary: `Unrolled counted loop 2x at -O3 to reduce loop-control branch overhead`,
              impact: 'medium',
            });
            out.push({
              kind: 'unrolled_loop',
              iterVar: optimizedFor.init.name,
              limitExpr: optimizedFor.condition.right,
              inclusive: optimizedFor.condition.op === '<=',
              factor: 2,
              body: optimizedFor.body,
              line: optimizedFor.line,
            });
            break;
          }
        }

        out.push(optimizedFor);
        break;
      }

      case 'expr': {
        const expr = optimizeExpr(stmt.expr, constEnv, remarks);
        if (isPureExpr(expr)) {
          remarks.push({
            pass: 'dce',
            line: stmt.line,
            summary: 'Eliminated pure expression statement with no side effects',
            impact: 'info',
          });
          break;
        }
        out.push({ ...stmt, expr });
        break;
      }

      default:
        out.push(stmt);
        break;
    }
  }

  return out;
}

function eliminateDeadLocalDecls(
  stmts: readonly StatementNode[],
  remarks: OptimizationRemark[],
): StatementNode[] {
  const reads = new Set<string>();
  collectStmtReads(stmts, reads);

  return stmts.filter((stmt) => {
    if (stmt.kind === 'var_decl' && !reads.has(stmt.name) && (!stmt.init || isPureExpr(stmt.init))) {
      remarks.push({
        pass: 'dead-var',
        line: stmt.line,
        summary: `Eliminated unused local variable \`${stmt.name}\``,
        impact: 'medium',
      });
      return false;
    }
    return true;
  });
}

function optimizeFunction(
  fn: FunctionNode,
  optLevel: OptLevel,
  remarks: OptimizationRemark[],
): FunctionNode {
  if (optLevel === 'O0') return fn;

  // Pre-scan variables written inside loops or conditionals so we don't wrongly propagate
  const constEnv = new Map<string, number>();
  let body = optimizeStatements(fn.body, optLevel, constEnv, remarks);

  // Tail-call elimination (TCO)
  const tailLoop = tryDetectTailCall(fn, body);
  if (tailLoop) {
    remarks.push({
      pass: 'tco',
      line: tailLoop.line,
      summary: `Eliminated tail-recursive call to \`${fn.name}\` into a zero-stack jump loop`,
      impact: 'high',
    });
    body = [tailLoop];
  }

  // Eliminate unused pure local declarations after constant propagation
  body = eliminateDeadLocalDecls(body, remarks);

  return {
    ...fn,
    body,
  };
}

export function optimizeProgram(program: ProgramNode, optLevel: OptLevel): OptimizeResult {
  const remarks: OptimizationRemark[] = [];
  if (optLevel === 'O0') {
    return { program, remarks };
  }
  const functions = program.functions.map((fn) => optimizeFunction(fn, optLevel, remarks));
  return {
    program: { functions },
    remarks,
  };
}
