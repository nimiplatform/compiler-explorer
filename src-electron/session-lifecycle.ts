import type {
  NimiElectronAppBusinessServices,
  NimiElectronLocalAppMaintenanceFailure,
} from '@nimiplatform/kit/shell/electron/main';

export interface CeCompanionRunner {
  serve(): Promise<void>;
  stop(): void;
}

export interface CeSessionLifecycleOptions {
  readonly createCompanion: (
    services: NimiElectronAppBusinessServices,
  ) => CeCompanionRunner | null;
  readonly onResetRenderer: () => void;
  readonly onCompanionError?: (error: unknown) => void;
}

export interface CeSessionLifecycleHandlers {
  readonly onSessionReady: (services: NimiElectronAppBusinessServices) => void;
  readonly onSessionInvalidated: (cause?: NimiElectronLocalAppMaintenanceFailure) => void;
  readonly stop: () => void;
  readonly hasActiveCompanion: () => boolean;
}

/**
 * Manages Nimi Electron session lifecycle for Compiler Explorer Companion.
 * `onSessionInvalidated` is strictly unconditional — it NEVER retains state or
 * skips teardown based on `cause.retryable`.
 */
export function createCeSessionLifecycleHandlers(
  options: CeSessionLifecycleOptions,
): CeSessionLifecycleHandlers {
  let activeCompanion: CeCompanionRunner | undefined;

  const stop = (): void => {
    activeCompanion?.stop();
    activeCompanion = undefined;
  };

  return {
    onSessionReady: (services) => {
      stop();
      const nextCompanion = options.createCompanion(services);
      if (!nextCompanion) {
        return;
      }
      activeCompanion = nextCompanion;
      void nextCompanion
        .serve()
        .catch((error: unknown) => {
          if (activeCompanion === nextCompanion) {
            options.onCompanionError?.(error);
          }
        })
        .finally(() => {
          if (activeCompanion === nextCompanion) {
            activeCompanion = undefined;
          }
        });
    },
    onSessionInvalidated: (_cause) => {
      // Unconditional teardown and account-scoped renderer reset on every session invalidation.
      stop();
      options.onResetRenderer();
    },
    stop,
    hasActiveCompanion: () => activeCompanion !== undefined,
  };
}
