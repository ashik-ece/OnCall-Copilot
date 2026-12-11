import type { App } from '@slack/bolt';
import type { Messenger } from './question.ts';

export function createMessenger(client: App['client']): Messenger {
  // Unfurling is off so that a link in an answer is never fetched on its own.
  const quiet = { unfurl_links: false, unfurl_media: false };
  return {
    async post({ channel, threadTs, text, blocks }) {
      const sent = await client.chat.postMessage({
        channel,
        thread_ts: threadTs,
        text,
        blocks: blocks as never,
        ...quiet,
      });
      return { ts: sent.ts! };
    },
    async update({ channel, ts, text, blocks }) {
      await client.chat.update({ channel, ts, text, blocks: (blocks ?? []) as never });
    },
  };
}
