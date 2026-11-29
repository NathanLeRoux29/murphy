import { systemSleep, systemTimers } from '../../src/api/timers';

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

async function isSettled(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  void promise.then(() => (settled = true));
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
  return settled;
}

describe('systemTimers', () => {
  it('appelle le rappel une fois le délai écoulé', () => {
    const callback = jest.fn();
    systemTimers.setTimeout(callback, 1000);
    jest.advanceTimersByTime(999);
    expect(callback).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('n’appelle pas un rappel annulé', () => {
    const callback = jest.fn();
    const handle = systemTimers.setTimeout(callback, 1000);
    systemTimers.clearTimeout(handle);
    jest.advanceTimersByTime(1000);
    expect(callback).not.toHaveBeenCalled();
  });
});

describe('systemSleep', () => {
  it('se résout une fois le délai écoulé, pas avant', async () => {
    const sleeping = systemSleep(300);
    jest.advanceTimersByTime(299);
    expect(await isSettled(sleeping)).toBe(false);
    jest.advanceTimersByTime(1);
    expect(await isSettled(sleeping)).toBe(true);
  });
});
