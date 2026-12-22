import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const CE_PROXY_PREFIX = '/_ce_proxy';
export const CE_PROXY_CONNECTION_ID_HEADER = 'x-ce-connection-id';
export const INTERNAL_CE_COMPANION_ORIGIN = 'https://compiler-explorer.invalid';
export const DEFAULT_GODBOLT_URL = 'https://godbolt.org';

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

const BLOCKED_METADATA_HOSTS = new Set([
  '0.0.0.0',
  '100.100.100.200',
  '169.254.169.254',
  '169.254.170.2',
  '::',
  '[::]',
  '[::ffff:169.254.169.254]',
  '[::ffff:a9fe:a9fe]',
  '[::ffff:a9fe:aa02]',
  '[fd00:ec2::254]',
  'fd00:ec2::254',
  'instance-data',
  'compiler-explorer.invalid',
  'metadata',
  'metadata.google.internal',
]);

const ALLOWED_METHODS = new Set(['DELETE', 'GET', 'HEAD', 'PATCH', 'POST', 'PUT']);
const MUTATING_METHODS = new Set(['DELETE', 'PATCH', 'POST', 'PUT']);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECT_HOPS = 3;
const TRANSIENT_WINDOWS_FS_ERROR_CODES = new Set(['EACCES', 'EBUSY', 'EPERM']);

export const CREDENTIAL_REQUEST_HEADERS = [
  'authorization',
  'cookie',
  'proxy-authorization',
  'x-api-key',
  'x-auth-token',
  'x-access-token',
  'api-key',
] as const;

const SENSITIVE_HEADER_PATTERN =
  /(?:^|[-_])(auth|authorization|cookie|token|api[-_]?key|secret|session|credential)/iu;

const CREDENTIAL_QUERY_PARAM_PATTERN =
  /^(?:access[-_]?token|refresh[-_]?token|id[-_]?token|auth(?:[-_]?token)?|token|api[-_]?key|apikey|x[-_]?api[-_]?key|x[-_]?auth[-_]?token|x[-_]?access[-_]?token|private[-_]?token|bearer|jwt|secret|client[-_]?secret|pass(?:word|wd)?|pwd|session(?:[-_]?id)?|sessionid|cookie|credential|credentials|key|sig|signature)$/iu;

const FORWARDED_REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'api-key',
  'authorization',
  'cache-control',
  'content-type',
  'cookie',
  'if-modified-since',
  'if-none-match',
  'x-access-token',
  'x-api-key',
  'x-auth-token',
] as const;

const STRIPPED_RESPONSE_HEADERS = new Set([
  'clear-site-data',
  'connection',
  'content-security-policy',
  'content-security-policy-report-only',
  'keep-alive',
  'location',
  'proxy-authenticate',
  'proxy-authorization',
  'set-cookie',
  'set-cookie2',
  'strict-transport-security',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'www-authenticate',
  'x-frame-options',
]);

class FifoAsyncMutex {
  private tail: Promise<void> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const execution = this.tail.then(task, task);
    this.tail = execution.then(
      () => undefined,
      () => undefined,
    );
    return execution;
  }
}

const canonicalPathDiskQueues = new Map<string, Promise<void>>();

