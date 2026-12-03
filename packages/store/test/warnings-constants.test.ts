import { describe, expect, it } from 'vitest';
import { FILE_WARNING_CODE, MODEL_REASONING_UNDECLARED_CODE } from '@momonga/protocol';

describe('the notice codes of the warning state', () => {
  it('names the file facts and the undeclared reasoning form', () => {
    expect(FILE_WARNING_CODE).toBe('file_warning');
    expect(MODEL_REASONING_UNDECLARED_CODE).toBe('model_reasoning_undeclared');
  });
});
