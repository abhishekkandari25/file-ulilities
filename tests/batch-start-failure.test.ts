import { describe, expect, it } from 'vitest';
import { startFailure } from '../src/renderer/src/components/start-failure';

const ADVICE = 'Try again, or restart the app.';

describe('what the batch bar says when a start fails outright', () => {
  it('drops the prefix Electron puts on an error thrown in the main process', () => {
    const thrown = new Error(
      "Error invoking remote method 'batch:start': Error: Invalid arguments for batch:start.",
    );
    expect(startFailure(thrown)).toBe(
      `Could not start: Invalid arguments for batch:start. ${ADVICE}`,
    );
  });

  it('keeps the words of an error thrown in this window, and ends them as a sentence', () => {
    expect(startFailure(new Error('The passwords could not be handed over'))).toBe(
      `Could not start: The passwords could not be handed over. ${ADVICE}`,
    );
    expect(startFailure(new TypeError('Out of memory!'))).toBe(
      `Could not start: Out of memory! ${ADVICE}`,
    );
  });

  it('drops a typed error name as well', () => {
    const thrown = new Error("Error invoking remote method 'batch:start': TypeError: x is not set");
    expect(startFailure(thrown)).toBe(`Could not start: x is not set. ${ADVICE}`);
  });

  it('still says something when nothing came with the failure', () => {
    expect(startFailure(new Error(''))).toBe(`Could not start. ${ADVICE}`);
    expect(startFailure(undefined)).toBe(`Could not start. ${ADVICE}`);
    expect(startFailure("Error invoking remote method 'batch:start': Error: ")).toBe(
      `Could not start. ${ADVICE}`,
    );
    expect(startFailure('gone')).toBe(`Could not start: gone. ${ADVICE}`);
  });
});