function canonicalStoragePath(filePath: string): string {
  const resolved = path.resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function enqueueCanonicalPathDiskOp<T>(
  filePath: string,
  task: () => Promise<T>,
): Promise<T> {
  const key = canonicalStoragePath(filePath);
  const previous = canonicalPathDiskQueues.get(key) ?? Promise.resolve();
  const execution = previous.then(task, task);
  const tail = execution.then(
    () => undefined,
    () => undefined,
  );
  canonicalPathDiskQueues.set(key, tail);
  void tail.finally(() => {
    if (canonicalPathDiskQueues.get(key) === tail) {
      canonicalPathDiskQueues.delete(key);
    }
  });
  return execution;
}

function isTransientWindowsFsError(error: unknown): boolean {
  if (process.platform !== 'win32' || !error || typeof error !== 'object') {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' && TRANSIENT_WINDOWS_FS_ERROR_CODES.has(code);
}

async function retryTransientWindowsFsOp<T>(op: () => Promise<T>, maxRetries = 4): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await op();
    } catch (error) {
      if (!isTransientWindowsFsError(error) || attempt >= maxRetries) {
        throw error;
      }
      const delayMs = 10 * 2 ** attempt;
      attempt += 1;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

async function readFileSerialized(filePath: string): Promise<string> {
  return enqueueCanonicalPathDiskOp(filePath, () =>
    retryTransientWindowsFsOp(() => readFile(filePath, 'utf8')),
  );
}

async function removeFileSerialized(filePath: string): Promise<void> {
  await enqueueCanonicalPathDiskOp(filePath, () =>
    retryTransientWindowsFsOp(() => rm(filePath, { force: true })),
  );
}

async function writeFileAtomic0600(filePath: string, content: string): Promise<void> {
  await enqueueCanonicalPathDiskOp(filePath, async () => {
    const dir = path.dirname(filePath);
    await mkdir(dir, { mode: 0o700, recursive: true });
    const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(tempPath, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      try {
        await chmod(tempPath, 0o600);
      } catch {
        // Best-effort on platforms where POSIX mode bits are not enforced.
      }
      await retryTransientWindowsFsOp(() => rename(tempPath, filePath));
      try {
        await chmod(filePath, 0o600);
      } catch {
        // Best-effort on platforms where POSIX mode bits are not enforced.
      }
    } catch (error) {
      await retryTransientWindowsFsOp(() => rm(tempPath, { force: true })).catch(() => undefined);
      throw error;
    }
  });
}

export function stripCredentialHeaders(headers: Headers): void {
  for (const headerName of CREDENTIAL_REQUEST_HEADERS) {
    headers.delete(headerName);
  }
  for (const key of [...headers.keys()]) {
    if (SENSITIVE_HEADER_PATTERN.test(key)) {
      headers.delete(key);
    }
  }
}

export function stripCredentialQueryParams(url: URL): URL {
  const keysToDelete: string[] = [];
  for (const key of url.searchParams.keys()) {
    if (CREDENTIAL_QUERY_PARAM_PATTERN.test(key)) {
      keysToDelete.push(key);
    }
  }
  for (const key of keysToDelete) {
    url.searchParams.delete(key);
  }
  return url;
}

export type CeAuthMode = 'none' | 'bearer' | 'basic';

export type CeAuthInput =
  | { readonly mode: 'none' }
  | { readonly mode: 'bearer'; readonly token: string }
  | { readonly mode: 'basic'; readonly username: string; readonly password: string };

export interface CeSecretCipher {
  readonly isAvailable: () => boolean;
  readonly encrypt: (plaintext: string) => string;
  readonly decrypt: (ciphertext: string) => string;
}

export interface CeProxyHandlerOptions {
  readonly allowlist: CeServerOriginAllowlist;
  readonly fetchImpl?: typeof fetch;
  readonly getActiveAuthHeaders?: (
    targetOrigin: string,
    expectedConnectionId?: string | null,
  ) => Record<string, string> | null;
  readonly getActiveConnectionId?: () => string | null;
  readonly rendererOrigin: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export interface ParsedCeProxyTarget {
  readonly targetOrigin: string;
  readonly targetUrl: URL;
}

export interface CeConnectionProfile {
  readonly connectionId: string;
  readonly serverUrl: string;
  readonly serverOrigin: string;
  readonly serverLabel: string;
  readonly authMode: CeAuthMode;
  readonly authHeader: string | null;
  readonly credentialsSessionOnly?: boolean;
  readonly languageCount: number;
  readonly connectedAt: string;
}

export interface PublicCeConnectionProfile {
  readonly connectionId: string;
  readonly serverUrl: string;
  readonly serverOrigin: string;
  readonly serverLabel: string;
  readonly authMode: CeAuthMode;
  readonly credentialsSessionOnly?: boolean;
  readonly languageCount: number;
  readonly connectedAt: string;
}

export interface VerifiedCeConnection {
  readonly serverUrl: string;
  readonly serverOrigin: string;
  readonly serverLabel: string;
  readonly authMode: CeAuthMode;
  readonly authHeader: string | null;
  readonly languageCount: number;
  readonly sampleLanguages: readonly string[];
}

export interface PublicVerifiedCeConnection {
  readonly serverUrl: string;
  readonly serverOrigin: string;
  readonly serverLabel: string;
  readonly authMode: CeAuthMode;
  readonly languageCount: number;
  readonly sampleLanguages: readonly string[];
}

export class CeProxyValidationError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'CeProxyValidationError';
    this.statusCode = statusCode;
  }
}

export function toPublicConnectionProfile(
  profile: CeConnectionProfile,
): PublicCeConnectionProfile {
  return {
    connectionId: profile.connectionId,
    serverUrl: profile.serverUrl,
    serverOrigin: profile.serverOrigin,
    serverLabel: profile.serverLabel,
    authMode: profile.authMode,
    ...(profile.credentialsSessionOnly ? { credentialsSessionOnly: true } : {}),
    languageCount: profile.languageCount,
    connectedAt: profile.connectedAt,
  };
}

export function toPublicVerifiedConnection(
  verified: VerifiedCeConnection,
): PublicVerifiedCeConnection {
  return {
    serverUrl: verified.serverUrl,
    serverOrigin: verified.serverOrigin,
    serverLabel: verified.serverLabel,
    authMode: verified.authMode,
    languageCount: verified.languageCount,
    sampleLanguages: [...verified.sampleLanguages],
  };
}

export function buildCeAuthHeader(input: CeAuthInput | undefined): {
  readonly authMode: CeAuthMode;
  readonly authHeader: string | null;
} {
  if (!input || input.mode === 'none') {
    return { authMode: 'none', authHeader: null };
  }
  if (input.mode === 'bearer') {
    const raw = typeof input.token === 'string' ? input.token.trim() : '';
    const tokenPart = raw.replace(/^Bearer\s+/iu, '').trim();
    if (!tokenPart || tokenPart.length > 4096 || /\s/u.test(tokenPart) || hasControlChars(tokenPart)) {
      throw new CeProxyValidationError(
        'Bearer token must be non-empty and contain no spaces or control characters.',
      );
    }
    return { authMode: 'bearer', authHeader: `Bearer ${tokenPart}` };
  }
  if (input.mode === 'basic') {
    const username = typeof input.username === 'string' ? input.username.trim() : '';
    const password = typeof input.password === 'string' ? input.password : '';
    if (!username || username.includes(':') || hasControlChars(username)) {
      throw new CeProxyValidationError(
        'Basic auth username is required and must not contain colons or control characters.',
      );
    }
    if (hasControlChars(password) || password.length > 4096) {
      throw new CeProxyValidationError('Basic auth password contains invalid characters.');
    }
    const encoded = Buffer.from(`${username}:${password}`, 'utf8').toString('base64');
    return { authMode: 'basic', authHeader: `Basic ${encoded}` };
  }
  throw new CeProxyValidationError('Unsupported authentication mode.');
}

export function validateCeAuthHeader(rawAuthHeader: string | null | undefined): {
  readonly authMode: CeAuthMode;
  readonly authHeader: string | null;
} {
  if (rawAuthHeader === null || rawAuthHeader === undefined || rawAuthHeader === '') {
    return { authMode: 'none', authHeader: null };
  }
  if (typeof rawAuthHeader !== 'string') {
    throw new CeProxyValidationError('Authorization header must be a string.');
  }
  const trimmed = rawAuthHeader.trim();
  if (!trimmed) {
    return { authMode: 'none', authHeader: null };
  }
  if (trimmed.length > 4096 || hasControlChars(trimmed)) {
    throw new CeProxyValidationError('Authorization header contains invalid characters.');
  }
  if (/^Bearer\s+\S+$/u.test(trimmed)) {
    return { authMode: 'bearer', authHeader: trimmed };
  }
  if (/^Basic\s+[A-Za-z0-9+/=]+$/u.test(trimmed)) {
    return { authMode: 'basic', authHeader: trimmed };
  }
  throw new CeProxyValidationError('Authorization header must use Bearer or Basic scheme.');
}

export class CeServerOriginAllowlist {
  private readonly origins = new Set<string>();
  private readonly storageFilePath: null | string;
  private readonly mutex = new FifoAsyncMutex();

  constructor(storageFilePath: null | string = null, initialUrls: readonly string[] = []) {
    this.storageFilePath = storageFilePath;
    for (const rawUrl of initialUrls) {
      try {
        this.origins.add(validateCeServerOrigin(rawUrl));
      } catch {
        // Ignore invalid initial entries.
      }
    }
  }

  async allowOrigin(rawUrl: string): Promise<string> {
    const canonical = validateCeServerOrigin(rawUrl);
    return this.mutex.run(async () => {
      if (!this.origins.has(canonical)) {
        this.origins.add(canonical);
        await this.persistUnlocked();
      }
      return canonical;
    });
  }

  async clear(): Promise<void> {
    await this.mutex.run(async () => {
      this.origins.clear();
      await this.persistUnlocked();
    });
  }

  isAllowed(origin: string): boolean {
    try {
      const canonical = validateCeServerOrigin(origin);
      return this.origins.has(canonical);
    } catch {
      return false;
    }
  }

  list(): readonly string[] {
    return [...this.origins].sort();
  }

  async load(): Promise<void> {
    if (!this.storageFilePath) {
      return;
    }
    await this.mutex.run(async () => {
      try {
        const raw = await readFileSerialized(this.storageFilePath!);
        const parsed = JSON.parse(raw) as { origins?: unknown };
        if (!Array.isArray(parsed?.origins)) {
          return;
        }
        this.origins.clear();
        for (const item of parsed.origins) {
          if (typeof item !== 'string') {
            continue;
          }
          try {
            this.origins.add(validateCeServerOrigin(item));
          } catch {
            // Skip invalid or retired origins.
          }
        }
      } catch {
        // Allowlist file does not exist yet on fresh install.
      }
    });
  }

  async syncOrigins(rawUrls: readonly string[]): Promise<readonly string[]> {
    const next = new Set<string>();
    for (const item of rawUrls) {
      if (typeof item !== 'string' || !item.trim()) {
        continue;
      }
      next.add(validateCeServerOrigin(item));
    }
    return this.mutex.run(async () => {
      this.origins.clear();
      for (const origin of next) {
        this.origins.add(origin);
      }
      await this.persistUnlocked();
      return this.list();
    });
  }

  private async persistUnlocked(): Promise<void> {
    if (!this.storageFilePath) {
      return;
    }
    await writeFileAtomic0600(
      this.storageFilePath,
      `${JSON.stringify({ origins: this.list() }, null, 2)}\n`,
    );
  }
}

const LEGACY_PLAINTEXT_SECRET_KEYS = [
  'authHeader',
  'authorization',
  'token',
  'bearerToken',
  'password',
  'basicPassword',
  'apiKey',
] as const;

function hasLegacyPlaintextSecretKeys(parsed: unknown): boolean {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return false;
  }
  const record = parsed as Record<string, unknown>;
  return LEGACY_PLAINTEXT_SECRET_KEYS.some(
    (key) => Object.prototype.hasOwnProperty.call(record, key) && record[key] !== undefined && record[key] !== null,
  );
}

