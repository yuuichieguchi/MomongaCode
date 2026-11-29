import { describe, expect, it } from 'vitest';
import { clientReportOf, startedAtText } from '../../src/client/client-report.ts';

const ISO_MILLIS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

describe('startedAt of a client record, for a positive finite timeOrigin (design §3.1)', () => {
  it('writes the epoch as 1970-01-01T00:00:00.000Z', () => {
    expect(startedAtText(0)).toBe('1970-01-01T00:00:00.000Z');
  });

  it('cuts a fraction of a millisecond down instead of rounding it up to the next second', () => {
    expect(startedAtText(999.9996)).toBe('1970-01-01T00:00:00.999Z');
  });

  it('cuts down at the end of a minute and of a day', () => {
    expect(startedAtText(59_999.9996)).toBe('1970-01-01T00:00:59.999Z');
    expect(startedAtText(86_399_999.5)).toBe('1970-01-01T23:59:59.999Z');
  });

  it('cuts down a present-day timeOrigin', () => {
    expect(startedAtText(Date.UTC(2026, 10, 28, 11, 34, 59, 845) + 0.9996)).toBe('2026-11-28T11:34:59.845Z');
  });

  it('keeps a whole millisecond as it is', () => {
    expect(startedAtText(Date.UTC(2026, 10, 28, 11, 34, 59, 845))).toBe('2026-11-28T11:34:59.845Z');
  });

  it('is 24 characters with three fraction digits and Z', () => {
    const text = startedAtText(Date.UTC(2026, 0, 2, 3, 4, 5, 6) + 0.5);
    expect(text).toBe('2026-01-02T03:04:05.006Z');
    expect(text).toHaveLength(24);
    expect(text).toMatch(ISO_MILLIS);
  });
});

describe('values, pid and startedAt a client reports (design §3.1)', () => {
  const timeOrigin = Date.UTC(2026, 10, 28, 11, 34, 59, 845) + 0.25;

  it('reports for each declared name the value of its own environment, and no entry for a name it lacks', () => {
    const report = clientReportOf({ declaredNames: ['HOST_SURFACE_ID', 'HOST_PANE'], env: { HOST_SURFACE_ID: 'surface-1', PATH: '/usr/bin' }, pid: 4242, timeOrigin });
    expect(report).toEqual({ values: { HOST_SURFACE_ID: 'surface-1' }, pid: 4242, startedAt: '2026-11-28T11:34:59.845Z' });
  });

  it('reports no values with no declared names', () => {
    expect(clientReportOf({ declaredNames: [], env: { HOST_SURFACE_ID: 'surface-1' }, pid: 7, timeOrigin }).values).toEqual({});
  });

  it('reports no values at all when its own environment carries MOMONGACODE=1', () => {
    const report = clientReportOf({ declaredNames: ['HOST_SURFACE_ID'], env: { HOST_SURFACE_ID: 'surface-1', MOMONGACODE: '1' }, pid: 4242, timeOrigin });
    expect(report.values).toEqual({});
  });

  it('differs as a nested client in the values alone', () => {
    const own = { declaredNames: ['HOST_SURFACE_ID'], pid: 4242, timeOrigin };
    const outer = clientReportOf({ ...own, env: { HOST_SURFACE_ID: 'surface-1' } });
    const nested = clientReportOf({ ...own, env: { HOST_SURFACE_ID: 'surface-1', MOMONGACODE: '1' } });
    expect({ ...nested, values: outer.values }).toEqual(outer);
    expect(nested).toEqual({ values: {}, pid: 4242, startedAt: '2026-11-28T11:34:59.845Z' });
  });

  it.each(['0', 'true', ''])('reports its values as usual when MOMONGACODE is %j and not 1', (marker) => {
    const report = clientReportOf({ declaredNames: ['HOST_SURFACE_ID'], env: { HOST_SURFACE_ID: 'surface-1', MOMONGACODE: marker }, pid: 4242, timeOrigin });
    expect(report.values).toEqual({ HOST_SURFACE_ID: 'surface-1' });
  });

  it('reports a declared name whose value is the empty string, and no entry for a declared name it lacks', () => {
    const report = clientReportOf({ declaredNames: ['HOST_SURFACE_ID', 'HOST_PANE'], env: { HOST_SURFACE_ID: '' }, pid: 4242, timeOrigin });
    expect(report.values).toEqual({ HOST_SURFACE_ID: '' });
    expect('HOST_PANE' in report.values).toBe(false);
  });
});
