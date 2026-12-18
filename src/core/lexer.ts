export type TokenKind =
  | 'keyword'
  | 'ident'
  | 'number'
  | 'op'
  | 'punct'
  | 'eof';

export interface Token {
  readonly kind: TokenKind;
  readonly value: string;
  readonly line: number;
  readonly col: number;
}

const KEYWORDS = new Set([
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
  'fn',
  'pub',
  'let',
  'mut',
  'for',
  'while',
  'if',
  'else',
  'return',
  'break',
  'continue',
  'true',
  'false',
  'using',
  'namespace',
  'noexcept',
]);

const THREE_CHAR_OPS = new Set(['<<=', '>>=']);
const TWO_CHAR_OPS = new Set([
  '==',
  '!=',
  '<=',
  '>=',
  '<<',
  '>>',
  '&&',
  '||',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '&=',
  '|=',
  '^=',
  '++',
  '--',
  '->',
  '::',
  '..',
]);
const ONE_CHAR_OPS = new Set(['+', '-', '*', '/', '%', '&', '|', '^', '~', '!', '<', '>', '=', '?']);
const PUNCT = new Set(['(', ')', '{', '}', '[', ']', ';', ',', ':']);

export function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  let col = 1;
  const len = source.length;

  const advance = (): string => {
    const ch = source[i++]!;
    if (ch === '\n') {
      line += 1;
      col = 1;
    } else {
      col += 1;
    }
    return ch;
  };

  while (i < len) {
    const ch = source[i]!;

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      advance();
      continue;
    }

    // Preprocessor directive (#include, #pragma, etc.)
    if (ch === '#') {
      while (i < len && source[i] !== '\n') {
        advance();
      }
      continue;
    }

    // Single-line comment
    if (ch === '/' && source[i + 1] === '/') {
      while (i < len && source[i] !== '\n') {
        advance();
      }
      continue;
    }

    // Multi-line comment
    if (ch === '/' && source[i + 1] === '*') {
      advance();
      advance();
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        advance();
      }
      if (i < len) {
        advance();
        advance();
      }
      continue;
    }

    // String / char literal (skip cleanly for extern "C" etc.)
    if (ch === '"' || ch === "'") {
      const quote = advance();
      let strVal = '';
      while (i < len && source[i] !== quote) {
        if (source[i] === '\\' && i + 1 < len) {
          advance();
          strVal += advance();
        } else {
          strVal += advance();
        }
      }
      if (i < len) advance();
      if (quote === "'" && strVal.length === 1) {
        tokens.push({ kind: 'number', value: String(strVal.charCodeAt(0)), line, col });
      }
      continue;
    }

    // Numbers: decimal, 0x hex, 0b binary, with optional U/L suffixes and _ separators
    if (ch >= '0' && ch <= '9') {
      const startLine = line;
      const startCol = col;
      let raw = '';
      if (ch === '0' && (source[i + 1] === 'x' || source[i + 1] === 'X')) {
        raw += advance();
        raw += advance();
        while (i < len && /[0-9a-fA-F_]/.test(source[i]!)) {
          const d = advance();
          if (d !== '_') raw += d;
        }
      } else if (ch === '0' && (source[i + 1] === 'b' || source[i + 1] === 'B')) {
        raw += advance();
        raw += advance();
        while (i < len && /[01_]/.test(source[i]!)) {
          const d = advance();
          if (d !== '_') raw += d;
        }
      } else {
        while (i < len && /[0-9_]/.test(source[i]!)) {
          const d = advance();
          if (d !== '_') raw += d;
        }
      }
      // Consume integer suffixes like u, ul, ull, i32, u32
      while (i < len && /[uUlL]/.test(source[i]!)) {
        advance();
      }
      if (source[i] === 'i' || source[i] === 'u') {
        const rest = source.slice(i, i + 4);
        const match = rest.match(/^(i|u)(8|16|32|64)/);
        if (match) {
          for (let k = 0; k < match[0].length; k += 1) advance();
        }
      }
      const parsedNum = raw.startsWith('0x') || raw.startsWith('0X')
        ? parseInt(raw.slice(2), 16)
        : raw.startsWith('0b') || raw.startsWith('0B')
          ? parseInt(raw.slice(2), 2)
          : parseInt(raw, 10);
      tokens.push({
        kind: 'number',
        value: String(Number.isFinite(parsedNum) ? parsedNum | 0 : 0),
        line: startLine,
        col: startCol,
      });
      continue;
    }

    // Identifiers & keywords
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_') {
      const startLine = line;
      const startCol = col;
      let ident = '';
      while (i < len && /[a-zA-Z0-9_]/.test(source[i]!)) {
        ident += advance();
      }
      if (ident === 'true' || ident === 'false') {
        tokens.push({
          kind: 'number',
          value: ident === 'true' ? '1' : '0',
          line: startLine,
          col: startCol,
        });
      } else {
        tokens.push({
          kind: KEYWORDS.has(ident) ? 'keyword' : 'ident',
          value: ident,
          line: startLine,
          col: startCol,
        });
      }
      continue;
    }

    // Multi-char operators
    const three = source.slice(i, i + 3);
    if (THREE_CHAR_OPS.has(three)) {
      const startLine = line;
      const startCol = col;
      advance();
      advance();
      advance();
      tokens.push({ kind: 'op', value: three, line: startLine, col: startCol });
      continue;
    }
    const two = source.slice(i, i + 2);
    if (TWO_CHAR_OPS.has(two)) {
      const startLine = line;
      const startCol = col;
      advance();
      advance();
      tokens.push({ kind: 'op', value: two, line: startLine, col: startCol });
      continue;
    }

    // Single-char operators
    if (ONE_CHAR_OPS.has(ch)) {
      const startLine = line;
      const startCol = col;
      advance();
      tokens.push({ kind: 'op', value: ch, line: startLine, col: startCol });
      continue;
    }

    // Punctuation
    if (PUNCT.has(ch)) {
      const startLine = line;
      const startCol = col;
      advance();
      tokens.push({ kind: 'punct', value: ch, line: startLine, col: startCol });
      continue;
    }

    // Skip unknown characters gently (e.g. Rust attributes #[inline])
    advance();
  }

  tokens.push({ kind: 'eof', value: '', line, col });
  return tokens;
}
