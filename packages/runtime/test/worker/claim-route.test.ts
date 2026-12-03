import { describe, expect, it } from 'vitest';
import { CONVERSATION_CAPABILITIES } from '@momonga/protocol';
import { claimRouteOf, readPins } from '../../src/worker/pins.ts';
import { capabilitiesFor } from './harness.ts';

const OWN = capabilitiesFor(100_000);

const CONVERSATION_PINS = readPins({ model: 'fm', outputKind: 'conversation', profile: 'p' });

describe('the route of a claim rests on one fact', () => {
  it('a run with pins goes by its pins, whatever the model reports now', () => {
    expect(claimRouteOf(CONVERSATION_PINS, OWN)).toEqual({ kind: 'conversation', pins: CONVERSATION_PINS });
    expect(claimRouteOf(CONVERSATION_PINS, undefined)).toEqual({ kind: 'conversation', pins: CONVERSATION_PINS });
  });

  it('a run with own pins is an own run, even if its model has become a conversation model', () => {
    const own = readPins({ model: 'fm', systemPromptDigest: 'a', toolSetDigest: 'b', capabilities: OWN, roles: {} });
    const route = claimRouteOf(own, CONVERSATION_CAPABILITIES);
    expect(route.kind).toBe('own');
    expect(route.kind === 'own' && route.capabilities).toEqual(OWN);
  });

  it('a run with no pins yet goes by the output kind of its model', () => {
    expect(claimRouteOf(undefined, CONVERSATION_CAPABILITIES)).toEqual({ kind: 'conversation', pins: undefined });
    expect(claimRouteOf(undefined, OWN)).toEqual({ kind: 'own', pins: undefined, capabilities: OWN });
  });

  it('refuses to route a run that has neither pins nor capabilities', () => {
    expect(() => claimRouteOf(undefined, undefined)).toThrow(/neither pins nor capabilities/);
  });
});
