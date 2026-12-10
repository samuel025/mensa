import { useCallback, useEffect, useRef, useState } from "react";

/** Load something on mount (and on `reload`); optionally poll while it is wanted. */
export function useAsync<T>(load: () => Promise<T>, deps: unknown[], pollMs?: (value: T | undefined) => number | null) {
  const [value, setValue] = useState<T>();
  const [error, setError] = useState<unknown>();
  const [loading, setLoading] = useState(true);
  const valueRef = useRef<T | undefined>(undefined);
  const loadRef = useRef(load);
  loadRef.current = load;
  const pollRef = useRef(pollMs);
  pollRef.current = pollMs;
  valueRef.current = value;

  const run = useCallback(async (quiet: boolean) => {
    if (!quiet) setLoading(true);
    try {
      setValue(await loadRef.current());
      setError(undefined);
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async (first: boolean) => {
      await run(!first);
      if (stop) return;
      const next = pollRef.current?.(valueRef.current) ?? null;
      if (next) timer = setTimeout(() => void tick(false), next);
    };
    void tick(true);
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { value, error, loading, reload: () => run(true) };
}
