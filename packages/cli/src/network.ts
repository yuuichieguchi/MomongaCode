import { createPinnedDerivation, createUserSettingsCache, derivedInputsOf, noKeptRecords, resolveNetwork } from '@momonga/config';
import type { PinnedDerivation, ResolvedSettings } from '@momonga/config';
import { HOST_READ_BOUND_MS, createOutboundDispatcher, installTrust, operationLimit, trustFailureText, outboundFetch } from '@momonga/foundation';
import type { OutboundFetch, OutboundNetwork } from '@momonga/foundation';
import type { CliPorts } from './ports.ts';
import { escapedLines } from './terminal-writer.ts';

const TRUST_READ_LABEL = 'the read of the trusted certificates';

type NetworkPorts = Pick<CliPorts, 'home' | 'env' | 'stderr' | 'files' | 'timers' | 'planProfiles'>;

const warn = (ports: NetworkPorts, message: string): void => {
  ports.stderr.write(`${escapedLines([`momonga: ${message}`])}\n`);
};

const resolveAndInstall = async (ports: NetworkPorts, settings: ResolvedSettings, signal: AbortSignal): Promise<OutboundNetwork> => {
  const config = resolveNetwork(settings.network, ports.env);
  const limit = operationLimit(signal, HOST_READ_BOUND_MS, TRUST_READ_LABEL, ports.timers);
  const trust = await installTrust(config, ports.files, { signal: limit.signal }).finally(() => limit.dispose());
  for (const failure of trust.failures) warn(ports, trustFailureText(failure));
  return { config, trust };
};

const networksByHome = new Map<string, PinnedDerivation<OutboundNetwork>>();

const processLifetime = new AbortController();

const networksOf = (ports: NetworkPorts): PinnedDerivation<OutboundNetwork> => {
  const known = networksByHome.get(ports.home);
  if (known !== undefined) return known;
  const created = createPinnedDerivation<OutboundNetwork>({
    cache: createUserSettingsCache({ planProfiles: ports.planProfiles, env: ports.env, home: ports.home, onWarning: (message) => warn(ports, message), keptRecords: noKeptRecords, sections: { network: true } }),
    signal: processLifetime.signal,
    inputsOf: derivedInputsOf('D4'),
    derive: (settings, _previous, signal) => resolveAndInstall(ports, settings, signal),
    retire: () => undefined,
    onWarning: (message) => warn(ports, message),
  });
  networksByHome.set(ports.home, created);
  return created;
};

export const withOutboundNetwork = async <T>(ports: NetworkPorts, signal: AbortSignal, use: (network: OutboundNetwork) => Promise<T>): Promise<T> => {
  const lease = await networksOf(ports).admit(signal);
  try {
    return await use(lease.value);
  } finally {
    lease.release();
  }
};

const DOWNLOAD_TIMEOUT_MS = 30_000;

const withTimedFetch = async <T>(ports: NetworkPorts, signal: AbortSignal, timeoutMs: number, use: (fetch: OutboundFetch) => Promise<T>): Promise<T> =>
  withOutboundNetwork(ports, signal, async (network) => {
    const dispatcher = createOutboundDispatcher(network, {
      connectReplyTimeoutMs: timeoutMs,
      headersTimeout: timeoutMs,
      bodyTimeout: timeoutMs,
    });
    try {
      return await use(outboundFetch(dispatcher));
    } finally {
      await dispatcher.close();
    }
  });

export const withIdentityReadFetch = async <T>(ports: NetworkPorts, signal: AbortSignal, use: (fetch: OutboundFetch) => Promise<T>): Promise<T> => {
  const { IDENTITY_READ_TIMEOUT_MS } = await import('@momonga/gateway');
  return withTimedFetch(ports, signal, IDENTITY_READ_TIMEOUT_MS, use);
};

export const withDownloadFetch = <T>(ports: NetworkPorts, signal: AbortSignal, use: (fetch: OutboundFetch) => Promise<T>): Promise<T> =>
  withTimedFetch(ports, signal, DOWNLOAD_TIMEOUT_MS, use);
