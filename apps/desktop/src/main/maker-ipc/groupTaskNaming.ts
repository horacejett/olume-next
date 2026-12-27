import { formatTaskTopicTitle } from '@cindy/maker-shared/session-title';

export interface GroupTaskTopic {
  text: string;
  participant: string;
  channel: string;
}

export function formatGroupTaskName(room: string, participant: string, channel: string, subject?: string) {
  if (subject === undefined) return { title: formatTaskTopicTitle(room, channel, { participant }) };
  const topic: GroupTaskTopic = { text: subject, participant, channel };
  return { title: formatTaskTopicTitle(subject || room, channel, { participant }), topic };
}
