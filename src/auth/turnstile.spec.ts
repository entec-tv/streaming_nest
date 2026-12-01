import { BadRequestException } from '@nestjs/common';
import { verifyTurnstile } from './turnstile';

describe('verifyTurnstile', () => {
  const originalFetch = global.fetch;
  afterEach(() => {
    delete process.env.TURNSTILE_SECRET_KEY;
    global.fetch = originalFetch;
  });

  it('is skipped while no secret key is configured', async () => {
    await expect(verifyTurnstile(undefined)).resolves.toBeUndefined();
  });

  it('requires a token once the secret key is set', async () => {
    process.env.TURNSTILE_SECRET_KEY = 'secret';
    await expect(verifyTurnstile(undefined)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('accepts tokens Cloudflare confirms and rejects the rest', async () => {
    process.env.TURNSTILE_SECRET_KEY = 'secret';
    global.fetch = jest.fn().mockResolvedValue({ json: async () => ({ success: true }) }) as any;
    await expect(verifyTurnstile('good')).resolves.toBeUndefined();

    global.fetch = jest.fn().mockResolvedValue({ json: async () => ({ success: false }) }) as any;
    await expect(verifyTurnstile('bad')).rejects.toBeInstanceOf(BadRequestException);
  });
});
