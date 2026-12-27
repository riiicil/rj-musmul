// F-03 Bounded Shutdown Teardown utility.
// Guarantees every cleanup step completes within a strict timeout so quit never hangs.
// Pure TypeScript / Node built-ins only; English-only; zero native emoji.

export interface TeardownStep {
  name: string;
  timeoutMs?: number;
  run: () => Promise<void> | void;
}

export interface TeardownStepResult {
  name: string;
  ok: boolean;
  timedOut: boolean;
  durationMs: number;
  error?: string;
}

function normalizeTimeoutMs(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 2500;
  }
  return Math.max(1, Math.trunc(value));
}

export async function runBoundedStep(
  name: string,
  fn: () => Promise<void> | void,
  timeoutMs = 2500
): Promise<TeardownStepResult> {
  const boundMs = normalizeTimeoutMs(timeoutMs);
  const start = Date.now();
  let timer: NodeJS.Timeout | null = null;
  let settled = false;

  const taskPromise = Promise.resolve().then(() => fn());
  // Prevent unhandled rejections if a timed-out step rejects after we move on.
  taskPromise.catch(() => undefined);

  return new Promise<TeardownStepResult>((resolve) => {
    const finish = (result: TeardownStepResult) => {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      resolve(result);
    };

    timer = setTimeout(() => {
      finish({
        name,
        ok: false,
        timedOut: true,
        durationMs: Math.max(0, Date.now() - start),
        error: `Teardown step "${name}" timed out after ${boundMs}ms.`
      });
    }, boundMs);
    timer.unref?.();

    taskPromise.then(
      () => {
        finish({
          name,
          ok: true,
          timedOut: false,
          durationMs: Math.max(0, Date.now() - start)
        });
      },
      (err: unknown) => {
        finish({
          name,
          ok: false,
          timedOut: false,
          durationMs: Math.max(0, Date.now() - start),
          error: err instanceof Error ? err.message : String(err)
        });
      }
    );
  });
}

export async function runBoundedTeardown(
  steps: readonly TeardownStep[],
  defaultTimeoutMs = 2500
): Promise<TeardownStepResult[]> {
  const results: TeardownStepResult[] = [];
  for (const step of steps) {
    const result = await runBoundedStep(
      step.name,
      step.run,
      step.timeoutMs ?? defaultTimeoutMs
    );
    results.push(result);
  }
  return results;
}
