import { useCallback, useEffect, useState } from 'react';

const TOKEN_KEY = 'oncall-token';

export class Unauthorized extends Error {}

export const saveToken = (token: string) => sessionStorage.setItem(TOKEN_KEY, token);

async function getJson<T>(path: string): Promise<T> {
  const token = sessionStorage.getItem(TOKEN_KEY);
  const response = await fetch(path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  if (response.status === 401) throw new Unauthorized();
  if (!response.ok)
    throw new Error(response.status === 404 ? 'Not found.' : `The server answered ${response.status}.`);
  return (await response.json()) as T;
}

export function useData<T>(path: string) {
  const [state, setState] = useState<{ path?: string; data?: T; error?: Error }>({});
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let current = true;
    getJson<T>(path).then(
      (data) => current && setState({ path, data }),
      (error: Error) => current && setState({ path, error }),
    );
    return () => {
      current = false;
    };
  }, [path, version]);
  const reload = useCallback(() => setVersion((value) => value + 1), []);
  // A result for an earlier path is not shown as if it belonged to this one.
  return state.path === path ? { ...state, reload } : { reload };
}
