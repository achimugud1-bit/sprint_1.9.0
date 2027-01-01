import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { parseState, type AppState } from './logic';
import { readStateRaw, writeStateRaw } from './storage';

interface AppContextValue {
  state: AppState;
  update: (fn: (s: AppState) => AppState) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AppState>(() => parseState(readStateRaw()));

  // Persist after every change. The write is synchronous and small, so it works offline.
  useEffect(() => {
    writeStateRaw(JSON.stringify(state));
  }, [state]);

  const update = useCallback((fn: (s: AppState) => AppState) => setState((prev) => fn(prev)), []);

  const value = useMemo(() => ({ state, update }), [state, update]);
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