interface StoredConnectionFilePayload {
  readonly connectionId?: unknown;
  readonly serverUrl?: unknown;
  readonly serverLabel?: unknown;
  readonly authHeader?: unknown;
  readonly authHeaderEncrypted?: unknown;
  readonly languageCount?: unknown;
  readonly connectedAt?: unknown;
}

export interface CeConnectionMutationOptions {
  readonly mutationEpoch?: number;
  readonly shouldCommit?: () => boolean;
}

function normalizeStoredConnectionId(raw: unknown): string {
  if (
    typeof raw === 'string'
    && raw.trim().length > 0
    && raw.trim().length <= 128
    && !hasControlChars(raw)
  ) {
    return raw.trim();
  }
  return randomUUID();
}

export class CeConnectionStore {
  private current: CeConnectionProfile | null = null;
  private lastCommittedEpoch = 0;
  private readonly mutex = new FifoAsyncMutex();

  constructor(
    private readonly storageFilePath: null | string,
    private readonly allowlist: CeServerOriginAllowlist,
    private readonly cipher?: CeSecretCipher,
  ) {}

  get(): CeConnectionProfile | null {
    return this.current;
  }

  getPublicProfile(): PublicCeConnectionProfile | null {
    return this.current ? toPublicConnectionProfile(this.current) : null;
  }

  getAuthHeadersForOrigin(
    targetOrigin: string,
    expectedConnectionId?: string | null,
  ): Record<string, string> | null {
    if (!this.current || !this.current.authHeader) {
      return null;
    }
    if (
      expectedConnectionId !== undefined
      && expectedConnectionId !== null
      && this.current.connectionId !== expectedConnectionId
    ) {
      return null;
    }
    try {
      const canonical = validateCeServerOrigin(targetOrigin);
      if (canonical !== this.current.serverOrigin) {
        return null;
      }
    } catch {
      return null;
    }
    return {
      authorization: this.current.authHeader,
    };
  }

