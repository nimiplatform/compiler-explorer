import {
  getNimiShell,
  isNimiConnectionRequiredResult,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  requireNimiRuntime,
  waitForNimiShell,
  type NimiAppScope,
  type NimiAppSessionSnapshot,
  type NimiRequireRuntimeBlockedResult,
  type NimiRequireRuntimeOptions,
  type NimiRequireRuntimeResult,
  type NimiShellElement,
} from '@nimiplatform/app-shell';

export {
  getNimiShell,
  isNimiConnectionRequiredResult,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  requireNimiRuntime,
  waitForNimiShell,
};
export type {
  NimiAppScope,
  NimiAppSessionSnapshot,
  NimiRequireRuntimeBlockedResult,
  NimiRequireRuntimeOptions,
  NimiRequireRuntimeResult,
  NimiShellElement,
};

export type RequireRuntimeFn = (
  options?: NimiRequireRuntimeOptions,
) => Promise<NimiRequireRuntimeResult>;

/**
 * Canonical revocation reason codes emitted by `@nimiplatform/app-shell@0.27.0`.
 */
export const NIMI_REVOCATION_REASON_CODES: ReadonlySet<string> = new Set([
  'RUNTIME_CLIENT_SOURCE_PAUSED',
  'RUNTIME_CLIENT_NOT_ADMITTED',
  'SOURCE_NOT_ALLOWED',
  'RUNTIME_CLIENT_CONTEXT_INVALID',
  'PRIMARY_RUNTIME_BINDING_CHANGED',
  'RUNTIME_CLIENT_SOURCE_CHANGED',
]);

export function resolveNimiViewKey(input: {
  readonly eventViewKey?: string | null;
  readonly snapshot?: NimiAppSessionSnapshot | null;
  readonly scope?: Pick<NimiAppScope, 'viewKey'> | null;
}): string | null {
  const snapshotScope =
    input.snapshot?.runtime.status === 'connected'
      ? input.snapshot.runtime.scope
      : input.snapshot?.webView?.scope ?? null;
  const scope = input.scope ?? snapshotScope;
  return (
    input.eventViewKey
    ?? input.snapshot?.webView?.viewKey
    ?? scope?.viewKey
    ?? null
  );
}

export function isNimiSnapshotRevoked(
  snapshot: NimiAppSessionSnapshot | null | undefined,
): boolean {
  if (!snapshot) {
    return false;
  }
  if (snapshot.pendingRevocation) {
    return true;
  }
  const reasonCode = snapshot.issue?.reasonCode ?? '';
  return NIMI_REVOCATION_REASON_CODES.has(reasonCode);
}

const activeCancelHandlers = new Set<() => void>();

export function registerActiveNimiOperation(cancel: () => void): () => void {
  activeCancelHandlers.add(cancel);
  return () => {
    activeCancelHandlers.delete(cancel);
  };
}

export function abortAllActiveNimiOperations(): number {
  const handlers = [...activeCancelHandlers];
  activeCancelHandlers.clear();
  for (const cancel of handlers) {
    try {
      cancel();
    } catch {
      // Best-effort abort during disconnect or teardown.
    }
  }
  return handlers.length;
}

export interface PassiveNimiLifecycleState {
  readonly connected: boolean;
  readonly viewKey: string | null;
  readonly revocationLatched: boolean;
  readonly status:
    | 'idle'
    | 'connected'
    | 'transient-disconnect'
    | 'signed-out'
    | 'revoked'
    | 'disconnected';
}

export interface PassiveNimiLifecycleCallbacks {
  readonly onAbortInFlightWork?: () => void;
  readonly onTransientDisconnect?: () => void;
  readonly onAccountSessionCleared?: () => void;
  readonly onLifecycleStateChange?: (state: PassiveNimiLifecycleState) => void;
  readonly shell?: NimiShellElement | null;
}

/**
 * Passively attaches `@nimiplatform/app-shell@0.27.0` lifecycle listeners to the
 * sibling `<nimi-shell>`.
 *
 * - Unified `viewKey` precedence: `ev.detail.viewKey ?? snapshot?.webView?.viewKey ?? scope?.viewKey ?? null`
 * - Revocation-first: `snapshot.pendingRevocation` + all 6 canonical `NIMI_REVOCATION_REASON_CODES`
 * - Explicit `signed-out` clears the revocation latch and account-scoped private state
 * - Desktop `webView === null` remains consistent across `nimi:scope-change` and same-tick `nimi:state-change`
 * - Never calls `requireNimiRuntime` on boot and never disrupts the user's connected Compiler Explorer session.
 */
