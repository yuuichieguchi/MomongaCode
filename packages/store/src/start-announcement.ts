import type { DatabaseSync } from 'node:sqlite';

export type AnnounceStart = (sessionId: string) => boolean;

export const startAnnouncerOf = (db: DatabaseSync): AnnounceStart => {
  const announce = db.prepare('UPDATE sessions SET start_announced = 1 WHERE id = :sessionId AND start_announced = 0');
  return (sessionId) => Number(announce.run({ sessionId }).changes) === 1;
};
