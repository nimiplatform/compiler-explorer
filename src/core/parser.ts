import { tokenize, type Token } from './lexer';
import type {
  AssignOp,
  BinaryOp,
  CompileDiagnostic,
  ExprNode,
  FunctionNode,
  ParamNode,
  ProgramNode,
  StatementNode,
} from './types';

const TYPE_KEYWORDS = new Set([
  'int',
  'unsigned',
  'signed',
  'long',
  'short',
  'char',
  'void',
  'bool',
  'auto',
  'const',
  'static',
  'inline',
  'constexpr',
  'extern',
  'restrict',
  'register',
  'volatile',
  'uint8_t',
  'uint16_t',
  'uint32_t',
  'uint64_t',
  'int8_t',
  'int16_t',
  'int32_t',
  'int64_t',
  'size_t',
  'ssize_t',
  'ptrdiff_t',
  'i8',
  'i16',
  'i32',
  'i64',
  'u8',
  'u16',
  'u32',
  'u64',
  'usize',
  'isize',
]);

const ASSIGN_OPS = new Set<AssignOp>([
  '=',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '<<=',
  '>>=',
  '&=',
  '|=',
  '^=',
]);

export interface ParseResult {
  readonly program: ProgramNode;
  readonly diagnostics: readonly CompileDiagnostic[];
}

class Parser {
  private readonly tokens: readonly Token[];
  private pos = 0;
  readonly diagnostics: CompileDiagnostic[] = [];

  constructor(tokens: readonly Token[]) {
    this.tokens = tokens;
  }

  private peek(offset = 0): Token {
    const idx = this.pos + offset;
    return this.tokens[idx] ?? this.tokens[this.tokens.length - 1]!;
  }

  private advance(): Token {
    const tok = this.peek();
    if (tok.kind !== 'eof') this.pos += 1;
    return tok;
  }

  private match(value: string): boolean {
    if (this.peek().value === value) {
      this.advance();
      return true;
    }
    return false;
  }

  private expect(value: string, context: string): Token {
    const tok = this.peek();
    if (tok.value === value) {
      return this.advance();
    }
    this.diagnostics.push({
      severity: 'error',
      line: tok.line,
      message: `Expected '${value}' ${context}, found '${tok.value || 'end of file'}'`,
    });
    return tok;
  }

  parseProgram(): ProgramNode {
    const functions: FunctionNode[] = [];
    let guard = 0;

    while (this.peek().kind !== 'eof' && guard < 2000) {
      guard += 1;
      const tok = this.peek();

      // Skip `using namespace std;`
      if (tok.value === 'using') {
        while (this.peek().kind !== 'eof' && this.peek().value !== ';') {
          this.advance();
        }
        this.match(';');
        continue;
      }

      // Skip stray semicolons
      if (tok.value === ';') {
        this.advance();
        continue;
      }

      const fn = this.parseFunction();
      if (fn) {
        functions.push(fn);
      } else {
        // Recover to next top-level token
        this.advance();
      }
    }

    if (functions.length === 0 && this.diagnostics.length === 0) {
      this.diagnostics.push({
        severity: 'error',
        line: 1,
        message: 'No function definition found. Define a C, C++, or Rust-like function such as `int square(int x) { return x * x; }`.',
      });
    }

    return { functions };
  }

