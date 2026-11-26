import { describe, expect, it } from 'vitest';
import { checkSummary, claimedExecutionChecks } from '@momonga/context';

const summaryOf = (done: string, state = 'working'): string => `GOAL:\nfix bug\nSTATE:\n${state}\nDONE:\n${done}\nTODO:\nnone\nDECISIONS:\nkeep simple\nGUARDRAILS:\nrun tests`;

describe('PoEM summary grounding in checkSummary', () => {
  it('detects passing-check claims in DONE and STATE when ledger has no passing check', () => {
    const summary = summaryOf('All tests passed (`npm test`)');
    expect(claimedExecutionChecks(summary)).toEqual(['All tests passed (`npm test`)']);
    const fidelity = checkSummary(summary, {
      attested: ['npm test'],
      pinned: '',
      critical: [],
      workingState: '',
      verifiedLedgerChecks: [],
      ledgerIntegrity: 'valid',
    });
    expect(fidelity.ungroundedChecks).toEqual(['All tests passed (`npm test`)']);
  });

  it('grounds claims matching passing PoEM ledger checks and flags tampered ledger or unverified commands', () => {
    const summary = summaryOf('`npm test` passed; `npm run build` passed');
    const grounded = checkSummary(summary, {
      attested: ['npm test', 'npm run build'],
      pinned: '',
      critical: [],
      workingState: '',
      verifiedLedgerChecks: [
        { command: 'npm test', exitCode: 0, outcome: 'passed' },
        { command: 'npm run build', exitCode: 0, outcome: 'passed' },
      ],
      ledgerIntegrity: 'valid',
    });
    expect(grounded.ungroundedChecks).toEqual([]);

    const partial = checkSummary(summary, {
      attested: ['npm test', 'npm run build'],
      pinned: '',
      critical: [],
      workingState: '',
      verifiedLedgerChecks: [{ command: 'npm test', exitCode: 0, outcome: 'passed' }],
      ledgerIntegrity: 'valid',
    });
    expect(partial.ungroundedChecks).toEqual(['`npm test` passed; `npm run build` passed']);

    const tampered = checkSummary(summaryOf('All tests passed'), {
      attested: [],
      pinned: '',
      critical: [],
      workingState: '',
      verifiedLedgerChecks: [{ command: 'npm test', exitCode: 0, outcome: 'passed' }],
      ledgerIntegrity: 'tampered',
    });
    expect(tampered.ungroundedChecks).toEqual(['All tests passed']);
  });

  it('ignores failed or TODO check claims', () => {
    const summary = `GOAL:\nx\nSTATE:\nbuild failed with exit 1\nDONE:\nupdated docs\nTODO:\nverify \`npm test\` passes\nDECISIONS:\nx\nGUARDRAILS:\nx`;
    expect(claimedExecutionChecks(summary)).toEqual([]);
  });
});