export function attachPassiveNimiLifecycle(
  callbacks: PassiveNimiLifecycleCallbacks = {},
): () => void {
  let disposed = false;
  let boundShell: NimiShellElement | null = null;
  let hadActiveSession = false;
  let state: PassiveNimiLifecycleState = {
    connected: false,
    viewKey: null,
    revocationLatched: false,
    status: 'idle',
  };

  const commitState = (next: PassiveNimiLifecycleState): void => {
    const changed =
      state.connected !== next.connected
      || state.viewKey !== next.viewKey
      || state.revocationLatched !== next.revocationLatched
      || state.status !== next.status;
    state = next;
    if (changed) {
      callbacks.onLifecycleStateChange?.(state);
    }
  };

  const abortInFlight = (): void => {
    abortAllActiveNimiOperations();
    callbacks.onAbortInFlightWork?.();
  };

  const applyRevocation = (): void => {
    const shouldClear = !state.revocationLatched || hadActiveSession;
    abortInFlight();
    hadActiveSession = false;
    commitState({
      connected: false,
      viewKey: null,
      revocationLatched: true,
      status: 'revoked',
    });
    if (shouldClear) {
      callbacks.onAccountSessionCleared?.();
    }
  };

  const applyExplicitSignedOut = (forceNotify: boolean): void => {
    const shouldClear =
      forceNotify || state.revocationLatched || hadActiveSession || state.status === 'connected';
    abortInFlight();
    hadActiveSession = false;
    commitState({
      connected: false,
      viewKey: null,
      revocationLatched: false,
      status: 'signed-out',
    });
    if (shouldClear) {
      callbacks.onAccountSessionCleared?.();
    }
  };

  const applyConnected = (resolvedViewKey: string | null): void => {
    if (
      state.viewKey !== null
      && resolvedViewKey !== null
      && state.viewKey !== resolvedViewKey
    ) {
      abortInFlight();
      callbacks.onAccountSessionCleared?.();
    }
    hadActiveSession = true;
    commitState({
      connected: true,
      viewKey: resolvedViewKey,
      revocationLatched: false,
      status: 'connected',
    });
  };

  const handleSnapshot = (
    snapshot: NimiAppSessionSnapshot | null | undefined,
    isInitialSync: boolean,
  ): void => {
    if (!snapshot) {
      return;
    }

    const snapshotScope =
      snapshot.runtime.status === 'connected'
        ? snapshot.runtime.scope
        : snapshot.webView?.scope ?? null;
    const resolvedViewKey = resolveNimiViewKey({
      snapshot,
      scope: snapshotScope,
    });

    // 1. Revocation-first: `pendingRevocation` or any of the 6 canonical revocation reason codes
    //    ALWAYS takes precedence over `identity.status === 'signed-out'`.
    if (isNimiSnapshotRevoked(snapshot)) {
      applyRevocation();
      return;
    }

    // 2. Signed-out handling: ONLY explicit `runtime.reason === 'signed-out'` clears an active
    //    revocation latch; non-explicit `identity.status === 'signed-out'` (such as same-tick
    //    unexpected sign-out after `nimi:revoked`) MUST preserve `revocationLatched`.
    if (snapshot.identity.status === 'signed-out') {
      const explicitSignOutReason =
        (snapshot.runtime.status === 'disconnected' || snapshot.runtime.status === 'unavailable')
        && snapshot.runtime.reason === 'signed-out';
      if (!explicitSignOutReason) {
        if (state.revocationLatched) {
          if (state.connected) {
            abortInFlight();
          }
          hadActiveSession = false;
          return;
        }
        if (isInitialSync) {
          commitState({
            connected: false,
            viewKey: null,
            revocationLatched: false,
            status: 'signed-out',
          });
          return;
        }
        const alreadyCleanSignedOut =
          state.status === 'signed-out' && !hadActiveSession;
        if (alreadyCleanSignedOut) {
          return;
        }
        applyExplicitSignedOut(hadActiveSession);
        return;
      }
      const alreadyCleanSignedOut =
        state.status === 'signed-out' && !state.revocationLatched && !hadActiveSession;
      if (alreadyCleanSignedOut) {
        return;
      }
      applyExplicitSignedOut(true);
      return;
    }

    // 3. Connected runtime (including Desktop where `snapshot.webView === null`).
    if (snapshot.runtime.status === 'connected' && snapshotScope) {
      applyConnected(resolvedViewKey);
      return;
    }

    // 4. Keep revocation latched until explicit signed-out or fresh connected session.
    if (state.revocationLatched) {
      return;
    }

    // 5. Retained transient outage (webView carries retained viewKey while runtime recovers).
    if (snapshot.webView?.viewKey) {
      const wasConnected = state.connected;
      const shouldNotifyTransient = wasConnected || state.status !== 'transient-disconnect';
      if (wasConnected) {
        abortInFlight();
      }
      commitState({
        connected: false,
        viewKey: resolvedViewKey,
        revocationLatched: false,
        status: 'transient-disconnect',
      });
      if (!isInitialSync && shouldNotifyTransient) {
        callbacks.onTransientDisconnect?.();
      }
      return;
    }

    // 6. Desktop `webView === null` with non-connected runtime:
    //    check explicit manual-disconnect before staying in transient-disconnect.
    const manualDisconnect =
      snapshot.runtime.status === 'disconnected'
      && snapshot.runtime.reason === 'manual-disconnect';
    if (!manualDisconnect && state.status === 'transient-disconnect') {
      return;
    }
    const shouldClear = manualDisconnect && (hadActiveSession || state.status !== 'disconnected');
    if (state.connected) {
      abortInFlight();
    }
    hadActiveSession = false;
    commitState({
      connected: false,
      viewKey: null,
      revocationLatched: false,
      status: 'disconnected',
    });
    if (!isInitialSync && shouldClear) {
      callbacks.onAccountSessionCleared?.();
    }
  };

  const onScopeChange = (event: Event) => {
    const detail = (
      event as CustomEvent<{
        scope?: Pick<NimiAppScope, 'viewKey'> | null;
        viewKey?: string | null;
        retained?: boolean;
        reason?: string;
      }>
    ).detail;
    const snapshot = boundShell?.snapshot ?? null;
    const resolvedViewKey = resolveNimiViewKey({
      eventViewKey: detail?.viewKey,
      snapshot,
      scope: detail?.scope ?? null,
    });

    // 1. Revocation-first
    if (detail?.reason === 'revoked' || isNimiSnapshotRevoked(snapshot)) {
      applyRevocation();
      return;
    }

    // 2. Explicit signed-out clears latch and private state
    if (detail?.reason === 'signed-out') {
      const alreadyCleanSignedOut =
        state.status === 'signed-out' && !state.revocationLatched && !hadActiveSession;
      if (!alreadyCleanSignedOut) {
        applyExplicitSignedOut(true);
      }
      return;
    }

    // 3. Connected scope
    if (detail?.scope) {
      applyConnected(resolvedViewKey);
      return;
    }

    // 4. Disconnected (`scope === null`)
    abortInFlight();
    if (state.revocationLatched) {
      return;
    }
    if (detail?.retained === true) {
      commitState({
        connected: false,
        viewKey: resolvedViewKey,
        revocationLatched: false,
        status: 'transient-disconnect',
      });
      callbacks.onTransientDisconnect?.();
      return;
    }

    const isHardDisconnect =
      detail?.reason === 'manual-disconnect' || detail?.reason === 'session-changed';
    const shouldClear = isHardDisconnect && (hadActiveSession || state.status !== 'disconnected');
    hadActiveSession = false;
    commitState({
      connected: false,
      viewKey: null,
      revocationLatched: false,
      status: 'disconnected',
    });
    if (isHardDisconnect) {
      if (shouldClear) {
        callbacks.onAccountSessionCleared?.();
      }
    } else {
      callbacks.onTransientDisconnect?.();
    }
  };

  const onStateChange = (event: Event) => {
    const detail = (
      event as CustomEvent<{
        snapshot?: NimiAppSessionSnapshot | null;
      }>
    ).detail;
    handleSnapshot(detail?.snapshot ?? boundShell?.snapshot ?? null, false);
  };

  const onDisconnected = (event: Event) => {
    const detail = (
      event as CustomEvent<{ retained?: boolean; manual?: boolean }>
    ).detail;
    abortInFlight();
    if (state.revocationLatched) {
      return;
    }
    if (detail?.retained === false && detail?.manual === true) {
      const shouldClear = hadActiveSession || state.status !== 'disconnected';
      hadActiveSession = false;
      commitState({
        connected: false,
        viewKey: null,
        revocationLatched: false,
        status: 'disconnected',
      });
      if (shouldClear) {
        callbacks.onAccountSessionCleared?.();
      }
    }
  };

  const onRevoked = () => {
    applyRevocation();
  };

  const bind = (shell: NimiShellElement) => {
    if (disposed || boundShell === shell) return;
    boundShell = shell;
    shell.addEventListener('nimi:scope-change', onScopeChange);
    shell.addEventListener('nimi:state-change', onStateChange);
    shell.addEventListener('nimi:disconnected', onDisconnected);
    shell.addEventListener('nimi:revoked', onRevoked);
    if (shell.snapshot) {
      handleSnapshot(shell.snapshot, true);
    }
  };

  const immediate = callbacks.shell ?? getNimiShell();
  if (immediate) {
    bind(immediate);
  } else if (typeof document !== 'undefined') {
    void waitForNimiShell({ timeoutMs: 8_000 })
      .then((shell) => bind(shell))
      .catch(() => {
        // Standalone test environment without custom element upgrade.
      });
  }

  return () => {
    disposed = true;
    if (boundShell) {
      boundShell.removeEventListener('nimi:scope-change', onScopeChange);
      boundShell.removeEventListener('nimi:state-change', onStateChange);
      boundShell.removeEventListener('nimi:disconnected', onDisconnected);
      boundShell.removeEventListener('nimi:revoked', onRevoked);
      boundShell = null;
    }
  };
}