  private parseFunction(): FunctionNode | null {
    const startTok = this.peek();

    // Rust-style function: [pub] fn name(a: i32, b: &[i32]) -> i32 { ... }
    if (startTok.value === 'pub' || startTok.value === 'fn') {
      this.match('pub');
      if (!this.match('fn')) return null;
      const nameTok = this.advance();
      const name = nameTok.value || 'anonymous';
      this.expect('(', `after function name '${name}'`);
      const params = this.parseRustParams();
      this.expect(')', `after parameters of '${name}'`);
      let returnType = 'void';
      if (this.match('->')) {
        returnType = this.parseTypeSpec().typeName;
      }
      const { body, endLine } = this.parseBlock(true);
      return {
        name,
        returnType,
        params,
        body,
        line: startTok.line,
        endLine,
      };
    }

    // C / C++ style function: [modifiers] returnType name(params) [noexcept] { ... }
    if (!this.isTypeStart(this.peek())) {
      this.diagnostics.push({
        severity: 'error',
        line: startTok.line,
        message: `Unexpected token '${startTok.value}' at top level; expected a function return type or 'fn'.`,
      });
      return null;
    }

    const retSpec = this.parseTypeSpec();
    const nameTok = this.peek();
    if (nameTok.kind !== 'ident') {
      this.diagnostics.push({
        severity: 'error',
        line: nameTok.line,
        message: `Expected function name after type '${retSpec.typeName}', found '${nameTok.value || 'EOF'}'.`,
      });
      return null;
    }
    this.advance();
    const name = nameTok.value;

    // Forward declaration or global variable: skip gracefully
    if (!this.match('(')) {
      while (this.peek().kind !== 'eof' && this.peek().value !== ';') {
        this.advance();
      }
      this.match(';');
      return null;
    }

    const params = this.parseCParams();
    this.expect(')', `after parameters of '${name}'`);
    this.match('const');
    this.match('noexcept');

    // Forward prototype ending in `;`
    if (this.match(';')) {
      return null;
    }

    const { body, endLine } = this.parseBlock(false);
    return {
      name,
      returnType: retSpec.typeName,
      params,
      body,
      line: startTok.line,
      endLine,
    };
  }

  private isTypeStart(tok: Token): boolean {
    return tok.kind === 'keyword' && TYPE_KEYWORDS.has(tok.value);
  }

  private parseTypeSpec(): { typeName: string; isPointer: boolean } {
    const parts: string[] = [];
    let isPointer = false;

    while (this.peek().kind === 'keyword' && TYPE_KEYWORDS.has(this.peek().value)) {
      parts.push(this.advance().value);
    }

    // Handle Rust slice/ref syntax: &[i32] or &mut [i32]
    if (this.match('&')) {
      isPointer = true;
      this.match('mut');
      if (this.match('[')) {
        const inner = this.parseTypeSpec();
        this.match(']');
        return { typeName: `${inner.typeName}*`, isPointer: true };
      }
    }

    while (this.peek().value === '*' || this.peek().value === '&' || this.peek().value === 'const' || this.peek().value === 'restrict') {
      const t = this.advance().value;
      if (t === '*' || t === '&') isPointer = true;
      parts.push(t);
    }

    return {
      typeName: parts.join(' ') || 'int',
      isPointer,
    };
  }

  private parseCParams(): ParamNode[] {
    const params: ParamNode[] = [];
    if (this.peek().value === ')') return params;
    if (this.peek().value === 'void' && this.peek(1).value === ')') {
      this.advance();
      return params;
    }

    while (this.peek().kind !== 'eof' && this.peek().value !== ')') {
      const startLine = this.peek().line;
      const spec = this.parseTypeSpec();
      let isPointer = spec.isPointer;
      let name = `arg${params.length}`;
      if (this.peek().kind === 'ident') {
        name = this.advance().value;
      }
      if (this.match('[')) {
        isPointer = true;
        while (this.peek().kind !== 'eof' && this.peek().value !== ']') {
          this.advance();
        }
        this.match(']');
      }
      params.push({
        name,
        typeName: spec.typeName,
        isPointer,
        line: startLine,
      });
      if (!this.match(',')) break;
    }

    return params;
  }

  private parseRustParams(): ParamNode[] {
    const params: ParamNode[] = [];
    if (this.peek().value === ')') return params;

    while (this.peek().kind !== 'eof' && this.peek().value !== ')') {
      const startLine = this.peek().line;
      this.match('mut');
      const nameTok = this.advance();
      let typeName = 'i32';
      let isPointer = false;
      if (this.match(':')) {
        const spec = this.parseTypeSpec();
        typeName = spec.typeName;
        isPointer = spec.isPointer;
      }
      params.push({
        name: nameTok.value || `arg${params.length}`,
        typeName,
        isPointer,
        line: startLine,
      });
      if (!this.match(',')) break;
    }

    return params;
  }

