import { describe, expect, it } from 'vitest';
import { NEVER_CANCELLED } from '@momonga/testkit';
import {
  declassifyForSovereignSplitExecution,
  proveSovereignSplitExecution,
  rehydrateSovereignAdvice,
  verifySovereignDeclassificationWithZ3,
} from '../src/index.ts';
import type { Z3Api } from '../src/index.ts';
import { SOLVER_MULTI_QUERY_TEST_TIMEOUT_MS, useZ3 } from './harness.ts';

const z3 = useZ3();

describe('Z3-proved Sovereign Split-Execution declassification and non-interference', () => {
  it('strips comments, redacts literals and secrets, alpha-renames symbols, proves UNSAT with Z3, and rehydrates advice locally', async () => {
    const proprietaryTs = [
      '// Confidential Acme Billing Engine - Secret internal key sk-acme-9988776655443322',
      "import { auditLedger } from './internal-ledger.ts';",
      'const ENTERPRISE_MARGIN_BPS = 3750;',
      'const INTERNAL_BILLING_URL = "https://billing.internal.acme.corp/v2/settle";',
      'export async function calculateProprietaryMargin(customerRebateTier: string, rawInvoiceCents: number): Promise<number> {',
      '  if (typeof customerRebateTier === "string" && rawInvoiceCents > 0) {',
      '    await auditLedger(INTERNAL_BILLING_URL, customerRebateTier);',
      '    return Math.round((rawInvoiceCents * ENTERPRISE_MARGIN_BPS) / 10000);',
      '  }',
      '  return 0;',
      '}',
    ].join('\n');

    const ledgerTs = [
      '/* Internal ledger sink with token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456 */',
      'export async function auditLedger(targetEndpointUrl: string, rebateCode: string): Promise<void> {',
      '  if (targetEndpointUrl === "" || rebateCode === "") throw new Error("missing proprietary ledger params");',
      '}',
    ].join('\n');

    const proved = await proveSovereignSplitExecution(
      z3.engine().api,
      {
        question:
          "Why doesn't calculateProprietaryMargin guard integer overflow on rawInvoiceCents in src/billing/proprietary-pricing.ts?",
        context: 'Observed with env token secret-env-token-9991 in /Users/alice/acme-secret-repo.',
        files: [
          { path: 'src/billing/proprietary-pricing.ts', content: proprietaryTs },
          { path: 'src/billing/internal-ledger.ts', content: ledgerTs },
        ],
        workspaceRoot: '/Users/alice/acme-secret-repo',
        envSecrets: ['secret-env-token-9991'],
      },
      {
        solverVersion: 'z3-test',
        budgetMs: SOLVER_MULTI_QUERY_TEST_TIMEOUT_MS,
        signal: NEVER_CANCELLED,
      },
    );

    expect(proved.receipt.status).toBe('proved');
    expect(proved.receipt.solver).toBe('z3-test');
    expect(proved.receipt.anonymizedModulesCount).toBe(2);
    expect(proved.receipt.alphaRenamedSymbolsCount).toBeGreaterThanOrEqual(6);
    expect(proved.receipt.redactedLiteralsCount).toBeGreaterThanOrEqual(5);
    expect(proved.receipt.checkedConfidentialCount).toBeGreaterThanOrEqual(10);
    expect(proved.receipt.leakedWitness).toBeUndefined();

    const payload = proved.bundle.outboundPayload;
    expect(payload).not.toContain('calculateProprietaryMargin');
    expect(payload).not.toContain('customerRebateTier');
    expect(payload).not.toContain('ENTERPRISE_MARGIN_BPS');
    expect(payload).not.toContain('billing.internal.acme.corp');
    expect(payload).not.toContain('sk-acme-9988776655443322');
    expect(payload).not.toContain('ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456');
    expect(payload).not.toContain('secret-env-token-9991');
    expect(payload).not.toContain('/Users/alice/acme-secret-repo');
    expect(payload).not.toContain('proprietary-pricing.ts');
    expect(payload).not.toContain('3750');
    expect(payload).toContain('MOD_001');
    expect(payload).toContain('MOD_002');
    expect(payload).toContain('SYM_001');

    const symOfCalc = Object.entries(proved.bundle.symbolTable).find(([, orig]) => orig === 'calculateProprietaryMargin')?.[0];
    const symOfCents = Object.entries(proved.bundle.symbolTable).find(([, orig]) => orig === 'rawInvoiceCents')?.[0];
    expect(symOfCalc).toBeDefined();
    expect(symOfCents).toBeDefined();

    const externalAdvice = `In MOD_001, ${symOfCalc} multiplies ${symOfCents} before dividing; clamp ${symOfCents} or use BigInt before calling into MOD_002.`;
    const rehydrated = rehydrateSovereignAdvice(externalAdvice, proved.bundle.symbolTable);
    expect(rehydrated).toBe(
      'In src/billing/proprietary-pricing.ts, calculateProprietaryMargin multiplies rawInvoiceCents before dividing; clamp rawInvoiceCents or use BigInt before calling into src/billing/internal-ledger.ts.',
    );
  });

  it('handles Python hash comments, triple-quoted docstrings, and Rust lifetimes cleanly under Z3 proof', async () => {
    const pyCode = [
      '# Secret internal pipeline key AKIA1234567890ABCDEF',
      'def compute_proprietary_risk_score(account_balance: float) -> float:',
      '    """Confidential risk formula for internal underwriting tier."""',
      '    secret_weight = 0.8425',
      '    return account_balance * secret_weight',
    ].join('\n');

    const rsCode = [
      '// Proprietary zero-copy frame parser',
      "pub fn parse_proprietary_frame<'a>(frame_bytes: &'a [u8]) -> Option<&'a [u8]> {",
      '    if frame_bytes.len() > 64 {',
      '        return Some(&frame_bytes[0..1]);',
      '    }',
      '    None',
      '}',
    ].join('\n');

    const proved = await proveSovereignSplitExecution(
      z3.engine().api,
      {
        question: 'Review compute_proprietary_risk_score and parse_proprietary_frame for boundary bugs.',
        files: [
          { path: 'risk/underwriting.py', content: pyCode },
          { path: 'codec/proprietary_frame.rs', content: rsCode },
        ],
      },
      {
        budgetMs: SOLVER_MULTI_QUERY_TEST_TIMEOUT_MS,
        signal: NEVER_CANCELLED,
      },
    );

    expect(proved.receipt.status).toBe('proved');
    expect(proved.bundle.outboundPayload).not.toContain('AKIA1234567890ABCDEF');
    expect(proved.bundle.outboundPayload).not.toContain('underwriting');
    expect(proved.bundle.outboundPayload).not.toContain('0.8425');
    expect(proved.bundle.outboundPayload).not.toContain('compute_proprietary_risk_score');
    expect(proved.bundle.outboundPayload).not.toContain('parse_proprietary_frame');
    expect(proved.bundle.outboundPayload).toContain("'a");
  });

  it('refutes with exact witness via Z3 when a confidential literal or identifier leaks into outboundPayload', async () => {
    const bundle = declassifyForSovereignSplitExecution({
      question: 'Check ProprietaryVaultSigner',
      files: [
        {
          path: 'src/vault/signer.ts',
          content: 'export function ProprietaryVaultSigner(masterHmacSecret: string): string { return "vault-prod-pepper-7788"; }',
        },
      ],
    });

    const tamperedSubstring = `${bundle.outboundPayload}\nleaked="vault-prod-pepper-7788"`;
    const subRefuted = await verifySovereignDeclassificationWithZ3(z3.engine().api, {
      outboundPayload: tamperedSubstring,
      confidentialSubstrings: bundle.confidentialSubstrings,
      confidentialIdentifiers: bundle.confidentialIdentifiers,
      expectModules: true,
      budgetMs: SOLVER_MULTI_QUERY_TEST_TIMEOUT_MS,
      signal: NEVER_CANCELLED,
    });
    expect(subRefuted.status).toBe('refuted');
    expect(subRefuted.leakedWitness).toBe('vault-prod-pepper-7788');

    const tamperedIdentifier = `${bundle.outboundPayload}\nmasterkey`;
    const idRefuted = await verifySovereignDeclassificationWithZ3(z3.engine().api, {
      outboundPayload: tamperedIdentifier,
      confidentialSubstrings: [],
      confidentialIdentifiers: ['masterkey', 'otherSymbol'],
      expectModules: true,
      budgetMs: SOLVER_MULTI_QUERY_TEST_TIMEOUT_MS,
      signal: NEVER_CANCELLED,
    });
    expect(idRefuted.status).toBe('refuted');
    expect(idRefuted.leakedWitness).toBe('masterkey');
  });

  it('returns fail-closed unknown receipt when Z3 solver returns unknown', async () => {
    const fakeApi = {
      Context: class {
        String = {
          const: () => ({
            eq: () => 'eq',
            contains: () => 'contains',
            length: () => ({ gt: () => 'gt' }),
          }),
          val: (v: string) => v,
        };
        Bool = {
          const: () => ({ eq: () => 'beq' }),
        };
        Or = () => 'or';
        isTrue = () => false;
        isString = () => false;
        Solver = class {
          set(): void {}
          push(): void {}
          pop(): void {}
          add(): void {}
          async check(): Promise<'unknown'> {
            return 'unknown';
          }
          reasonUnknown(): string {
            return 'timeout';
          }
        };
      },
    } as unknown as Z3Api;

    const receipt = await verifySovereignDeclassificationWithZ3(fakeApi, {
      outboundPayload: '[[SOVEREIGN_SPLIT_V1]]',
      confidentialSubstrings: ['top-secret-token'],
      confidentialIdentifiers: [],
      budgetMs: 100,
    });
    expect(receipt.status).toBe('unknown');
  });
});
