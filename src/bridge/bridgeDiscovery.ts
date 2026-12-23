// Only Vite dev and preview advertise local bridges on the HTML response.
export interface BridgeAvailability {
  iphone: boolean;
  obs: boolean;
}

function advertised(names: string[]): BridgeAvailability {
  return { iphone: names.includes('langcore-iphone'), obs: names.includes('langcore-obs') };
}

interface CheckOutcome {
  availability: BridgeAvailability | null;
  transientError: boolean;
}

// Older webviews lack navigation timing. Timeouts retry immediately in the background;
// transient HEAD fetch errors return null without poisoning the document cache.
async function checkDocument(timeoutMs: number): Promise<CheckOutcome> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      fetch('./index.html', {
        method: 'HEAD',
        headers: { Accept: 'text/html' },
        cache: 'no-store',
        signal: controller.signal,
      }),
      new Promise<null>(resolve => {
        timer = setTimeout(() => {
          resolve(null);
          controller.abort();
        }, timeoutMs);
      }),
    ]);
    if (!response) return { availability: null, transientError: false };
    const header = response.ok && response.headers.get('Server-Timing');
    return {
      availability: advertised(header ? header.split(',').map(tok => tok.split(';', 1)[0].trim()) : []),
      transientError: false,
    };
  } catch {
    return { availability: null, transientError: true };
  } finally {
    clearTimeout(timer);
  }
}

// Cache resolved attempts for the lifetime of this document, including React remounts;
// clear transient failures so a subsequent discovery call can recover.
let initial: Promise<CheckOutcome> | undefined;
let retry: Promise<CheckOutcome> | undefined;

export function discoverBridges(report: (bridges: BridgeAvailability) => void) {
  const navigation = window.performance?.getEntriesByType?.('navigation')[0] as
    | PerformanceNavigationTiming
    | undefined;
  if (navigation?.serverTiming) {
    report(advertised(navigation.serverTiming.map(metric => metric.name)));
    return;
  }

  let cancelled = false;
  const activeInitial = (initial ??= checkDocument(1000).then(outcome => {
    if (outcome.transientError && initial === activeInitial) {
      initial = undefined;
    }
    return outcome;
  }));
  void activeInitial.then(async outcome => {
    if (cancelled) return;
    // Release OBS startup after one second, then retry once in the background on timeout.
    report(outcome.availability ?? advertised([]));
    if (outcome.availability || outcome.transientError) return;
    const activeRetry = (retry ??= checkDocument(3000).then(retryOutcome => {
      if (retryOutcome.transientError && retry === activeRetry) {
        retry = undefined;
      }
      return retryOutcome;
    }));
    const recovered = await activeRetry;
    if (!cancelled && recovered.availability && (recovered.availability.iphone || recovered.availability.obs)) {
      report(recovered.availability);
    }
  });
  return () => { cancelled = true; };
}