  async load(): Promise<CeConnectionProfile | null> {
    if (!this.storageFilePath) {
      return this.current;
    }
    return this.mutex.run(async () => {
      let parsed: StoredConnectionFilePayload | null = null;
      try {
        const raw = await readFileSerialized(this.storageFilePath!);
        parsed = JSON.parse(raw) as StoredConnectionFilePayload;
      } catch {
        this.current = null;
        await this.allowlist.clear();
        return null;
      }

      const hadLegacyPlaintext = hasLegacyPlaintextSecretKeys(parsed);
      try {
        const connectionId = normalizeStoredConnectionId(parsed?.connectionId);
        const serverUrl = normalizeCeServerUrl(
          typeof parsed?.serverUrl === 'string' ? parsed.serverUrl : '',
        );
        const serverOrigin = new URL(serverUrl).origin;
        const serverLabel =
          typeof parsed?.serverLabel === 'string' && parsed.serverLabel.trim()
            ? parsed.serverLabel.trim().slice(0, 160)
            : new URL(serverOrigin).host;
        const languageCount =
          typeof parsed?.languageCount === 'number'
          && Number.isSafeInteger(parsed.languageCount)
          && parsed.languageCount >= 0
            ? parsed.languageCount
            : 0;
        const connectedAt =
          typeof parsed?.connectedAt === 'string' && parsed.connectedAt.trim()
            ? parsed.connectedAt.trim()
            : new Date().toISOString();

        const encryptedBlob =
          typeof parsed?.authHeaderEncrypted === 'string' && parsed.authHeaderEncrypted.trim()
            ? parsed.authHeaderEncrypted.trim()
            : null;

        let rawAuthHeader: string | null = null;
        if (encryptedBlob) {
          if (!this.cipher?.isAvailable()) {
            if (hadLegacyPlaintext) {
              await writeFileAtomic0600(
                this.storageFilePath!,
                `${JSON.stringify(
                  {
                    connectionId,
                    serverUrl,
                    serverLabel,
                    languageCount,
                    connectedAt,
                    authHeaderEncrypted: encryptedBlob,
                  },
                  null,
                  2,
                )}\n`,
              );
            }
            this.current = null;
            await this.allowlist.clear();
            return null;
          }
          try {
            rawAuthHeader = this.cipher.decrypt(encryptedBlob);
          } catch {
            if (hadLegacyPlaintext) {
              await writeFileAtomic0600(
                this.storageFilePath!,
                `${JSON.stringify(
                  {
                    connectionId,
                    serverUrl,
                    serverLabel,
                    languageCount,
                    connectedAt,
                    authHeaderEncrypted: encryptedBlob,
                  },
                  null,
                  2,
                )}\n`,
              );
            }
            this.current = null;
            await this.allowlist.clear();
            return null;
          }
        }

        // Purge any legacy plaintext secret fields from disk immediately; never trust plaintext disk secrets.
        if (hadLegacyPlaintext) {
          const sanitizedPayload: Record<string, unknown> = {
            connectionId,
            serverUrl,
            serverLabel,
            languageCount,
            connectedAt,
            ...(encryptedBlob ? { authHeaderEncrypted: encryptedBlob } : {}),
          };
          await writeFileAtomic0600(
            this.storageFilePath!,
            `${JSON.stringify(sanitizedPayload, null, 2)}\n`,
          );
        }

        const validatedAuth = validateCeAuthHeader(rawAuthHeader);

        await this.allowlist.syncOrigins([serverOrigin]);
        this.current = {
          connectionId,
          serverUrl,
          serverOrigin,
          serverLabel,
          authMode: validatedAuth.authMode,
          authHeader: validatedAuth.authHeader,
          languageCount,
          connectedAt,
        };
        return this.current;
      } catch {
        if (hadLegacyPlaintext) {
          await removeFileSerialized(this.storageFilePath!).catch(() => undefined);
        }
        this.current = null;
        await this.allowlist.clear();
        return null;
      }
    });
  }

  async save(
    input: {
      readonly serverUrl: string;
      readonly serverLabel?: string;
      readonly authHeader?: string | null;
      readonly languageCount?: number;
      readonly connectedAt?: string;
    },
    options?: CeConnectionMutationOptions,
  ): Promise<CeConnectionProfile> {
    const serverUrl = normalizeCeServerUrl(input.serverUrl);
    const serverOrigin = new URL(serverUrl).origin;
    const validatedAuth = validateCeAuthHeader(input.authHeader);
    const serverLabel =
      typeof input.serverLabel === 'string' && input.serverLabel.trim()
        ? input.serverLabel.trim().slice(0, 160)
        : new URL(serverOrigin).host;
    const languageCount =
      typeof input.languageCount === 'number'
      && Number.isSafeInteger(input.languageCount)
      && input.languageCount >= 0
        ? input.languageCount
        : 0;
    const connectedAt =
      typeof input.connectedAt === 'string' && input.connectedAt.trim()
        ? input.connectedAt.trim()
        : new Date().toISOString();

    return this.mutex.run(async () => {
      if (options?.shouldCommit && !options.shouldCommit()) {
        throw new CeProxyValidationError(
          'Connection save was superseded by a newer connection change.',
          409,
        );
      }
      if (
        options?.mutationEpoch !== undefined
        && options.mutationEpoch < this.lastCommittedEpoch
      ) {
        throw new CeProxyValidationError(
          'Connection save was superseded by a newer connection change.',
          409,
        );
      }

      let encryptedAuth: string | null = null;
      let credentialsSessionOnly = false;
      if (validatedAuth.authHeader) {
        if (this.cipher?.isAvailable()) {
          try {
            const encrypted = this.cipher.encrypt(validatedAuth.authHeader);
            if (typeof encrypted === 'string' && encrypted.trim()) {
              encryptedAuth = encrypted;
            }
          } catch {
            encryptedAuth = null;
          }
        }
        if (!encryptedAuth) {
          // Fail closed: keep secret strictly in session-only memory; never persist plaintext to disk.
          credentialsSessionOnly = true;
        }
      }

      const next: CeConnectionProfile = {
        connectionId: randomUUID(),
        serverUrl,
        serverOrigin,
        serverLabel,
        authMode: validatedAuth.authMode,
        authHeader: validatedAuth.authHeader,
        ...(credentialsSessionOnly ? { credentialsSessionOnly: true } : {}),
        languageCount,
        connectedAt,
      };

      if (this.storageFilePath) {
        const diskPayload: Record<string, unknown> = {
          connectionId: next.connectionId,
          serverUrl: next.serverUrl,
          serverLabel: next.serverLabel,
          languageCount: next.languageCount,
          connectedAt: next.connectedAt,
          ...(encryptedAuth ? { authHeaderEncrypted: encryptedAuth } : {}),
        };
        await writeFileAtomic0600(
          this.storageFilePath,
          `${JSON.stringify(diskPayload, null, 2)}\n`,
        );
      }

      await this.allowlist.syncOrigins([serverOrigin]);
      this.current = next;
      if (options?.mutationEpoch !== undefined) {
        this.lastCommittedEpoch = Math.max(this.lastCommittedEpoch, options.mutationEpoch);
      }

      return next;
    });
  }

