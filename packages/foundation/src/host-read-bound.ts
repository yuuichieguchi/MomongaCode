export const HOST_READ_BOUND_MS = 300_000;

export const PLAN_OPERATION_LIMIT: { readonly limitMs: number; readonly label: string } = { limitMs: HOST_READ_BOUND_MS, label: 'the plan operation limit' };
