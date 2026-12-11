// Status is always an icon and a word, never color alone.
export type Tone = 'good' | 'warning' | 'critical' | 'neutral';

const ICONS: Record<Tone, string> = { good: '✓', warning: '!', critical: '✗', neutral: '•' };

export function Badge({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return (
    <span className={`badge ${tone}`}>
      <span aria-hidden="true" className="icon">
        {ICONS[tone]}
      </span>
      {children}
    </span>
  );
}

const STATUS: Record<string, [Tone, string]> = {
  answered: ['good', 'answered'],
  insufficient: ['neutral', 'not enough evidence'],
  unverified: ['critical', 'unverified'],
  budget_exceeded: ['warning', 'stopped at a limit'],
  refused: ['warning', 'refused'],
  error: ['critical', 'error'],
  running: ['neutral', 'running'],
};

export function StatusBadge({ status }: { status: string }) {
  const [tone, label] = STATUS[status] ?? ['neutral', status];
  return <Badge tone={tone}>{label}</Badge>;
}
