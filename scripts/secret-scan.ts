// Fails if a token-shaped string is in any commit or tracked file, or if .env is tracked.
import { execFileSync } from 'node:child_process';

const PATTERNS: [string, RegExp][] = [
  ['Slack token', /xox[abeoprs]-[A-Za-z0-9-]{10,}/],
  ['Slack app token', /xapp-[0-9]-[A-Za-z0-9-]{10,}/],
  ['Anthropic API key', /sk-ant-[A-Za-z0-9_-]{16,}/],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
];

const git = (...args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

const findings: string[] = [];
const history = git('log', '--all', '-p', '--no-color', '--unified=0');
const files = git('ls-files', '-z').split('\0').filter(Boolean);
const working = git('diff', 'HEAD', '--no-color', '--unified=0');

for (const [name, pattern] of PATTERNS) {
  if (pattern.test(history)) findings.push(`${name} found in commit history`);
  if (pattern.test(working)) findings.push(`${name} found in uncommitted changes`);
}
for (const file of files) {
  if (/(^|\/)\.env(\.|$)/.test(file) && !file.endsWith('.env.example')) findings.push(`${file} is tracked`);
}

if (findings.length > 0) {
  console.error(`Secret scan failed:\n${findings.map((f) => `  - ${f}`).join('\n')}`);
  process.exit(1);
}
console.log(`Secret scan passed (${files.length} tracked files and full history).`);
