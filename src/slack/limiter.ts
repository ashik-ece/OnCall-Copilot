/** One question at a time per user, and a ceiling across everyone. */
export function createLimiter(maxTotal: number) {
  const busy = new Set<string>();
  return {
    acquire(user: string): (() => void) | null {
      if (busy.has(user) || busy.size >= maxTotal) return null;
      busy.add(user);
      return () => void busy.delete(user);
    },
  };
}
