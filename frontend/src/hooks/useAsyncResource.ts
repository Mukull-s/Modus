import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError } from '../api/client';

export interface AsyncState<T> {
  data: T | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  errorDetails?: string;
  recoveryHint?: string;
  reload: () => void;
}

export function useAsyncResource<T>(
  loader: (signal: AbortSignal) => Promise<T>,
  deps: readonly unknown[],
): AsyncState<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [errorDetails, setErrorDetails] = useState<string | undefined>(undefined);
  const [recoveryHint, setRecoveryHint] = useState<string | undefined>(undefined);
  const [tick, setTick] = useState<number>(0);
  const hasDataRef = useRef(false);

  const reload = useCallback(() => {
    setTick((prev) => prev + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    if (hasDataRef.current) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    setErrorDetails(undefined);
    setRecoveryHint(undefined);

    loader(controller.signal)
      .then((result) => {
        if (!active) return;
        hasDataRef.current = true;
        setData(result);
        setLoading(false);
        setRefreshing(false);
      })
      .catch((err: unknown) => {
        if (!active || controller.signal.aborted) return;
        if (err instanceof ApiClientError) {
          setError(`${err.code}: ${err.message}`);
          setErrorDetails(err.requestId ? `Request ID: ${err.requestId}` : undefined);
          setRecoveryHint(err.recoveryHint);
        } else if (err instanceof Error) {
          setError(err.message);
          setRecoveryHint('Check connectivity and click Retry.');
        } else {
          setError('Unexpected error while fetching data.');
          setRecoveryHint('Retry the request or inspect System Health.');
        }
        setLoading(false);
        setRefreshing(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);

  return { data, loading, refreshing, error, errorDetails, recoveryHint, reload };
}
