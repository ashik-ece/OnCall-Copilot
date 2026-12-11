// Connects Bolt's events to the handlers. Each listener acknowledges first and does not
// await the work, because Slack expects an answer within three seconds.
import type { App } from '@slack/bolt';
import type { Logger } from '../shared/log.ts';
import type { Incoming } from './question.ts';

export type SlackApp = Pick<App, 'event' | 'command' | 'error'>;

export function registerQuestions(
  app: SlackApp,
  handle: (incoming: Incoming) => Promise<void>,
  log: Logger,
): void {
  const run = (incoming: Incoming) =>
    void handle(incoming).catch((error) => log.error('handler failed', { eventId: incoming.eventId, error }));

  // Bolt acknowledges Events API deliveries itself, before this runs.
  app.event('app_mention', async ({ event, body }) => {
    // Never answer a bot, including ourselves.
    if (event.bot_id || !event.user) return;
    run({
      eventId: body.event_id,
      userId: event.user,
      channel: event.channel,
      threadTs: event.thread_ts ?? event.ts,
      text: event.text,
    });
  });

  app.command('/oncall', async ({ command, ack, respond }) => {
    await ack();
    run({
      eventId: command.trigger_id,
      userId: command.user_id,
      channel: command.channel_id,
      text: command.text,
      fallback: (text) => respond({ response_type: 'ephemeral', text }),
    });
  });

  app.error(async (error) => log.error('slack error', { error }));
}
