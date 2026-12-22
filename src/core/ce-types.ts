export type CeAuthMode = 'none' | 'bearer' | 'basic';

export interface ConnectedCeSession {
  readonly connectionId: string;
  readonly serverUrl: string;
  readonly serverOrigin: string;
  readonly serverLabel: string;
  readonly authMode: CeAuthMode;
  readonly credentialsSessionOnly?: boolean;
  readonly languageCount: number;
  readonly connectedAt: string;
  readonly proxyBaseUrl: string;
}

export interface VerifiedCeServerPreview {
  readonly serverUrl: string;
  readonly serverOrigin: string;
  readonly serverLabel: string;
  readonly authMode: CeAuthMode;
  readonly languageCount: number;
  readonly sampleLanguages: readonly string[];
}

export interface CeConnectPayload {
  readonly serverUrl: string;
  readonly authMode: CeAuthMode;
  readonly bearerToken?: string;
  readonly basicUsername?: string;
  readonly basicPassword?: string;
}

export interface CeLanguage {
  readonly id: string;
  readonly name: string;
  readonly extensions: readonly string[];
  readonly defaultCompiler: string | null;
  readonly example: string;
  readonly monaco: string | null;
}

export interface CeCompiler {
  readonly id: string;
  readonly name: string;
  readonly lang: string | null;
  readonly semver: string | null;
  readonly instructionSet: string | null;
  readonly groupName: string | null;
  readonly compilerType: string | null;
}

export interface CeCompileFilters {
  readonly intel: boolean;
  readonly demangle: boolean;
  readonly directives: boolean;
  readonly commentOnly: boolean;
  readonly labels: boolean;
  readonly trim: boolean;
  readonly libraryCode: boolean;
}

export const DEFAULT_CE_FILTERS: CeCompileFilters = {
  intel: true,
  demangle: true,
  directives: true,
  commentOnly: true,
  labels: true,
  trim: false,
  libraryCode: false,
};

export interface CeAsmSourceRef {
  readonly file: string | null;
  readonly line: number | null;
  readonly column: number | null;
  readonly mainsource: boolean;
}

export interface CeAsmLabelRef {
  readonly name: string;
  readonly startCol: number | null;
  readonly endCol: number | null;
}

export interface CeAsmLine {
  readonly text: string;
  readonly source: CeAsmSourceRef | null;
  readonly labels: readonly CeAsmLabelRef[];
  readonly address: number | null;
}

export interface CeDiagnosticTag {
  readonly line: number | null;
  readonly column: number | null;
  readonly text: string | null;
  readonly severity: number | null;
}

export interface CeOutputLine {
  readonly text: string;
  readonly tag: CeDiagnosticTag | null;
}

export interface CeCompileResponse {
  readonly code: number;
  readonly okToCache: boolean;
  readonly asm: readonly CeAsmLine[];
  readonly stdout: readonly CeOutputLine[];
  readonly stderr: readonly CeOutputLine[];
  readonly execTime: number | null;
  readonly asmSize: number | null;
}

export interface CeFormatter {
  readonly name: string;
  readonly version: string | null;
  readonly styles: readonly string[];
  readonly type: string | null;
}

export interface CeFormatResponse {
  readonly exit: number;
  readonly answer: string;
}

export interface CeHostBridge {
  readonly getConnection: () => Promise<ConnectedCeSession | null>;
  readonly testConnection: (payload: CeConnectPayload) => Promise<VerifiedCeServerPreview>;
  readonly connect: (payload: CeConnectPayload) => Promise<ConnectedCeSession>;
  readonly disconnect: () => Promise<{ readonly ok: boolean }>;
  readonly openExternal: (url: string) => Promise<{ readonly ok: boolean }>;
}

declare global {
  interface Window {
    readonly ceNimiHost?: CeHostBridge;
  }
}
