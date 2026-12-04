import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { AutoClassifierView } from '@momonga/protocol';
import { KEYS, TUI_TEST_TIMEOUT_MS } from '../ink-helpers.ts';
import type { FakePlanOptions } from '../fake-plan-gateway.tsx';
import { shows, startAtRealTiming } from './keys-shown-screen.tsx';
import { QWEN, SIGNED_IN, toRow } from './keys-shown-screen-cases.tsx';
import { freshPlace, writeSettings } from './settings-harness.tsx';

vi.setConfig({ testTimeout: TUI_TEST_TIMEOUT_MS });

const KEY_QWEN = { classifier: QWEN, codeDigest: 'code', datasetDigest: 'dataset' };
const VIEW_QWEN: AutoClassifierView = { model: QWEN, key: KEY_QWEN, measurement: 'not_measured' };

describe('/auto-mode built-in MomongaGuard picker & Esc cancel at real timing', () => {
  it('shows ↓ 177 MB and ↓ 345 MB rows and cancels an in-flight download with Esc without modifying settings.json', async () => {
    const place = freshPlace();
    const initial = {
      models: {
        connections: [{ adapter: 'ollama', baseUrl: 'http://127.0.0.1:11434', models: [{ id: 'qwen3.8:27b', capabilities: { contextWindow: 32768, maxOutputTokens: 8192 } }] }],
      },
    };
    writeSettings(place.userFile, initial);

    let aborted = false;
    let downloadStarted!: () => void;
    const downloadStartedPromise = new Promise<void>((resolve) => {
      downloadStarted = resolve;
    });

    const options: FakePlanOptions = {
      ...SIGNED_IN,
      models: [QWEN],
      billing: { [QWEN]: 'local' },
      settingsPlace: { home: place.home, projectDir: place.project },
      session: { model: QWEN, permissionMode: 'manual', autoClassifier: VIEW_QWEN },
      classifierViews: { [QWEN]: VIEW_QWEN },
      localGuard: {
        arch: 'arm64',
        inspect: async () => 'missing',
        ensure: (_id, { signal, onProgress }) => {
          onProgress?.({ phase: 'model', item: 'onnx/model_int8.onnx', downloadedBytes: 42_000_000, totalBytes: 176_657_060 });
          downloadStarted();
          return new Promise<void>((_resolve, reject) => {
            if (signal.aborted) {
              aborted = true;
              reject(signal.reason);
              return;
            }
            signal.addEventListener(
              'abort',
              () => {
                aborted = true;
                reject(signal.reason);
              },
              { once: true },
            );
          });
        },
        remove: async () => undefined,
      },
    };

    const driver = await startAtRealTiming({ options, ready: '◇ manual' });
    await driver.submit('/auto-mode');
    await driver.untilShown('Auto-mode classifier');
    await driver.settled();

    const frame = driver.frameNow();
    expect(frame).toContain('momonga-guard-small');
    expect(frame).toContain('↓ 177 MB');
    expect(frame).toContain('momonga-guard-base');
    expect(frame).toContain('↓ 345 MB');

    await toRow(driver, 'momonga-guard-small');
    driver.app.stdin.write(KEYS.enter);
    await downloadStartedPromise;
    await driver.untilShown('42 / 177 MB');

    driver.app.stdin.write(KEYS.escape);
    await driver.until(() => aborted, 'download aborted by Esc');
    await driver.untilShown('Auto-mode classifier');
    await driver.settled();

    driver.app.stdin.write(KEYS.escape);
    await driver.untilShown((shown) => !shows('Auto-mode classifier')(shown));
    expect(JSON.parse(fs.readFileSync(place.userFile, 'utf8'))).toEqual(initial);
    driver.app.unmount();
  });

  it('shows built-in MomongaGuard rows under Model settings -> Models for other roles -> Auto-mode classifier and cancels with Esc', async () => {
    const place = freshPlace();
    const initial = {
      models: {
        connections: [{ adapter: 'ollama', baseUrl: 'http://127.0.0.1:11434', models: [{ id: 'qwen3.8:27b', capabilities: { contextWindow: 32768, maxOutputTokens: 8192 } }] }],
      },
    };
    writeSettings(place.userFile, initial);

    let aborted = false;
    let downloadStarted!: () => void;
    const downloadStartedPromise = new Promise<void>((resolve) => {
      downloadStarted = resolve;
    });

    const options: FakePlanOptions = {
      ...SIGNED_IN,
      models: [QWEN],
      billing: { [QWEN]: 'local' },
      settingsPlace: { home: place.home, projectDir: place.project },
      session: { model: QWEN, permissionMode: 'manual', autoClassifier: VIEW_QWEN },
      classifierViews: { [QWEN]: VIEW_QWEN },
      localGuard: {
        arch: 'arm64',
        inspect: async () => 'missing',
        ensure: (_id, { signal, onProgress }) => {
          onProgress?.({ phase: 'runtime', item: 'onnxruntime-node', downloadedBytes: 12_000_000, totalBytes: 115_391_311 });
          downloadStarted();
          return new Promise<void>((_resolve, reject) => {
            signal.addEventListener(
              'abort',
              () => {
                aborted = true;
                reject(signal.reason);
              },
              { once: true },
            );
          });
        },
        remove: async () => undefined,
      },
    };

    const driver = await startAtRealTiming({ options, ready: '◇ manual' });
    await driver.submit('/model');
    await driver.untilShown('Model settings…');
    await driver.settled();
    await toRow(driver, 'Model settings…');
    await driver.step(KEYS.enter, 'Models for other roles');
    await toRow(driver, 'Models for other roles');
    await driver.step(KEYS.enter, 'Models for other roles');
    await toRow(driver, 'Auto-mode classifier');
    await driver.step(KEYS.enter, 'Auto-mode classifier');
    await driver.settled();

    const frame = driver.frameNow();
    expect(frame).toContain('momonga-guard-small');
    expect(frame).toContain('↓ 177 MB');
    expect(frame).toContain('momonga-guard-base');
    expect(frame).toContain('↓ 345 MB');

    await toRow(driver, 'momonga-guard-small');
    driver.app.stdin.write(KEYS.enter);
    await downloadStartedPromise;
    await driver.untilShown('12 / 115 MB');

    driver.app.stdin.write(KEYS.escape);
    await driver.until(() => aborted, 'role flow download aborted by Esc');
    await driver.untilShown('Auto-mode classifier');
    await driver.settled();
    expect(JSON.parse(fs.readFileSync(place.userFile, 'utf8'))).toEqual(initial);
    driver.app.unmount();
  });

  it('shows built-in MomongaMemoryGuard rows on /memory auto model with ↓ 178 MB and ↓ 346 MB and cancels download with Esc', async () => {
    const place = freshPlace();
    const initial = {
      models: {
        connections: [{ adapter: 'ollama', baseUrl: 'http://127.0.0.1:11434', models: [{ id: 'qwen3.8:27b', capabilities: { contextWindow: 32768, maxOutputTokens: 8192 } }] }],
      },
    };
    writeSettings(place.userFile, initial);

    let aborted = false;
    let downloadStarted!: () => void;
    const downloadStartedPromise = new Promise<void>((resolve) => {
      downloadStarted = resolve;
    });

    const options: FakePlanOptions = {
      ...SIGNED_IN,
      models: [QWEN],
      billing: { [QWEN]: 'local' },
      settingsPlace: { home: place.home, projectDir: place.project },
      session: { model: QWEN, permissionMode: 'manual', autoClassifier: VIEW_QWEN },
      classifierViews: { [QWEN]: VIEW_QWEN },
      localGuard: {
        arch: 'arm64',
        inspect: async () => 'missing',
        ensure: (_id, { signal, onProgress }) => {
          onProgress?.({ phase: 'model', item: 'onnx/model_int8.onnx', downloadedBytes: 40_000_000, totalBytes: 177_542_568 });
          downloadStarted();
          return new Promise<void>((_resolve, reject) => {
            signal.addEventListener(
              'abort',
              () => {
                aborted = true;
                reject(signal.reason);
              },
              { once: true },
            );
          });
        },
        remove: async () => undefined,
      },
    };

    const driver = await startAtRealTiming({ options, ready: '◇ manual' });
    await driver.submit('/memory auto model');
    await driver.untilShown('Model for memory auto review');
    await driver.settled();

    const frame = driver.frameNow();
    expect(frame).toContain('momonga-memory-guard-small');
    expect(frame).toContain('↓ 178 MB');
    expect(frame).toContain('momonga-memory-guard-base');
    expect(frame).toContain('↓ 346 MB');

    await toRow(driver, 'momonga-memory-guard-small');
    driver.app.stdin.write(KEYS.enter);
    await downloadStartedPromise;
    await driver.untilShown('40 / 178 MB');

    driver.app.stdin.write(KEYS.escape);
    await driver.until(() => aborted, 'memory guard download aborted by Esc');
    await driver.untilShown('Model for memory auto review');
    await driver.settled();
    expect(JSON.parse(fs.readFileSync(place.userFile, 'utf8'))).toEqual(initial);
    driver.app.unmount();
  });

  it('shows built-in MomongaMemoryGuard under Model settings -> Models for other roles -> Memory auto review and cancels download with Esc', async () => {
    const place = freshPlace();
    const initial = {
      models: {
        connections: [{ adapter: 'ollama', baseUrl: 'http://127.0.0.1:11434', models: [{ id: 'qwen3.8:27b', capabilities: { contextWindow: 32768, maxOutputTokens: 8192 } }] }],
      },
    };
    writeSettings(place.userFile, initial);

    let aborted = false;
    let downloadStarted!: () => void;
    const downloadStartedPromise = new Promise<void>((resolve) => {
      downloadStarted = resolve;
    });

    const options: FakePlanOptions = {
      ...SIGNED_IN,
      models: [QWEN],
      billing: { [QWEN]: 'local' },
      settingsPlace: { home: place.home, projectDir: place.project },
      session: { model: QWEN, permissionMode: 'manual', autoClassifier: VIEW_QWEN },
      classifierViews: { [QWEN]: VIEW_QWEN },
      localGuard: {
        arch: 'arm64',
        inspect: async () => 'missing',
        ensure: (_id, { signal, onProgress }) => {
          onProgress?.({ phase: 'model', item: 'onnx/model_int8.onnx', downloadedBytes: 40_000_000, totalBytes: 177_542_568 });
          downloadStarted();
          return new Promise<void>((_resolve, reject) => {
            signal.addEventListener(
              'abort',
              () => {
                aborted = true;
                reject(signal.reason);
              },
              { once: true },
            );
          });
        },
        remove: async () => undefined,
      },
    };

    const driver = await startAtRealTiming({ options, ready: '◇ manual' });
    await driver.submit('/model');
    await driver.untilShown('Model settings…');
    await driver.settled();
    await toRow(driver, 'Model settings…');
    await driver.step(KEYS.enter, 'Models for other roles');
    await toRow(driver, 'Models for other roles');
    await driver.step(KEYS.enter, 'Models for other roles');
    await toRow(driver, 'Memory auto review');
    await driver.step(KEYS.enter, 'Model for memory auto review');
    await driver.settled();

    const frame = driver.frameNow();
    expect(frame).toContain('momonga-memory-guard-small');
    expect(frame).toContain('↓ 178 MB');
    expect(frame).toContain('momonga-memory-guard-base');
    expect(frame).toContain('↓ 346 MB');

    await toRow(driver, 'momonga-memory-guard-small');
    driver.app.stdin.write(KEYS.enter);
    await downloadStartedPromise;
    await driver.untilShown('40 / 178 MB');

    driver.app.stdin.write(KEYS.escape);
    await driver.until(() => aborted, 'role flow memory guard download aborted by Esc');
    await driver.untilShown('Model for memory auto review');
    await driver.settled();
    expect(JSON.parse(fs.readFileSync(place.userFile, 'utf8'))).toEqual(initial);
    driver.app.unmount();
  });
});
