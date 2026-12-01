import { BadRequestException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { AuthService } from './auth.service';
import { sendResetCodeEmail } from './mailer';

jest.mock('./mailer', () => ({ sendResetCodeEmail: jest.fn().mockResolvedValue(undefined) }));

type FakeAdmin = Record<string, any> & { save: jest.Mock };

function makeAdmin(overrides: Record<string, any> = {}): FakeAdmin {
  const admin: FakeAdmin = {
    _id: { toString: () => 'id1' },
    username: 'owner@example.com',
    password: 'old-hash',
    role: 'owner',
    resetCodeHash: null,
    resetCodeExpiresAt: null,
    resetCodeAttempts: 0,
    resetCodeSentAt: null,
    ...overrides,
    save: jest.fn().mockResolvedValue(undefined),
  };
  return admin;
}

function makeService(admin: FakeAdmin | null) {
  const query = { select: jest.fn().mockResolvedValue(admin) };
  const model: any = { findOne: jest.fn().mockReturnValue(query) };
  const jwt: any = { sign: jest.fn((_p, opts) => (opts?.expiresIn ? `token-${opts.expiresIn}` : 'token-default')) };
  return { service: new AuthService(model, jwt), model, jwt };
}

describe('AuthService password reset', () => {
  beforeEach(() => jest.clearAllMocks());

  it('emails a 6-digit code and stores only its hash', async () => {
    const admin = makeAdmin();
    const { service } = makeService(admin);

    const res = await service.requestPasswordReset('owner@example.com');

    expect(res.message).toBeDefined();
    expect(sendResetCodeEmail).toHaveBeenCalledTimes(1);
    const [to, code] = (sendResetCodeEmail as jest.Mock).mock.calls[0];
    expect(to).toBe('owner@example.com');
    expect(code).toMatch(/^\d{6}$/);
    expect(admin.resetCodeHash).not.toBe(code);
    expect(await bcrypt.compare(code, admin.resetCodeHash)).toBe(true);
    expect(admin.resetCodeExpiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it('gives the same answer for unknown emails and sends nothing', async () => {
    const { service } = makeService(null);
    const res = await service.requestPasswordReset('nobody@example.com');
    expect(res.message).toBeDefined();
    expect(sendResetCodeEmail).not.toHaveBeenCalled();
  });

  it('does not resend within the cooldown window', async () => {
    const admin = makeAdmin({ resetCodeSentAt: new Date() });
    const { service } = makeService(admin);
    await service.requestPasswordReset('owner@example.com');
    expect(sendResetCodeEmail).not.toHaveBeenCalled();
  });

  it('resets the password with the right code and clears it', async () => {
    const admin = makeAdmin({
      resetCodeHash: await bcrypt.hash('123456', 4),
      resetCodeExpiresAt: new Date(Date.now() + 60_000),
    });
    const { service } = makeService(admin);

    await service.resetPassword('owner@example.com', '123456', 'new-strong-pass');

    expect(await bcrypt.compare('new-strong-pass', admin.password)).toBe(true);
    expect(admin.resetCodeHash).toBeNull();
  });

  it('rejects a wrong code and counts the attempt', async () => {
    const admin = makeAdmin({
      resetCodeHash: await bcrypt.hash('123456', 4),
      resetCodeExpiresAt: new Date(Date.now() + 60_000),
    });
    const { service } = makeService(admin);

    await expect(service.resetPassword('owner@example.com', '000000', 'new-strong-pass')).rejects.toBeInstanceOf(BadRequestException);
    expect(admin.resetCodeAttempts).toBe(1);
    expect(admin.password).toBe('old-hash');
  });

  it('rejects expired codes and locks after too many attempts', async () => {
    const expired = makeAdmin({ resetCodeHash: await bcrypt.hash('123456', 4), resetCodeExpiresAt: new Date(Date.now() - 1) });
    await expect(makeService(expired).service.resetPassword('owner@example.com', '123456', 'new-strong-pass')).rejects.toBeInstanceOf(BadRequestException);

    const locked = makeAdmin({ resetCodeHash: await bcrypt.hash('123456', 4), resetCodeExpiresAt: new Date(Date.now() + 60_000), resetCodeAttempts: 5 });
    await expect(makeService(locked).service.resetPassword('owner@example.com', '123456', 'new-strong-pass')).rejects.toBeInstanceOf(BadRequestException);
    expect(locked.resetCodeHash).toBeNull();
    expect(locked.password).toBe('old-hash');
  });

  it('rejects short new passwords', async () => {
    const { service } = makeService(makeAdmin());
    await expect(service.resetPassword('owner@example.com', '123456', 'short')).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('AuthService login "remember me"', () => {
  it('issues a 30-day token only when remember is true', async () => {
    const admin = makeAdmin({ password: await bcrypt.hash('secret-pass', 4) });
    const model: any = { findOne: jest.fn().mockResolvedValue(admin) };
    const jwt: any = { sign: jest.fn((_p, opts) => (opts?.expiresIn ? `token-${opts.expiresIn}` : 'token-default')) };
    const service = new AuthService(model, jwt);

    expect((await service.login('owner@example.com', 'secret-pass', true)).access_token).toBe('token-30d');
    expect((await service.login('owner@example.com', 'secret-pass', false)).access_token).toBe('token-default');
  });
});
