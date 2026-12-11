import { useEffect, useState } from 'react';
import { useData } from './api.ts';
import { EvalPage } from './EvalPage.tsx';
import { Problem } from './Problem.tsx';
import { TraceDetail } from './TraceDetail.tsx';
import { TraceList } from './TraceList.tsx';
import type { Span, Trace } from './types.ts';

function useHash(): string {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const changed = () => setHash(location.hash);
    addEventListener('hashchange', changed);
    return () => removeEventListener('hashchange', changed);
  }, []);
  return hash;
}

function TracePage({ id }: { id: string }) {
  const { data, error, reload } = useData<{ trace: Trace; spans: Span[] }>(`/api/traces/${id}`);
  if (error) return <Problem error={error} retry={reload} />;
  return data ? <TraceDetail trace={data.trace} spans={data.spans} /> : <p className="muted">Loading…</p>;
}

export function App() {
  const hash = useHash();
  const trace = /^#\/trace\/(tr_[A-Za-z0-9_]+)$/.exec(hash)?.[1];
  const evaluation = /^#\/eval(?:\/([a-z0-9-]+))?$/.exec(hash);
  return (
    <>
      <header>
        <h1>
          <a href="#/">OnCall Copilot</a>
        </h1>
        <nav>
          <a href="#/" aria-current={evaluation ? undefined : 'page'}>
            Traces
          </a>
          <a href="#/eval" aria-current={evaluation ? 'page' : undefined}>
            Evaluation
          </a>
        </nav>
      </header>
      <main>
        {evaluation ? <EvalPage runId={evaluation[1]} /> : trace ? <TracePage id={trace} /> : <TraceList />}
      </main>
    </>
  );
}
