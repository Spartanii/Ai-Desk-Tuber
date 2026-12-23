export interface PackageLoadHandle {
  readonly spec: string;
  readonly gen: number;
  readonly signal: AbortSignal;
  isStale(): boolean;
  finish(): void;
}

/**
 * Per-repo generation & AbortController registry preventing stale fetches from overwriting
 * newer loads or resurrecting explicitly unloaded repositories.
 */
export interface PackageRepoLoadRegistry {
  begin(spec: string, externalSignal?: AbortSignal): PackageLoadHandle;
  cancel(spec: string): void;
  cancelAll(): void;
}

export function createPackageRepoLoadRegistry(): PackageRepoLoadRegistry {
  let nextGen = 0;
  const active = new Map<string, { gen: number; controller: AbortController }>();

  return {
    begin(spec: string, externalSignal?: AbortSignal): PackageLoadHandle {
      const prev = active.get(spec);
      if (prev) prev.controller.abort();

      const gen = ++nextGen;
      const controller = new AbortController();
      const onExternalAbort = () => controller.abort();
      if (externalSignal) {
        if (externalSignal.aborted) {
          controller.abort();
        } else {
          externalSignal.addEventListener('abort', onExternalAbort, { once: true });
        }
      }

      active.set(spec, { gen, controller });

      return {
        spec,
        gen,
        signal: controller.signal,
        isStale: () => controller.signal.aborted || active.get(spec)?.gen !== gen,
        finish: () => {
          externalSignal?.removeEventListener('abort', onExternalAbort);
          if (active.get(spec)?.gen === gen) {
            active.delete(spec);
          }
        },
      };
    },

    cancel(spec: string): void {
      const prev = active.get(spec);
      if (prev) {
        prev.controller.abort();
        active.delete(spec);
      }
    },

    cancelAll(): void {
      for (const entry of active.values()) {
        entry.controller.abort();
      }
      active.clear();
    },
  };
}

/**
 * Computes which existing packages will be evicted when adding/updating `incoming` under
 * a hard `maxRepos` capacity limit, along with the resulting bounded list.
 */
export function partitionEvictedPackages<T extends { readonly repo: { readonly spec: string } }>(
  existing: readonly T[],
  incoming: T,
  maxRepos: number
): { evicted: T[]; next: T[] } {
  const limit = Math.max(1, Math.floor(maxRepos));
  const filtered = existing.filter((item) => item.repo.spec !== incoming.repo.spec);
  const combined = [...filtered, incoming];
  if (combined.length <= limit) {
    return { evicted: [], next: combined };
  }
  const evictCount = combined.length - limit;
  return {
    evicted: combined.slice(0, evictCount),
    next: combined.slice(evictCount),
  };
}
