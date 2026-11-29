import { describe, expect, it } from 'vitest';
import { SAMPLING_FIELDS, samplingRefusalOf } from '@momonga/protocol';
import type { AdapterSampling, Capabilities } from '@momonga/protocol';

const TARGET = { name: 'ollama/qwen3.8:27b', kind: 'ollama' };
const EVERY_FIELD: AdapterSampling = { renders: SAMPLING_FIELDS };
const CANNOT_STOP_THINKING: Capabilities['reasoning'] = { control: 'reasoning_effort', lowest: 'low' };
const CAN_STOP_THINKING: Capabilities['reasoning'] = { control: 'reasoning_effort', lowest: 'none' };
const WITHOUT_THINKING: Capabilities['sampling'] = { accepts: 'without_thinking', topP: { min: 0.9, max: 1 } };

describe('samplingRefusalOf, the one rule the gateway and the runtime share', () => {
  it('accepts a temperature when the adapter renders it and the model declares nothing', () => {
    expect(samplingRefusalOf({ temperature: 0.2 }, TARGET, EVERY_FIELD, {})).toBeUndefined();
  });

  it('accepts a request that carries no sampling field, whatever is declared', () => {
    expect(samplingRefusalOf({}, TARGET, { renders: [] }, { sampling: { accepts: 'none' } })).toBeUndefined();
  });

  it('refuses a field the adapter declares no wire field for', () => {
    expect(samplingRefusalOf({ temperature: 0.2 }, { name: 'claude/sonnet', kind: 'cli-subprocess' }, { renders: [], bound: { label: 'claude', accepts: [] } }, {})).toEqual({
      field: 'temperature',
      targetName: 'claude/sonnet',
      message: 'temperature is not accepted by model "claude/sonnet": the cli-subprocess adapter declares no wire field for it',
    });
  });

  it('refuses a field the bound of the adapter does not accept', () => {
    expect(samplingRefusalOf({ temperature: 0.2 }, TARGET, { renders: SAMPLING_FIELDS, bound: { label: 'API version 2026-10-21', accepts: ['top_p'] } }, {})).toEqual({
      field: 'temperature',
      targetName: TARGET.name,
      message: `temperature is not accepted by model "${TARGET.name}": API version 2026-10-21 accepts no temperature`,
    });
  });

  it('refuses every field of a model whose capabilities.sampling accepts none', () => {
    expect(samplingRefusalOf({ temperature: 0.2 }, TARGET, EVERY_FIELD, { sampling: { accepts: 'none' } })).toEqual({
      field: 'temperature',
      targetName: TARGET.name,
      message: `temperature is not accepted by model "${TARGET.name}": its capabilities.sampling declares that it accepts none`,
    });
  });

  it('refuses a temperature while thinking is on at the requested effort, and accepts it when the effort turns thinking off', () => {
    expect(samplingRefusalOf({ temperature: 0.2, reasoning: { effort: 'none' } }, TARGET, EVERY_FIELD, { sampling: WITHOUT_THINKING, reasoning: CANNOT_STOP_THINKING })).toEqual({
      field: 'temperature',
      targetName: TARGET.name,
      message: `temperature is not accepted by model "${TARGET.name}": its capabilities.sampling accepts only top_p while thinking is on`,
    });
    expect(samplingRefusalOf({ temperature: 0.2, reasoning: { effort: 'none' } }, TARGET, EVERY_FIELD, { sampling: WITHOUT_THINKING, reasoning: CAN_STOP_THINKING })).toBeUndefined();
  });

  it('refuses a top_p outside the range accepted while thinking is on and accepts one inside it', () => {
    expect(samplingRefusalOf({ top_p: 0.5, reasoning: { effort: 'high' } }, TARGET, EVERY_FIELD, { sampling: WITHOUT_THINKING, reasoning: CAN_STOP_THINKING })).toEqual({
      field: 'top_p',
      targetName: TARGET.name,
      message: `top_p is not accepted by model "${TARGET.name}": top_p 0.5 is outside 0.9 to 1, the range its capabilities.sampling accepts while thinking is on`,
    });
    expect(samplingRefusalOf({ top_p: 0.95, reasoning: { effort: 'high' } }, TARGET, EVERY_FIELD, { sampling: WITHOUT_THINKING, reasoning: CAN_STOP_THINKING })).toBeUndefined();
  });

  it('accepts any field of a model that samples freely', () => {
    expect(samplingRefusalOf({ temperature: 0.2, top_p: 0.1, reasoning: { effort: 'high' } }, TARGET, EVERY_FIELD, { sampling: { accepts: 'free' }, reasoning: CANNOT_STOP_THINKING })).toBeUndefined();
  });
});
