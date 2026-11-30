export const endedByLifetime = (error: unknown, lifetime: AbortSignal): boolean => lifetime.aborted && error === lifetime.reason;

export const reportOutsideLifetimeEnd =
  (lifetime: AbortSignal, onError: (error: unknown) => void) =>
  (error: unknown): void => {
    if (!endedByLifetime(error, lifetime)) onError(error);
  };
