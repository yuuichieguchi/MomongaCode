import { describe, expect, it } from 'vitest';
import { messageOf } from '@momonga/protocol';

describe('the messages of a resume in another folder (design 11)', () => {
  it('resumedInFolder names the folder the session was resumed in', () => {
    expect(messageOf('resumedInFolder', 'cli', { folder: '/work/other' })).toBe('Resumed in /work/other.');
  });

  it('sessionFolderGone names the folder of the session that no longer exists', () => {
    expect(messageOf('sessionFolderGone', 'cli', { folder: '/work/gone' })).toBe('The folder /work/gone of that session no longer exists.');
  });
});