  async clear(options?: Pick<CeConnectionMutationOptions, 'mutationEpoch'>): Promise<boolean> {
    return this.mutex.run(async () => {
      if (
        options?.mutationEpoch !== undefined
        && options.mutationEpoch < this.lastCommittedEpoch
      ) {
        return false;
      }
      this.current = null;
      if (options?.mutationEpoch !== undefined) {
        this.lastCommittedEpoch = Math.max(this.lastCommittedEpoch, options.mutationEpoch);
      }
      await this.allowlist.clear();
      if (this.storageFilePath) {
        await removeFileSerialized(this.storageFilePath);
      }
      return true;
    });
  }
}

export interface CeConnectionCoordinatorOptions {
  readonly store: CeConnectionStore;
  readonly verifyConnection?: typeof verifyCeServerConnection;
  readonly onClearAuthCache?: () => Promise<void>;
  readonly getMutationEpoch?: () => number;
  readonly bumpMutationEpoch?: () => number;
}

export interface CeConnectionCoordinator {
  readonly connect: (input: {
    readonly serverUrl: string;
    readonly auth: CeAuthInput;
  }) => Promise<CeConnectionProfile>;
  readonly disconnect: () => Promise<void>;
  readonly abortPending: () => void;
  readonly getMutationEpoch: () => number;
}

/**
 * Serializes connection switches and disconnects with a monotonic `connectionMutationEpoch`
 * so concurrent or stale `connect` / `disconnect` calls can never resurrect cleared state
 * or bind credentials from a superseded connection attempt.
 */
export function createCeConnectionCoordinator(
  options: CeConnectionCoordinatorOptions,
): CeConnectionCoordinator {
  const verifyFn = options.verifyConnection ?? verifyCeServerConnection;
  let internalEpoch = 0;
  const getEpoch = options.getMutationEpoch ?? (() => internalEpoch);
  const bumpEpoch =
    options.bumpMutationEpoch
    ?? (() => {
      internalEpoch += 1;
      return internalEpoch;
    });

  let activeConnectController: AbortController | null = null;

  const abortPending = (): void => {
    activeConnectController?.abort();
    activeConnectController = null;
  };

  return {
    connect: async ({ serverUrl, auth }) => {
      // Validate inputs synchronously before bumping epoch so typos never clobber an active connection.
      const normalizedServerUrl = normalizeCeServerUrl(serverUrl);
      buildCeAuthHeader(auth);

      abortPending();
      const mutationEpoch = bumpEpoch();
      const controller = new AbortController();
      activeConnectController = controller;

      try {
        const verified = await verifyFn({
          serverUrl: normalizedServerUrl,
          auth,
          signal: controller.signal,
        });

        if (mutationEpoch !== getEpoch() || controller.signal.aborted) {
          throw new CeProxyValidationError(
            'Connection request was superseded by a newer connection change.',
            409,
          );
        }

        const previous = options.store.get();
        const saved = await options.store.save(
          {
            serverUrl: verified.serverUrl,
            serverLabel: verified.serverLabel,
            authHeader: verified.authHeader,
            languageCount: verified.languageCount,
          },
          {
            mutationEpoch,
            shouldCommit: () => mutationEpoch === getEpoch() && !controller.signal.aborted,
          },
        );

        if (
          previous
          && (previous.serverOrigin !== saved.serverOrigin
            || previous.connectionId !== saved.connectionId)
        ) {
          await options.onClearAuthCache?.().catch(() => undefined);
        }

        return saved;
      } finally {
        if (activeConnectController === controller) {
          activeConnectController = null;
        }
      }
    },
    disconnect: async () => {
      abortPending();
      const mutationEpoch = bumpEpoch();
      const cleared = await options.store.clear({ mutationEpoch });
      if (cleared) {
        await options.onClearAuthCache?.().catch(() => undefined);
      }
    },
    abortPending,
    getMutationEpoch: getEpoch,
  };
}

