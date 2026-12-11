// Every process validates its own environment at startup and exits with a readable message if it is wrong.
import { z } from 'zod';
import { SEED_NOW } from './shared/time.ts';

export class ConfigError extends Error {
  override name = 'ConfigError';
}

const postgresUrl = z.string().regex(/^postgres(ql)?:\/\//, 'must be a postgres:// URL');
const flag = (fallback: boolean) =>
  z
    .enum(['true', 'false'])
    .default(fallback ? 'true' : 'false')
    .transform((value) => value === 'true');
const positive = (fallback: number) => z.coerce.number().int().positive().default(fallback);

export const dbSetupSchema = z.object({
  ADMIN_DATABASE_URL: postgresUrl,
  DATABASE_URL: postgresUrl,
  MCP_DATABASE_URL: postgresUrl,
  ONCALL_SLACK_USER_IDS: z.string().default(''),
});

export const mcpSchema = z.object({
  MCP_DATABASE_URL: postgresUrl,
  SIM_NOW: z.iso.datetime().default(SEED_NOW),
  TOOL_TIMEOUT_MS: positive(5_000),
  ACTION_TTL_MINUTES: z.coerce.number().int().min(1).max(60).default(15),
  FAULT_INJECT: z.string().default(''),
});

// DATABASE_URL is optional: with it, each evaluated request is also stored as a trace.
export const evalSchema = z.object({
  MCP_DATABASE_URL: postgresUrl,
  DATABASE_URL: postgresUrl.optional(),
  // A recording is only replayed for the model and effort it was made with.
  MODEL: z.string().default('claude-opus-5-5'),
  EFFORT: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('medium'),
  MAX_STEPS: positive(8),
  TOKEN_BUDGET: positive(120_000),
  WALL_CLOCK_MS: positive(120_000),
  SIM_NOW: z.iso.datetime().default(SEED_NOW),
});

const agentShape = {
  DATABASE_URL: postgresUrl,
  MCP_DATABASE_URL: postgresUrl,
  PROVIDER: z.enum(['anthropic', 'stub']).default('anthropic'),
  ANTHROPIC_API_KEY: z.string().optional(),
  MODEL: z.string().default('claude-opus-5-5'),
  EFFORT: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('medium'),
  REFUSAL_FALLBACKS: flag(true),
  MAX_STEPS: positive(8),
  TOKEN_BUDGET: positive(120_000),
  WALL_CLOCK_MS: positive(120_000),
  SIM_NOW: z.iso.datetime().default(SEED_NOW),
  WEB_BASE_URL: z.url().default('http://127.0.0.1:8788'),
};

const needsApiKey = (config: { PROVIDER: string; ANTHROPIC_API_KEY?: string }, ctx: z.RefinementCtx) => {
  if (config.PROVIDER === 'anthropic' && !config.ANTHROPIC_API_KEY) {
    ctx.addIssue({ code: 'custom', path: ['ANTHROPIC_API_KEY'], message: 'is required but not set' });
  }
};

export const agentSchema = z.object(agentShape).superRefine(needsApiKey);

export const slackSchema = z
  .object({
    ...agentShape,
    SLACK_BOT_TOKEN: z.string().startsWith('xoxb-', 'must be a bot token (xoxb-)'),
    SLACK_APP_TOKEN: z.string().startsWith('xapp-', 'must be an app-level token (xapp-)'),
    ONCALL_SLACK_USER_IDS: z.string().default(''),
    ALLOW_SELF_APPROVAL: flag(false),
    MAX_CONCURRENT_REQUESTS: positive(3),
  })
  .superRefine(needsApiKey);

export const webSchema = z
  .object({
    DATABASE_URL: postgresUrl,
    WEB_HOST: z.string().default('127.0.0.1'),
    WEB_PORT: positive(8788),
    WEB_API_TOKEN: z.string().min(16, 'must be at least 16 characters').optional(),
    // Set only inside a container whose port is published on the host's loopback interface.
    WEB_PUBLISHED_ON_LOOPBACK: flag(false),
    SLOW_TRACE_MS: positive(10_000),
  })
  .superRefine((config, ctx) => {
    const loopback = ['127.0.0.1', 'localhost', '::1'].includes(config.WEB_HOST);
    if (!loopback && !config.WEB_API_TOKEN && !config.WEB_PUBLISHED_ON_LOOPBACK) {
      ctx.addIssue({
        code: 'custom',
        path: ['WEB_API_TOKEN'],
        message: 'is required when WEB_HOST is not a loopback address (traces contain user questions)',
      });
    }
  });

export function loadConfig<Schema extends z.ZodType>(
  schema: Schema,
  env: Record<string, string | undefined> = process.env,
): z.infer<Schema> {
  // An empty value, as left by copying .env.example, means "not set".
  const present = Object.fromEntries(
    Object.entries(env).filter(([, value]) => value !== undefined && value !== ''),
  );
  const result = schema.safeParse(present);
  if (result.success) return result.data;

  const lines = result.error.issues.map((issue) => {
    const name = String(issue.path[0] ?? '(environment)');
    return `  - ${name}: ${present[name] === undefined ? 'is required but not set' : issue.message}`;
  });
  throw new ConfigError(
    `Invalid configuration:\n${lines.join('\n')}\nSee .env.example for the variable names.`,
  );
}

/** For entry points: print a readable message instead of a stack trace. */
export function loadConfigOrExit<Schema extends z.ZodType>(schema: Schema): z.infer<Schema> {
  try {
    return loadConfig(schema);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}