  private parseBlock(allowImplicitReturn = false): {
    body: StatementNode[];
    endLine: number;
  } {
    const open = this.expect('{', 'to start block');
    const body: StatementNode[] = [];
    let guard = 0;

    while (this.peek().kind !== 'eof' && this.peek().value !== '}' && guard < 4000) {
      guard += 1;
      const stmt = this.parseStatement();
      if (stmt) body.push(stmt);
    }

    const close = this.expect('}', 'to close block');

    // Rust-style trailing expression becomes implicit return
    if (allowImplicitReturn && body.length > 0) {
      const last = body[body.length - 1]!;
      if (last.kind === 'expr') {
        body[body.length - 1] = {
          kind: 'return',
          value: last.expr,
          line: last.line,
        };
      }
    }

    return { body, endLine: close.line || open.line };
  }

  private parseStatementOrBlock(): StatementNode[] {
    if (this.peek().value === '{') {
      return this.parseBlock(false).body;
    }
    const single = this.parseStatement();
    return single ? [single] : [];
  }

  private parseStatement(): StatementNode | null {
    const tok = this.peek();
    if (tok.kind === 'eof' || tok.value === '}') return null;

    if (tok.value === ';') {
      this.advance();
      return null;
    }

    if (tok.value === 'return') {
      this.advance();
      if (this.match(';')) {
        return { kind: 'return', value: null, line: tok.line };
      }
      const value = this.parseExpr();
      this.match(';');
      return { kind: 'return', value, line: tok.line };
    }

    if (tok.value === 'break') {
      this.advance();
      this.match(';');
      return { kind: 'break', line: tok.line };
    }

    if (tok.value === 'continue') {
      this.advance();
      this.match(';');
      return { kind: 'continue', line: tok.line };
    }

    if (tok.value === 'if') {
      return this.parseIf();
    }

    if (tok.value === 'while') {
      return this.parseWhile();
    }

    if (tok.value === 'for') {
      return this.parseFor();
    }

    // Rust `let [mut] x [: type] = expr;`
    if (tok.value === 'let') {
      return this.parseRustLet();
    }

    // C/C++ variable declaration
    if (this.isTypeStart(tok)) {
      return this.parseVarDecl(true);
    }

    return this.parseAssignOrExpr(true);
  }

  private parseRustLet(): StatementNode {
    const startLine = this.advance().line;
    this.match('mut');
    const nameTok = this.advance();
    let typeName = 'i32';
    if (this.match(':')) {
      typeName = this.parseTypeSpec().typeName;
    }
    let init: ExprNode | null = null;
    if (this.match('=')) {
      init = this.parseExpr();
    }
    this.match(';');
    return {
      kind: 'var_decl',
      name: nameTok.value || 'tmp',
      typeName,
      init,
      line: startLine,
    };
  }

  private parseVarDecl(consumeSemi: boolean): StatementNode {
    const startLine = this.peek().line;
    const spec = this.parseTypeSpec();
    const nameTok = this.advance();
    let init: ExprNode | null = null;
    if (this.match('=')) {
      init = this.parseExpr();
    }
    if (consumeSemi) this.match(';');
    return {
      kind: 'var_decl',
      name: nameTok.value || 'v',
      typeName: spec.typeName,
      init,
      line: startLine,
    };
  }

  private parseIf(): StatementNode {
    const startLine = this.advance().line;
    const hasParen = this.match('(');
    const condition = this.parseExpr();
    if (hasParen) this.expect(')', "after 'if' condition");
    const thenBranch = this.parseStatementOrBlock();
    let elseBranch: StatementNode[] = [];
    if (this.match('else')) {
      elseBranch = this.parseStatementOrBlock();
    }
    return {
      kind: 'if',
      condition,
      thenBranch,
      elseBranch,
      line: startLine,
    };
  }

  private parseWhile(): StatementNode {
    const startLine = this.advance().line;
    const hasParen = this.match('(');
    const condition = this.parseExpr();
    if (hasParen) this.expect(')', "after 'while' condition");
    const body = this.parseStatementOrBlock();
    return {
      kind: 'while',
      condition,
      body,
      line: startLine,
    };
  }

