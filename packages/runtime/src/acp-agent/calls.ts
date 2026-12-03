import type { LeaderExit } from '@momonga/foundation';
import type { AgentAnswer, AgentCallStart, AgentConnection, AgentConnectionEnd, AgentRefusal } from './connection.ts';
import type { AgentProgram } from './process.ts';
import { failureText } from './scope.ts';
import type { AgentScope } from './scope.ts';

export const SIGNED_OUT_CODE = -32_000;

export const SESSION_NOT_FOUND_CODE = -32_002;

export const METHOD_NOT_FOUND: AgentRefusal = { code: -32_601, message: 'Method not found' };

export const exitText = (command: string, exit: LeaderExit): string => (exit.code === null ? `${command} was ended by signal ${exit.signal}` : `${command} exited with code ${exit.code}`);

export type BodyEnd = Exclude<AgentConnectionEnd, { readonly kind: 'closed' }>;

export const bodyEndOf = (end: AgentConnectionEnd): BodyEnd => {
  if (end.kind === 'closed') throw new Error('the connection of an agent program was closed while its owner still used it; only the release of the owner closes it, after the owner ends');
  return end;
};

export const endText = (command: string, end: BodyEnd, link: { stderr(): string }, program: Pick<AgentProgram, 'stderrFailure'>): string => {
  if (end.kind === 'failed') return failureText(end.error);
  const written = link.stderr().trim();
  const told = written === '' ? exitText(command, end.exit) : written;
  const unread = program.stderrFailure();
  return unread === undefined ? told : `${told} (its error output could not be read: ${unread.message})`;
};

export type AnswerBook = {
  settle(call: number, answer: AgentAnswer<unknown>): void;
  answered(connection: Pick<AgentConnection, 'ended'>, scope: AgentScope, start: AgentCallStart): Promise<AgentAnswer<unknown>>;
};

export const createAnswerBook = (): AnswerBook => {
  const waiting = new Map<number, (answer: AgentAnswer<unknown>) => void>();
  return {
    settle: (call, answer) => waiting.get(call)?.(answer),
    answered: async (connection, scope, start) => {
      if (start.kind === 'ended') return { kind: 'ended', end: await scope.within(() => connection.ended) };
      const answer = await scope.within(
        () =>
          new Promise<AgentAnswer<unknown>>((resolve) => {
            waiting.set(start.call, resolve);
            void connection.ended.then((end) => resolve({ kind: 'ended', end }));
          }),
      );
      waiting.delete(start.call);
      return answer;
    },
  };
};
