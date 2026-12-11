// Connection URLs for the throwaway test database. Defaults match docker-compose.yml.
const admin = process.env.TEST_ADMIN_DATABASE_URL ?? 'postgres://copilot:copilot@127.0.0.1:5433/oncall_test';

function asRole(role: string): string {
  const url = new URL(admin);
  url.username = role;
  url.password = role;
  return url.toString();
}

export const ADMIN_URL = admin;
export const APP_URL = asRole('copilot_app');
export const MCP_URL = asRole('copilot_mcp');
export const ONCALL = 'U_ONCALL_1';
export const ONCALL_2 = 'U_ONCALL_2';
