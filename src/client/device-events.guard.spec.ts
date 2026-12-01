import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DeviceEventsGuard } from './device-events.guard';
import { ClientService } from './client.service';
import { DeviceStatus } from '../schemas/device.schema';

describe('DeviceEventsGuard and SSE session issuance', () => {
  const jwt = new JwtService({ secret: 'test-device-events-secret' });
  const guard = new DeviceEventsGuard(jwt);

  const mockContext = (authorization?: string) => {
    const request: any = { headers: authorization ? { authorization } : {} };
    return {
      request,
      context: { switchToHttp: () => ({ getRequest: () => request }) } as any,
    };
  };

  it('rejects missing or non-Bearer Authorization headers', () => {
    expect(() => guard.canActivate(mockContext().context)).toThrow(UnauthorizedException);
    expect(() => guard.canActivate(mockContext('Basic abc').context)).toThrow(UnauthorizedException);
  });

  it('rejects tokens with invalid audience, purpose, or MAC', () => {
    const wrongAud = jwt.sign({ purpose: 'device-events', mac: 'AABBCCDDEEFF' }, { audience: 'other', expiresIn: 60 });
    const wrongPurpose = jwt.sign({ purpose: 'admin', mac: 'AABBCCDDEEFF' }, { audience: 'entec-device-events', expiresIn: 60 });
    const badMac = jwt.sign({ purpose: 'device-events', mac: 'NOT-A-MAC' }, { audience: 'entec-device-events', expiresIn: 60 });

    expect(() => guard.canActivate(mockContext(`Bearer ${wrongAud}`).context)).toThrow(UnauthorizedException);
    expect(() => guard.canActivate(mockContext(`Bearer ${wrongPurpose}`).context)).toThrow(UnauthorizedException);
    expect(() => guard.canActivate(mockContext(`Bearer ${badMac}`).context)).toThrow(UnauthorizedException);
  });

  it('accepts a valid device-events token and populates request.deviceEvents', () => {
    const token = jwt.sign(
      { purpose: 'device-events', mac: 'AABBCCDDEEFF' },
      { audience: 'entec-device-events', algorithm: 'HS256', expiresIn: 300 },
    );
    const { request, context } = mockContext(`Bearer ${token}`);
    expect(guard.canActivate(context)).toBe(true);
    expect(request.deviceEvents.mac).toBe('AABBCCDDEEFF');
    expect(typeof request.deviceEvents.expiresAt).toBe('number');
  });

  it('issues a valid SSE session token only for matching active device credentials', async () => {
    const device = { macAddress: 'AA:BB:CC:DD:EE:FF', deviceKey: '123456', status: DeviceStatus.ACTIVE };
    const devicesService = { findByMac: jest.fn().mockResolvedValue(device) } as any;
    const service = new ClientService({} as any, devicesService, jwt, {} as any);

    await expect(service.createDeviceEventsSession('invalid', '123456')).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(service.createDeviceEventsSession('AA:BB:CC:DD:EE:FF', '999999')).rejects.toBeInstanceOf(UnauthorizedException);

    const session = await service.createDeviceEventsSession('AA:BB:CC:DD:EE:FF', '123456');
    expect(typeof session.token).toBe('string');
    const { request, context } = mockContext(`Bearer ${session.token}`);
    expect(guard.canActivate(context)).toBe(true);
    expect(request.deviceEvents.mac).toBe('AABBCCDDEEFF');
  });
});
