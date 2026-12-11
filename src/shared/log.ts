// Structured JSON logs on stderr. stdout stays clean because the MCP server speaks its protocol there.
import { redact } from './redact.ts';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;
export type Level = keyof typeof LEVELS;

export type Logger = Record<Level, (message: string, fields?: Record<string, unknown>) => void>;

export function createLogger(
  component: string,
  level: Level = (process.env.LOG_LEVEL as Level) || 'info',
  write: (line: string) => void = (line) => process.stderr.write(`${line}\n`),
): Logger {
  const at =
    (lineLevel: Level) =>
    (message: string, fields: Record<string, unknown> = {}) => {
      if (LEVELS[lineLevel] < (LEVELS[level] ?? LEVELS.info)) return;
      const line = { time: new Date().toISOString(), level: lineLevel, component, msg: message, ...fields };
      write(JSON.stringify(redact(line)));
    };
  return { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') };
}
