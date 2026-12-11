import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { agentSchema, ConfigError, loadConfig, slackSchema, webSchema } from '../../src/config.ts';

const db = {
  DATABASE_URL: 'postgres://copilot_app:pw@127.0.0.1:5433/oncall',
  MCP_DATABASE_URL: 'postgres://copilot_mcp:pw@127.0.0.1:5433/oncall',
};

describe('loadConfig', () => {
  it('names every missing variable', () => {
    expect(() => loadConfig(slackSchema, db)).toThrow(ConfigError);
    try {
      loadConfig(slackSchema, db);
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain('SLACK_BOT_TOKEN: is required but not set');
      expect(message).toContain('SLACK_APP_TOKEN: is required but not set');
    }
  });

  it('treats an empty value as not set', () => {
    expect(() => loadConfig(agentSchema, { ...db, ANTHROPIC_API_KEY: '' })).toThrow(/ANTHROPIC_API_KEY/);
  });

  it('does not need a model key for the stub provider', () => {
    const config = loadConfig(agentSchema, { ...db, PROVIDER: 'stub' });
    expect(config.MAX_STEPS).toBe(8);
    expect(config.MODEL).toBe('claude-opus-5-5');
  });

  it('refuses to expose traces beyond localhost without a token', () => {
    const env = { DATABASE_URL: db.DATABASE_URL, WEB_HOST: '0.0.0.0' };
    expect(() => loadConfig(webSchema, env)).toThrow(/WEB_API_TOKEN/);
    expect(loadConfig(webSchema, { ...env, WEB_API_TOKEN: 'a-long-enough-token' }).WEB_HOST).toBe('0.0.0.0');
  });

  it('exits a real process with a readable message and no stack trace', () => {
    const script = `import { loadConfigOrExit, webSchema } from './src/config.ts'; loadConfigOrExit(webSchema);`;
    let stderr = '';
    try {
      execFileSync(process.execPath, ['--input-type=module-typescript', '-e', script], {
        env: { PATH: process.env.PATH },
        stdio: 'pipe',
      });
    } catch (error) {
      stderr = String((error as { stderr: Buffer }).stderr);
    }
    expect(stderr).toContain('DATABASE_URL: is required but not set');
    expect(stderr).not.toContain('    at ');
  });
});
