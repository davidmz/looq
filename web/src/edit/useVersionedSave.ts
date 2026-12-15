// Saving an entity that carries a version (If-Match), with the keep mine / take theirs choice
// when somebody changed it in the meantime (412).
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { ApiError } from '../api/errors.ts';

/** The server's current entity from a 412, null for any other error. */
export function currentOf<T>(err: unknown): T | null {
  return err instanceof ApiError && err.status === 412 && err.current ? (err.current as T) : null;
}

/**
 * `save(value, version)` does the request. A 412 keeps `conflict` (the current entity) instead of
 * an error; `keepMine` saves the same value again over the current version, `takeTheirs` drops
 * the value and hands the current entity to the caller.
 */
export function useVersionedSave<T extends { version: number }, V>(
  save: (value: V, version: number) => Promise<T>,
  handlers: { onSaved: (saved: T) => void; onTakeTheirs: (current: T) => void },
) {
  const [conflict, setConflict] = useState<T | null>(null);
  const [mine, setMine] = useState<V | null>(null);
  const mutation = useMutation({
    mutationFn: ({ value, version }: { value: V; version: number }) => save(value, version),
    onSuccess: (saved) => {
      setConflict(null);
      handlers.onSaved(saved);
    },
    onError: (err) => {
      const current = currentOf<T>(err);
      if (current) setConflict(current);
    },
  });
  return {
    run: (value: V, version: number) => {
      setMine(value);
      mutation.mutate({ value, version });
    },
    pending: mutation.isPending,
    /** A failure other than a conflict. */
    error: conflict ? null : mutation.error,
    conflict,
    keepMine: () => {
      if (conflict && mine !== null) mutation.mutate({ value: mine, version: conflict.version });
    },
    takeTheirs: () => {
      if (!conflict) return;
      handlers.onTakeTheirs(conflict);
      setConflict(null);
    },
  };
}