  private parseFor(): StatementNode {
    const startLine = this.advance().line;
    this.expect('(', "after 'for'");

    let init: StatementNode | null = null;
    if (this.peek().value !== ';') {
      if (this.peek().value === 'let') {
        init = this.parseRustLet();
      } else if (this.isTypeStart(this.peek())) {
        init = this.parseVarDecl(false);
        this.expect(';', "after 'for' initializer");
      } else {
        init = this.parseAssignOrExpr(false);
        this.expect(';', "after 'for' initializer");
      }
    } else {
      this.advance();
    }

    let condition: ExprNode | null = null;
    if (this.peek().value !== ';') {
      condition = this.parseExpr();
    }
    this.expect(';', "after 'for' condition");

    let step: StatementNode | null = null;
    if (this.peek().value !== ')') {
      step = this.parseAssignOrExpr(false);
    }
    this.expect(')', "after 'for' clause");

    const body = this.parseStatementOrBlock();
    return {
      kind: 'for',
      init,
      condition,
      step,
      body,
      line: startLine,
    };
  }

  private parseAssignOrExpr(consumeSemi: boolean): StatementNode {
    const startLine = this.peek().line;

    // Prefix ++x / --x as statement
    if (
      (this.peek().value === '++' || this.peek().value === '--') &&
      this.peek(1).kind === 'ident'
    ) {
      const op = this.advance().value;
      const name = this.advance().value;
      if (consumeSemi) this.match(';');
      return {
        kind: 'assign',
        target: { kind: 'var', name },
        op: op === '++' ? '+=' : '-=',
        value: { kind: 'number', value: 1, line: startLine },
        line: startLine,
      };
    }

    const expr = this.parseExpr();

    // Assignment target: ident or arr[idx]
    if (
      (expr.kind === 'ident' || expr.kind === 'index') &&
      ASSIGN_OPS.has(this.peek().value as AssignOp)
    ) {
      const op = this.advance().value as AssignOp;
      const value = this.parseExpr();
      if (consumeSemi) this.match(';');
      return {
        kind: 'assign',
        target:
          expr.kind === 'ident'
            ? { kind: 'var', name: expr.name }
            : { kind: 'index', array: expr.array, index: expr.index },
        op,
        value,
        line: startLine,
      };
    }

    // Postfix x++ / x--
    if (
      expr.kind === 'ident' &&
      (this.peek().value === '++' || this.peek().value === '--')
    ) {
      const op = this.advance().value;
      if (consumeSemi) this.match(';');
      return {
        kind: 'assign',
        target: { kind: 'var', name: expr.name },
        op: op === '++' ? '+=' : '-=',
        value: { kind: 'number', value: 1, line: startLine },
        line: startLine,
      };
    }

    if (consumeSemi) this.match(';');
    return { kind: 'expr', expr, line: startLine };
  }

  // Operator precedence climbing
  private parseExpr(): ExprNode {
    return this.parseTernary();
  }

  private parseTernary(): ExprNode {
    const cond = this.parseLogicalOr();
    if (this.match('?')) {
      const thenExpr = this.parseExpr();
      this.expect(':', 'in ternary expression');
      const elseExpr = this.parseTernary();
      return {
        kind: 'ternary',
        cond,
        thenExpr,
        elseExpr,
        line: cond.line,
      };
    }
    return cond;
  }

  private parseLogicalOr(): ExprNode {
    let left = this.parseLogicalAnd();
    while (this.peek().value === '||') {
      const op = this.advance().value as BinaryOp;
      const right = this.parseLogicalAnd();
      left = { kind: 'binary', op, left, right, line: left.line };
    }
    return left;
  }

  private parseLogicalAnd(): ExprNode {
    let left = this.parseBitOr();
    while (this.peek().value === '&&') {
      const op = this.advance().value as BinaryOp;
      const right = this.parseBitOr();
      left = { kind: 'binary', op, left, right, line: left.line };
    }
    return left;
  }

  private parseBitOr(): ExprNode {
    let left = this.parseBitXor();
    while (this.peek().value === '|') {
      const op = this.advance().value as BinaryOp;
      const right = this.parseBitXor();
      left = { kind: 'binary', op, left, right, line: left.line };
    }
    return left;
  }

  private parseBitXor(): ExprNode {
    let left = this.parseBitAnd();
    while (this.peek().value === '^') {
      const op = this.advance().value as BinaryOp;
      const right = this.parseBitAnd();
      left = { kind: 'binary', op, left, right, line: left.line };
    }
    return left;
  }

  private parseBitAnd(): ExprNode {
    let left = this.parseEquality();
    while (this.peek().value === '&') {
      const op = this.advance().value as BinaryOp;
      const right = this.parseEquality();
      left = { kind: 'binary', op, left, right, line: left.line };
    }
    return left;
  }

