// Replaces the synthetic world with a fresh copy. Approvals history and traces are kept.
import pg from 'pg';
import { generateMetrics } from './seed-data/metrics.ts';
import { loadRunbooks } from './seed-data/runbooks.ts';
import { deploys, incidents, services } from './seed-data/world.ts';

export async function seed(adminUrl: string, rosterIds: string[] = []) {
  const runbooks = await loadRunbooks();
  const metrics = generateMetrics();
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      'TRUNCATE services, deploys, metrics, incidents, incident_events, runbooks, runbook_sections, tickets CASCADE',
    );
    for (const s of services) {
      await client.query('INSERT INTO services VALUES ($1, $2, $3, $4)', [
        s.name,
        s.description,
        s.team,
        [...s.dependsOn],
      ]);
    }
    for (const deploy of deploys) {
      await client.query('INSERT INTO deploys VALUES ($1, $2, $3, $4, $5, $6, $7)', deploy);
    }
    await client.query(
      'INSERT INTO metrics SELECT * FROM unnest($1::text[], $2::text[], $3::timestamptz[], $4::float8[])',
      [metrics.service, metrics.metric, metrics.ts, metrics.value],
    );
    for (const i of incidents) {
      await client.query('INSERT INTO incidents VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [
        i.id,
        i.service,
        i.severity,
        i.status,
        i.title,
        i.summary,
        i.startedAt,
        i.resolvedAt,
      ]);
      for (const [at, note] of i.events) {
        await client.query('INSERT INTO incident_events VALUES ($1, $2, $3)', [i.id, at, note]);
      }
    }
    for (const runbook of runbooks) {
      await client.query('INSERT INTO runbooks VALUES ($1, $2, $3)', [
        runbook.id,
        runbook.title,
        runbook.service,
      ]);
      for (const [position, section] of runbook.sections.entries()) {
        await client.query(
          'INSERT INTO runbook_sections (id, runbook_id, position, heading, body) VALUES ($1, $2, $3, $4, $5)',
          [section.id, runbook.id, position, section.heading, section.body],
        );
      }
    }
    for (const id of rosterIds) {
      await client.query('INSERT INTO oncall_roster (slack_user_id) VALUES ($1) ON CONFLICT DO NOTHING', [
        id,
      ]);
    }
    await client.query('ALTER SEQUENCE rollback_deploy_seq RESTART');
    await client.query('COMMIT');
    return {
      services: services.length,
      deploys: deploys.length,
      metricPoints: metrics.value.length,
      incidents: incidents.length,
      runbooks: runbooks.length,
    };
  } finally {
    await client.end();
  }
}