export function normalizeCeServerUrl(rawUrl: string): string {
  const origin = validateCeServerOrigin(rawUrl);
  const parsed = new URL(rawUrl.trim());
  if (parsed.search || parsed.hash) {
    throw new CeProxyValidationError(
      'Compiler Explorer server URL must not contain query parameters or hash fragments.',
    );
  }
  let cleanSubpath = parsed.pathname.replace(/\/+$/u, '');
  if (/\/api$/iu.test(cleanSubpath)) {
    cleanSubpath = cleanSubpath.replace(/\/api$/iu, '');
  }
  const subpath = cleanSubpath === '/' ? '' : cleanSubpath;
  return `${origin}${subpath}`;
}

export function encodeCeProxyBaseUrl(rawServerUrl: string, proxyOrigin: string): string {
  const trimmed = rawServerUrl.trim();
  const normalizedProxyOrigin = new URL(proxyOrigin).origin;
  const existingPrefix = `${normalizedProxyOrigin}${CE_PROXY_PREFIX}/`;
  if (trimmed.startsWith(existingPrefix)) {
    return trimmed.replace(/\/+$/u, '');
  }

  const normalizedServer = normalizeCeServerUrl(trimmed);
  const parsed = new URL(normalizedServer);
  const scheme = parsed.protocol === 'https:' ? 'https' : 'http';
  const hostSegment = parsed.hostname.includes(':')
    ? encodeURIComponent(parsed.host)
    : parsed.host;
  const cleanSubpath = parsed.pathname.replace(/\/+$/u, '');
  const subpath = cleanSubpath === '/' ? '' : cleanSubpath;

  return `${normalizedProxyOrigin}${CE_PROXY_PREFIX}/${scheme}/${hostSegment}${subpath}`;
}

export async function verifyCeServerConnection(options: {
  readonly serverUrl: string;
  readonly auth?: CeAuthInput;
  readonly fetchImpl?: typeof fetch;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}): Promise<VerifiedCeConnection> {
  const serverUrl = normalizeCeServerUrl(options.serverUrl);
  const serverOrigin = new URL(serverUrl).origin;
  const { authMode, authHeader } = buildCeAuthHeader(options.auth);

  const probeAllowlist = new CeServerOriginAllowlist(null, [serverOrigin]);
  const proxyBase = encodeCeProxyBaseUrl(serverUrl, INTERNAL_CE_COMPANION_ORIGIN);
  const requestHeaders: Record<string, string> = {
    accept: 'application/json',
    origin: INTERNAL_CE_COMPANION_ORIGIN,
  };
  if (authHeader) {
    requestHeaders.authorization = authHeader;
  }

  const response = await handleCeProxyRequest(
    new Request(`${proxyBase}/api/languages`, {
      method: 'GET',
      headers: requestHeaders,
      ...(options.signal ? { signal: options.signal } : {}),
    }),
    {
      allowlist: probeAllowlist,
      fetchImpl: options.fetchImpl,
      rendererOrigin: INTERNAL_CE_COMPANION_ORIGIN,
      signal: options.signal,
      timeoutMs: options.timeoutMs ?? 15_000,
    },
  );

  if (response.status === 401 || response.status === 403) {
    throw new CeProxyValidationError(
      `Server rejected authentication (HTTP ${response.status}). Check your Bearer token or Basic credentials.`,
      response.status,
    );
  }
  if (!response.ok) {
    let detail = '';
    try {
      const errBody = (await response.json()) as { error?: unknown };
      if (typeof errBody?.error === 'string' && errBody.error.trim()) {
        detail = `: ${errBody.error.trim()}`;
      }
    } catch {
      // Ignore non-JSON error body.
    }
    throw new CeProxyValidationError(
      `Compiler Explorer server returned HTTP ${response.status} from GET /api/languages${detail}`,
      response.status,
    );
  }

  let rawLanguages: unknown;
  try {
    rawLanguages = await response.json();
  } catch {
    throw new CeProxyValidationError(
      'Server did not return JSON from GET /api/languages. Verify this URL is a Compiler Explorer instance.',
      502,
    );
  }

  if (!Array.isArray(rawLanguages) || rawLanguages.length === 0) {
    throw new CeProxyValidationError(
      'Server returned an empty or invalid language list from GET /api/languages.',
      502,
    );
  }

  const validNames: string[] = [];
  for (const item of rawLanguages) {
    if (
      item
      && typeof item === 'object'
      && typeof (item as { id?: unknown }).id === 'string'
      && (item as { id: string }).id.trim()
      && typeof (item as { name?: unknown }).name === 'string'
      && (item as { name: string }).name.trim()
    ) {
      validNames.push((item as { name: string }).name.trim());
    }
  }

  if (validNames.length === 0) {
    throw new CeProxyValidationError(
      'Response from GET /api/languages did not contain valid Compiler Explorer language records.',
      502,
    );
  }

  return {
    serverUrl,
    serverOrigin,
    serverLabel: new URL(serverOrigin).host,
    authMode,
    authHeader,
    languageCount: validNames.length,
    sampleLanguages: validNames.slice(0, 6),
  };
}

