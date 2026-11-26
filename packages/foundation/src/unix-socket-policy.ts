export type UnixSocketPolicy = { readonly kind: 'limited'; readonly allowed: readonly string[] } | { readonly kind: 'not_limited' };

export const unixSocketPolicyOf = (sandbox: 'seatbelt' | 'bubblewrap' | 'mxc' | 'none', allowed: readonly string[]): UnixSocketPolicy =>
  sandbox === 'none' || sandbox === 'mxc' ? { kind: 'not_limited' } : { kind: 'limited', allowed: [...allowed] };