  private parseEquality(): ExprNode {
    let left = this.parseRelational();
    while (this.peek().value === '==' || this.peek().value === '!=') {
      const op = this.advance().value as BinaryOp;
      const right = this.parseRelational();
      left = { kind: 'binary', op, left, right, line: left.line };
    }
    return left;
  }

  private parseRelational(): ExprNode {
    let left = this.parseShift();
    while (
      this.peek().value === '<' ||
      this.peek().value === '<=' ||
      this.peek().value === '>' ||
      this.peek().value === '>='
    ) {
      const op = this.advance().value as BinaryOp;
      const right = this.parseShift();
      left = { kind: 'binary', op, left, right, line: left.line };
    }
    return left;
  }

  private parseShift(): ExprNode {
    let left = this.parseAdditive();
    while (this.peek().value === '<<' || this.peek().value === '>>') {
      const op = this.advance().value as BinaryOp;
      const right = this.parseAdditive();
      left = { kind: 'binary', op, left, right, line: left.line };
    }
    return left;
  }

  private parseAdditive(): ExprNode {
    let left = this.parseMultiplicative();
    while (this.peek().value === '+' || this.peek().value === '-') {
      const op = this.advance().value as BinaryOp;
      const right = this.parseMultiplicative();
      left = { kind: 'binary', op, left, right, line: left.line };
    }
    return left;
  }

  private parseMultiplicative(): ExprNode {
    let left = this.parseUnary();
    while (
      this.peek().value === '*' ||
      this.peek().value === '/' ||
      this.peek().value === '%'
    ) {
      const op = this.advance().value as BinaryOp;
      const right = this.parseUnary();
      left = { kind: 'binary', op, left, right, line: left.line };
    }
    return left;
  }

  private parseUnary(): ExprNode {
    const tok = this.peek();
    if (tok.value === '-' || tok.value === '~' || tok.value === '!') {
      this.advance();
      const operand = this.parseUnary();
      return {
        kind: 'unary',
        op: tok.value as '-' | '~' | '!',
        operand,
        line: tok.line,
      };
    }
    if (tok.value === '+') {
      this.advance();
      return this.parseUnary();
    }
    return this.parsePrimary();
  }

  private parsePrimary(): ExprNode {
    const tok = this.peek();

    if (tok.kind === 'number') {
      this.advance();
      return { kind: 'number', value: parseInt(tok.value, 10) | 0, line: tok.line };
    }

    if (tok.value === '(') {
      this.advance();
      // Handle C-style cast like `(int)x` or `(unsigned int)x`
      if (this.isTypeStart(this.peek())) {
        this.parseTypeSpec();
        this.expect(')', 'after type cast');
        return this.parseUnary();
      }
      const expr = this.parseExpr();
      this.expect(')', 'after parenthesized expression');
      return expr;
    }

    if (tok.kind === 'ident') {
      this.advance();
      // Function call
      if (this.match('(')) {
        const args: ExprNode[] = [];
        if (this.peek().value !== ')') {
          while (this.peek().kind !== 'eof' && this.peek().value !== ')') {
            args.push(this.parseExpr());
            if (!this.match(',')) break;
          }
        }
        this.expect(')', `after arguments to '${tok.value}'`);
        return { kind: 'call', callee: tok.value, args, line: tok.line };
      }

      // Array indexing `arr[idx]`
      if (this.match('[')) {
        const index = this.parseExpr();
        this.expect(']', `after index into '${tok.value}'`);
        return { kind: 'index', array: tok.value, index, line: tok.line };
      }

      return { kind: 'ident', name: tok.value, line: tok.line };
    }

    this.diagnostics.push({
      severity: 'error',
      line: tok.line,
      message: `Unexpected token '${tok.value || 'EOF'}' in expression.`,
    });
    if (tok.kind !== 'eof') this.advance();
    return { kind: 'number', value: 0, line: tok.line };
  }
}

export function parseSource(source: string): ParseResult {
  const tokens = tokenize(source);
  const parser = new Parser(tokens);
  const program = parser.parseProgram();
  return {
    program,
    diagnostics: parser.diagnostics,
  };
}