export async function handleCeProxyRequest(
  request: Request,
  options: CeProxyHandlerOptions,
): Promise<Response> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const secFetchSite = request.headers.get('sec-fetch-site');
  const requestOrigin = request.headers.get('origin');

  if (
    secFetchSite === 'cross-site'
    || (requestOrigin !== null && requestOrigin !== options.rendererOrigin)
  ) {
    return Response.json(
      { error: 'Cross-origin access to Compiler Explorer proxy is forbidden.' },
      { status: 403 },
    );
  }

  const method = request.method.toUpperCase();
  if (method === 'OPTIONS') {
    return new Response(null, { status: 204 });
  }
  if (!ALLOWED_METHODS.has(method)) {
    return Response.json({ error: `Unsupported HTTP method: ${method}` }, { status: 405 });
  }

  let parsedTarget: ParsedCeProxyTarget;
  try {
    parsedTarget = parseCeProxyRequestUrl(new URL(request.url));
  } catch (error) {
    const status = error instanceof CeProxyValidationError ? error.statusCode : 400;
    const message = error instanceof Error ? error.message : 'Invalid Compiler Explorer proxy URL.';
    return Response.json({ error: message }, { status });
  }

  if (!options.allowlist.isAllowed(parsedTarget.targetOrigin)) {
    return Response.json(
      {
        error:
          'Target Compiler Explorer server origin is not authorized in Compiler Explorer Companion.',
      },
      { status: 403 },
    );
  }

  const isMutating = MUTATING_METHODS.has(method);
  let boundConnectionId: string | null = null;
  if (isMutating) {
    const suppliedConnectionId = request.headers.get(CE_PROXY_CONNECTION_ID_HEADER)?.trim() ?? '';
    const activeConnectionId = options.getActiveConnectionId?.() ?? null;
    if (!suppliedConnectionId || !activeConnectionId) {
      return Response.json(
        {
          error:
            'Mutating Compiler Explorer proxy request requires a valid active connection ID.',
        },
        { status: 403 },
      );
    }
    if (suppliedConnectionId !== activeConnectionId) {
      return Response.json(
        {
          error:
            'Mutating Compiler Explorer proxy request was rejected because the active connection changed.',
        },
        { status: 409 },
      );
    }
    boundConnectionId = activeConnectionId;
  }

  const forwardedHeaders = new Headers();
  for (const headerName of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(headerName);
    if (value && !hasControlChars(value)) {
      forwardedHeaders.set(headerName, value);
    }
  }

  const signals: AbortSignal[] = [request.signal];
  if (options.signal) {
    signals.push(options.signal);
  }
  if (options.timeoutMs && options.timeoutMs > 0) {
    signals.push(AbortSignal.timeout(options.timeoutMs));
  }
  const combinedSignal = signals.length === 1 ? signals[0] : AbortSignal.any(signals);

  const hasBody = method !== 'GET' && method !== 'HEAD';
  const bufferedBody = hasBody && request.body ? await request.arrayBuffer() : undefined;

  if (isMutating && boundConnectionId !== null) {
    const currentConnectionId = options.getActiveConnectionId?.() ?? null;
    if (
      currentConnectionId !== boundConnectionId
      || !options.allowlist.isAllowed(parsedTarget.targetOrigin)
    ) {
      return Response.json(
        {
          error:
            'Mutating Compiler Explorer proxy request was aborted because the active connection changed.',
        },
        { status: 409 },
      );
    }
  }

  if (!forwardedHeaders.has('authorization') && options.getActiveAuthHeaders) {
    const activeHeaders = options.getActiveAuthHeaders(
      parsedTarget.targetOrigin,
      boundConnectionId,
    );
    if (activeHeaders) {
      for (const [key, value] of Object.entries(activeHeaders)) {
        if (value && !hasControlChars(value)) {
          forwardedHeaders.set(key, value);
        }
      }
    }
  }

  let currentUrl = parsedTarget.targetUrl;
  let currentMethod = method;
  let currentBody = bufferedBody;
  let upstream: Response | undefined;

  try {
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
      upstream = await fetchImpl(currentUrl, {
        headers: forwardedHeaders,
        method: currentMethod,
        ...(currentBody !== undefined && currentMethod !== 'GET' && currentMethod !== 'HEAD'
          ? { body: currentBody }
          : {}),
        redirect: 'manual',
        signal: combinedSignal,
      });

      if (!REDIRECT_STATUSES.has(upstream.status)) {
        break;
      }

      const locationHeader = upstream.headers.get('location');
      void upstream.body?.cancel().catch(() => undefined);

      // Unconditionally reject 307/308 redirects (same-origin and cross-origin, with or without body)
      // because they preserve HTTP methods, bodies, and headers across redirect hops.
      if (upstream.status === 307 || upstream.status === 308) {
        return Response.json(
          { error: 'Upstream 307/308 redirect is forbidden.' },
          { status: 403 },
        );
      }

      if (!locationHeader || hop === MAX_REDIRECT_HOPS) {
        return Response.json(
          { error: 'Upstream Compiler Explorer server returned an invalid or excessive redirect.' },
          { status: 502 },
        );
      }

      let nextUrl: URL;
      try {
        nextUrl = new URL(locationHeader, currentUrl);
        if (nextUrl.username || nextUrl.password) {
          throw new CeProxyValidationError(
            'Upstream redirect target must not embed credentials.',
            403,
          );
        }
        validateCeServerOrigin(nextUrl.href);
      } catch {
        return Response.json(
          { error: 'Upstream redirect target was blocked by security policy.' },
          { status: 403 },
        );
      }

      if (!options.allowlist.isAllowed(nextUrl.origin)) {
        return Response.json(
          { error: 'Upstream redirect to an unconfigured server origin is forbidden.' },
          { status: 403 },
        );
      }

      if (
        upstream.status === 303
        || ((upstream.status === 301 || upstream.status === 302) && currentMethod === 'POST')
      ) {
        currentMethod = 'GET';
        currentBody = undefined;
        forwardedHeaders.delete('content-type');
      }

      if (nextUrl.origin !== currentUrl.origin) {
        if (currentBody !== undefined) {
          return Response.json(
            { error: 'Upstream cross-origin redirect with request body is forbidden.' },
            { status: 403 },
          );
        }
        stripCredentialHeaders(forwardedHeaders);
        stripCredentialQueryParams(nextUrl);
      }
      currentUrl = nextUrl;
    }
  } catch (error) {
    if (combinedSignal?.aborted) {
      return new Response(null, { status: 499 });
    }
    return Response.json(
      {
        error:
          error instanceof Error
            ? `Unable to reach Compiler Explorer server: ${error.message}`
            : 'Unable to reach Compiler Explorer server.',
      },
      { status: 502 },
    );
  }

  if (!upstream) {
    return Response.json(
      { error: 'No response from Compiler Explorer server.' },
      { status: 502 },
    );
  }

  const hadContentEncoding = upstream.headers.has('content-encoding');
  const responseHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (STRIPPED_RESPONSE_HEADERS.has(lower) || lower.startsWith('access-control-')) {
      return;
    }
    if (hadContentEncoding && (lower === 'content-encoding' || lower === 'content-length')) {
      return;
    }
    responseHeaders.set(key, value);
  });

  responseHeaders.set('x-content-type-options', 'nosniff');
  responseHeaders.set('content-security-policy', "sandbox; default-src 'none'");

  const statusWithoutBody =
    upstream.status === 204 || upstream.status === 205 || upstream.status === 304;

  return new Response(statusWithoutBody ? null : upstream.body, {
    headers: responseHeaders,
    status: upstream.status,
  });
}

