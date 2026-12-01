import { CredentialRateLimitInterceptor } from './credential-rate-limit.interceptor';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { lastValueFrom, of, throwError } from 'rxjs';
describe('Credential attempt limits', () => {
  function fixture() {
    const limiter = new CredentialRateLimitInterceptor();
    const request = { originalUrl: '/api/client/auth', ip: '127.0.0.1', body: { macAddress: 'AA:BB:CC:DD:EE:FF' } };
    const setHeader = jest.fn();
    const context = { switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({ setHeader }) }) } as any;
    return { request, setHeader, invoke: (error?: Error) => lastValueFrom(limiter.intercept(context, { handle: () => error ? throwError(() => error) : of({ ok: true }) })) };
  }
  it('limits wrong credentials across login and registration', async () => {
    const f = fixture();
    for (let i = 0; i < 10; i++) await f.invoke(new UnauthorizedException()).catch(() => {});
    f.request.originalUrl = '/api/client/register-device';
    expect(() => f.invoke()).toThrow('Too many');
    expect(f.setHeader).toHaveBeenCalledWith('Retry-After', expect.any(String));
  });
  it('does not penalize expired subscriptions or correct credentials', async () => {
    const f = fixture();
    for (let i = 0; i < 20; i++) { await f.invoke(new ForbiddenException()).catch(() => {}); await expect(f.invoke()).resolves.toEqual({ ok: true }); }
  });
  it('clears identity failures after a valid login', async () => {
    const f = fixture();
    for (let i = 0; i < 9; i++) await f.invoke(new UnauthorizedException()).catch(() => {});
    await f.invoke();
    await f.invoke(new UnauthorizedException()).catch(() => {});
    await expect(f.invoke()).resolves.toEqual({ ok: true });
  });
});
