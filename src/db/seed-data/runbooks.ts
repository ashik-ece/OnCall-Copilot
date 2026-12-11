// Runbooks are markdown files. Section anchors are the stable IDs that answers cite.
import { readdir, readFile } from 'node:fs/promises';

const DIR = new URL('../../../db/runbooks/', import.meta.url);

export type Runbook = {
  id: string;
  title: string;
  service: string | null;
  sections: { id: string; heading: string; body: string }[];
};

export function parseRunbook(text: string, file: string): Runbook {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!match) throw new Error(`${file}: missing front matter`);
  const meta = Object.fromEntries(match[1].split('\n').map((line) => line.split(/:\s*(.*)/s).slice(0, 2)));
  if (!meta.id || !meta.title) throw new Error(`${file}: front matter needs id and title`);

  const sections = match[2]
    .split(/^## /m)
    .slice(1)
    .map((block) => {
      const [first, ...rest] = block.split('\n');
      const heading = /^(.*?)\s*\{#([a-z0-9-]+)\}\s*$/.exec(first);
      if (!heading) throw new Error(`${file}: section "${first}" needs an {#anchor}`);
      return { id: `${meta.id}#${heading[2]}`, heading: heading[1], body: rest.join('\n').trim() };
    });
  if (sections.length === 0) throw new Error(`${file}: no sections`);
  return { id: meta.id, title: meta.title, service: meta.service || null, sections };
}

export async function loadRunbooks(): Promise<Runbook[]> {
  const files = (await readdir(DIR)).filter((file) => file.endsWith('.md')).sort();
  return Promise.all(
    files.map(async (file) => parseRunbook(await readFile(new URL(file, DIR), 'utf8'), file)),
  );
}