export function isCeProxyPathname(pathname: string): boolean {
  return pathname === CE_PROXY_PREFIX || pathname.startsWith(`${CE_PROXY_PREFIX}/`);
}

export function parseCeProxyRequestUrl(requestUrl: URL): ParsedCeProxyTarget {
  const rawHref = requestUrl.href;
  if (hasControlChars(rawHref)) {
    throw new CeProxyValidationError('Proxy request URL contains control characters.');
  }

  const prefixWithSlash = `${CE_PROXY_PREFIX}/`;
  if (!requestUrl.pathname.startsWith(prefixWithSlash)) {
    throw new CeProxyValidationError('Invalid Compiler Explorer proxy path prefix.');
  }

  const remainder = requestUrl.pathname.slice(prefixWithSlash.length);
  const segments = remainder.split('/');
  const schemeSegment = segments[0] ?? '';
  const rawHostSegment = segments[1] ?? '';

  if (schemeSegment !== 'http' && schemeSegment !== 'https') {
    throw new CeProxyValidationError('Proxy scheme segment must be http or https.');
  }
  if (!rawHostSegment) {
    throw new CeProxyValidationError('Proxy target host segment is missing.');
  }

  let decodedHost: string;
  try {
    decodedHost = decodeURIComponent(rawHostSegment);
  } catch {
    throw new CeProxyValidationError(
      'Proxy target host segment has invalid percent-encoding.',
    );
  }

  if (!decodedHost || hasControlChars(decodedHost) || /[\\/?#@\s]/u.test(decodedHost)) {
    throw new CeProxyValidationError(
      'Proxy target host segment contains forbidden characters.',
    );
  }

  let candidateBase: URL;
  try {
    candidateBase = new URL(`${schemeSegment}://${decodedHost}`);
  } catch {
    throw new CeProxyValidationError('Proxy target host is not a valid origin.');
  }

  if (
    candidateBase.host.toLowerCase() !== decodedHost.toLowerCase()
    || candidateBase.pathname !== '/'
  ) {
    throw new CeProxyValidationError(
      'Proxy target host failed canonical host verification.',
    );
  }

  const targetOrigin = validateCeServerOrigin(candidateBase.origin);
  const restSegments = segments.slice(2);
  const restPath = restSegments.length > 0 ? `/${restSegments.join('/')}` : '/';

  const targetUrl = new URL(targetOrigin);
  targetUrl.pathname = restPath;
  targetUrl.search = requestUrl.search;

  if (targetUrl.origin !== targetOrigin) {
    throw new CeProxyValidationError('Resolved target URL escaped target origin.');
  }

  return { targetOrigin, targetUrl };
}

export function validateCeServerOrigin(rawUrl: string): string {
  if (typeof rawUrl !== 'string') {
    throw new CeProxyValidationError('Compiler Explorer server URL must be a string.');
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || hasControlChars(trimmed)) {
    throw new CeProxyValidationError(
      'Compiler Explorer server URL is empty or contains invalid characters.',
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new CeProxyValidationError(
      'Compiler Explorer server URL must be a valid absolute HTTP(S) URL.',
    );
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new CeProxyValidationError(
      'Only http:// and https:// Compiler Explorer server URLs are allowed.',
    );
  }

  if (parsed.username || parsed.password) {
    throw new CeProxyValidationError(
      'Compiler Explorer server URL must not embed credentials.',
    );
  }

  if (isBlockedHostname(parsed.hostname)) {
    throw new CeProxyValidationError(
      `Compiler Explorer server host "${parsed.hostname}" is blocked by security policy.`,
      403,
    );
  }

  if (isCeProxyPathname(parsed.pathname)) {
    throw new CeProxyValidationError(
      'Compiler Explorer server URL cannot target the local proxy path.',
    );
  }

  return parsed.origin;
}

export function validateExternalHttpUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== 'string') {
    throw new CeProxyValidationError('External URL must be a string.');
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || hasControlChars(trimmed)) {
    throw new CeProxyValidationError('External URL is empty or invalid.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new CeProxyValidationError('External URL must be a valid HTTP(S) URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new CeProxyValidationError('External URL must use http:// or https://.');
  }
  if (!parsed.hostname || parsed.username || parsed.password) {
    throw new CeProxyValidationError('External URL must not embed credentials.');
  }
  return parsed.toString();
}

function isBlockedHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  if (!normalized) {
    return true;
  }
  if (BLOCKED_METADATA_HOSTS.has(normalized)) {
    return true;
  }
  if (normalized.endsWith('.invalid')) {
    return true;
  }
  if (normalized.startsWith('169.254.')) {
    return true;
  }
  if (
    normalized.startsWith('[fe80:')
    || normalized.startsWith('fe80:')
    || normalized.startsWith('[::ffff:a9fe:')
    || normalized.startsWith('[::ffff:169.254.')
  ) {
    return true;
  }
  return false;
}
