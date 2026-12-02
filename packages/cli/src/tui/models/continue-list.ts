import type { PlanAccountRef, PlanAccountView } from '@momonga/protocol';
import { accountsOf } from '../../plan/accounts.ts';

export const accountOfRef = (ref: PlanAccountRef, accounts: readonly PlanAccountView[]): PlanAccountView | undefined => {
  const records = accountsOf(ref.profile, accounts);
  const label = ref.account ?? records.find((record) => record.active)?.label;
  return records.find((record) => record.label === label);
};

export const planAccountPaused = (ref: PlanAccountRef, accounts: readonly PlanAccountView[]): boolean => accountOfRef(ref, accounts)?.paused !== undefined;

export const continuesWith = (entry: { readonly id: string; readonly chain: readonly { readonly plan?: PlanAccountRef }[] }, current: string | undefined, accounts: readonly PlanAccountView[]): boolean => {
  if (entry.id === current) return false;
  const plan = entry.chain[0]?.plan;
  return plan === undefined || !planAccountPaused(plan, accounts);
};
