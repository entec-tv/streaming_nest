import { DevicesService } from './devices.service';
import { DeviceStatus } from '../schemas/device.schema';
import { UnauthorizedException, ForbiddenException, BadRequestException } from '@nestjs/common';
describe('Device registration security', () => {
  const mac = 'AA:BB:CC:DD:EE:FF';
  const trialStartsAt = new Date('2026-01-01');
  const trialEndsAt = new Date('2026-01-08');
  function fixture(status = DeviceStatus.ACTIVE) {
    const device = { macAddress: mac, deviceKey: '123456', status, trialStartsAt, trialEndsAt, save: jest.fn() };
    device.save.mockResolvedValue(device);
    const service = new DevicesService({ findOne: jest.fn(() => ({ exec: jest.fn().mockResolvedValue(device) })) } as any, {} as any);
    return { service, device };
  }
  it('rejects another key without modifying the device', async () => {
    const { service, device } = fixture();
    await expect(service.register(mac, '999999')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(device.deviceKey).toBe('123456');
    expect(device.save).not.toHaveBeenCalled();
  });
  it('accepts an existing identity without extending its trial', async () => {
    const { service, device } = fixture();
    await expect(service.register(mac, '123456')).resolves.toBe(device);
    expect(device.trialStartsAt).toEqual(trialStartsAt);
    expect(device.trialEndsAt).toEqual(trialEndsAt);
  });
  it('rejects revoked devices', async () => {
    const { service, device } = fixture(DeviceStatus.REVOKED);
    await expect(service.register(mac, '123456')).rejects.toBeInstanceOf(ForbiddenException);
    expect(device.save).not.toHaveBeenCalled();
  });
  it('rejects malformed credentials', async () => {
    await expect(fixture().service.register(mac, {} as any)).rejects.toBeInstanceOf(BadRequestException);
  });
  it('cannot replace a key by racing first registrations', async () => {
    const existing = { deviceKey: '123456', status: DeviceStatus.ACTIVE };
    const Model = jest.fn().mockImplementation(() => ({ save: jest.fn().mockRejectedValue({ code: 11000 }) }));
    (Model as any).findOne = jest.fn().mockReturnValueOnce({ exec: () => Promise.resolve(null) }).mockReturnValue({ exec: () => Promise.resolve(existing) });
    await expect(new DevicesService(Model as any, {} as any).register(mac, '999999')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(existing.deviceKey).toBe('123456');
  });
});
