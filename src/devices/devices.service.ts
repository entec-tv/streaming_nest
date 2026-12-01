import { Injectable, NotFoundException, ConflictException, BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Device, DeviceDocument, DeviceStatus } from '../schemas/device.schema';
import { Customer, CustomerDocument } from '../schemas/customer.schema';

export const ACTIVATION_MONTHS = [1, 3, 6, 9, 12, 24];

@Injectable()
export class DevicesService {
  constructor(
    @InjectModel(Device.name) private deviceModel: Model<DeviceDocument>,
    @InjectModel(Customer.name) private customerModel: Model<CustomerDocument>,
  ) {}

  async findAll(): Promise<any[]> {
    const devices = await this.deviceModel
      .find()
      .select('macAddress status revokedAt revokeReason lastActive trialStartsAt trialEndsAt lifetimeActivatedAt activatedUntil activatedBy activatedAt createdAt customPlaylists')
      .sort({ lastActive: -1 })
      .lean()
      .exec();

    return devices.map(({ customPlaylists, ...device }: any) => ({
      ...device,
      playlistCount: Array.isArray(customPlaylists) ? customPlaylists.length : 0,
    }));
  }

  async findByMac(macAddress: string): Promise<DeviceDocument | null> {
    const regex = this.macAddressRegex(macAddress);
    if (!regex) return null;
    return this.deviceModel.findOne({ macAddress: { $regex: regex } }).exec();
  }

  async searchByMac(macAddress: string): Promise<any | null> {
    const regex = this.macAddressRegex(macAddress);
    if (!regex) return null;
    const device = await this.deviceModel
      .findOne({ macAddress: { $regex: regex } })
      .select('macAddress deviceKey status revokedAt revokeReason lastActive trialStartsAt trialEndsAt lifetimeActivatedAt activatedUntil activatedBy activatedAt createdAt customPlaylists')
      .lean()
      .exec();
    if (!device) return null;
    const { customPlaylists = [], ...safeDevice } = device as any;
    // The portal lists external playlists (on the device) and sources (customer subscriptions on this MAC).
    const normalized = this.normalizeMacAddress((device as any).macAddress || macAddress);
    const customers = await this.customerModel
      .find({ 'subscriptions.macAddress': { $regex: regex } })
      .select('subscriptions.macAddress')
      .lean()
      .exec();
    const sourceCount = (customers as any[]).reduce(
      (total, customer) => total + (customer.subscriptions || []).filter(
        (sub: any) => this.normalizeMacAddress(sub.macAddress || '') === normalized,
      ).length,
      0,
    );
    const externalPlaylistCount = Array.isArray(customPlaylists) ? customPlaylists.length : 0;
    return {
      ...safeDevice,
      playlistCount: externalPlaylistCount + sourceCount,
      externalPlaylistCount,
      sourceCount,
    };
  }

  private normalizeMacAddress(macAddress: string): string {
    return String(macAddress || '').toUpperCase().replace(/[^A-F0-9]/g, '');
  }

  private macAddressRegex(macAddress: string): RegExp | null {
    const normalized = this.normalizeMacAddress(macAddress);
    if (!/^[A-F0-9]{12}$/.test(normalized)) return null;
    return new RegExp(`^${normalized.split('').join('[^A-F0-9]*')}$`, 'i');
  }

  private formatMacAddress(normalized: string): string {
    return normalized.match(/.{2}/g)?.join(':') || normalized;
  }

  async updateDeviceIdentity(currentMac: string, nextMac: string, deviceKey: string): Promise<Device> {
    const key = String(deviceKey || '').trim();
    if (key.length < 6 || key.length > 20) throw new BadRequestException('مفتاح الجهاز يجب أن يتكون من 6 إلى 20 حرفاً');
    const normalizedMac = String(nextMac || '').trim().toUpperCase();
    if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(normalizedMac)) {
      throw new BadRequestException('صيغة الماك أدرس غير صحيحة');
    }
    const device = await this.findByMac(currentMac);
    if (!device) return this.register(normalizedMac, key);
    if (device.status === DeviceStatus.REVOKED) {
      throw new ForbiddenException('تم إيقاف هذا الجهاز من الإدارة');
    }
    const existing = await this.findByMac(normalizedMac);
    if (existing && String(existing._id) !== String(device._id)) {
      throw new ConflictException('عنوان MAC مستخدم لجهاز آخر');
    }
    if (existing?.status === DeviceStatus.REVOKED) {
      throw new ForbiddenException('عنوان MAC مرتبط بجهاز موقوف');
    }
    device.macAddress = normalizedMac;
    device.deviceKey = key;
    return device.save();
  }

  async updateLastActive(macAddress: string, timestamp: Date = new Date()): Promise<void> {
    const cleanMac = macAddress.replace(/[^A-F0-9]/gi, '');
    if (!/^[A-F0-9]{12}$/i.test(cleanMac)) return;
    const regexPattern = cleanMac.split('').join('[:\\-]?');
    const robustRegex = new RegExp(`^[^A-F0-9]*${regexPattern}[^A-F0-9]*$`, 'i');

    await this.deviceModel.updateMany(
      { macAddress: { $regex: robustRegex }, status: { $ne: DeviceStatus.REVOKED } },
      { $set: { lastActive: timestamp } }
    );
  }

  async register(macAddress: string, deviceKey: string): Promise<Device> {
    if (typeof deviceKey !== 'string' || !/^[A-Za-z0-9_-]{4,128}$/.test(deviceKey)) {
      throw new BadRequestException('بيانات الجهاز غير صحيحة');
    }
    const normalized = this.normalizeMacAddress(macAddress);
    if (!/^[A-F0-9]{12}$/.test(normalized)) {
      throw new BadRequestException('صيغة الماك أدرس غير صحيحة');
    }
    const withColons = this.formatMacAddress(normalized);
    
    let device = await this.findByMac(withColons);
    
    if (device) {
      if (device.status === DeviceStatus.REVOKED) {
        throw new ForbiddenException('تم إيقاف هذا الجهاز من الإدارة');
      }
      // Registration is idempotent authentication, never an unauthenticated key reset.
      this.assertDeviceKey(device.deviceKey, deviceKey);
      device.lastActive = new Date();
      if (!device.trialStartsAt) {
        device.trialStartsAt = (device as any).createdAt || new Date();
      }
      if (!device.trialEndsAt) {
        device.trialEndsAt = new Date(new Date(device.trialStartsAt).getTime() + 7 * 24 * 60 * 60 * 1000);
      }
      return device.save();
    }
    
    const now = new Date();
    const trialEndsAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const newDevice = new this.deviceModel({
      macAddress: withColons,
      deviceKey,
      status: DeviceStatus.ACTIVE,
      lastActive: now,
      trialStartsAt: now,
      trialEndsAt,
    });
    try {
      return await newDevice.save();
    } catch (error) {
      // Two first-run requests may race the unique MAC index. Do not upsert a new key.
      if ((error as { code?: number }).code !== 11000) throw error;
      device = await this.findByMac(withColons);
      if (!device) throw error;
      if (device.status === DeviceStatus.REVOKED) throw new ForbiddenException('تم إيقاف هذا الجهاز من الإدارة');
      this.assertDeviceKey(device.deviceKey, deviceKey);
      return device;
    }
  }

  private assertDeviceKey(expected: string, supplied: string): void {
    const digest = (value: string) => createHash('sha256').update(value).digest();
    if (typeof expected !== 'string' || !timingSafeEqual(digest(expected), digest(supplied))) {
      throw new UnauthorizedException('بيانات الجهاز غير صحيحة');
    }
  }

  async getTrialInfo(macAddress: string) {
    const serverNow = new Date();
    let device = await this.findByMac(macAddress);

    if (device?.status === DeviceStatus.REVOKED) {
      const trialStartsAt = device.trialStartsAt || (device as any).createdAt || serverNow;
      const trialEndsAt = device.trialEndsAt || trialStartsAt;
      return {
        serverTime: serverNow.toISOString(),
        trialStartsAt: new Date(trialStartsAt).toISOString(),
        trialEndsAt: new Date(trialEndsAt).toISOString(),
        isTrialActive: false,
        isRevoked: true,
        isLifetime: false,
        activatedUntil: null,
        daysRemaining: 0,
        hoursRemaining: 0,
      };
    }
    
    if (!device) {
      // If not registered yet, default 7 days from now
      const trialEndsAt = new Date(serverNow.getTime() + 7 * 24 * 60 * 60 * 1000);
      return {
        serverTime: serverNow.toISOString(),
        trialStartsAt: serverNow.toISOString(),
        trialEndsAt: trialEndsAt.toISOString(),
        isTrialActive: true,
        isRevoked: false,
        isLifetime: false,
        activatedUntil: null,
        daysRemaining: 7,
        hoursRemaining: 168,
      };
    }

    if (!device.trialStartsAt) {
      device.trialStartsAt = (device as any).createdAt || serverNow;
    }
    if (!device.trialEndsAt) {
      device.trialEndsAt = new Date(new Date(device.trialStartsAt).getTime() + 7 * 24 * 60 * 60 * 1000);
      await device.save();
    }

    const trialEndsAt = new Date(device.trialEndsAt);
    const isTrialActive = serverNow.getTime() < trialEndsAt.getTime();
    const diffMs = trialEndsAt.getTime() - serverNow.getTime();
    const daysRemaining = isTrialActive ? Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24))) : 0;
    const hoursRemaining = isTrialActive ? Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60))) : 0;

    return {
      serverTime: serverNow.toISOString(),
      trialStartsAt: new Date(device.trialStartsAt).toISOString(),
      trialEndsAt: trialEndsAt.toISOString(),
      isTrialActive,
      isRevoked: false,
      isLifetime: Boolean(device.lifetimeActivatedAt),
      activatedUntil: device.activatedUntil ? new Date(device.activatedUntil).toISOString() : null,
      daysRemaining,
      hoursRemaining,
    };
  }

  async getPlaylists(macAddress: string, deviceKey: string) {
    const device = await this.findByMac(macAddress);
    if (!device) throw new NotFoundException('الجهاز غير مسجل');
    if (device.status === DeviceStatus.REVOKED) throw new ForbiddenException('تم إيقاف هذا الجهاز من الإدارة');
    if (device.deviceKey !== deviceKey) throw new ConflictException('رمز الجهاز غير صحيح');
    return device.customPlaylists || [];
  }

  async isRevoked(macAddress: string): Promise<boolean> {
    const device = await this.findByMac(macAddress);
    return device?.status === DeviceStatus.REVOKED;
  }

  async updatePlaylists(macAddress: string, deviceKey: string, playlists: { name: string; url: string }[]) {
    const device = await this.findByMac(macAddress);
    if (!device) throw new NotFoundException('الجهاز غير مسجل');
    if (device.status === DeviceStatus.REVOKED) throw new ForbiddenException('تم إيقاف هذا الجهاز من الإدارة');
    if (device.deviceKey !== deviceKey) throw new ConflictException('رمز الجهاز غير صحيح');
    
    device.customPlaylists = playlists;
    await device.save();
    return device.customPlaylists;
  }

  async revoke(macAddress: string, suppliedDeviceKey?: string) {
    const normalized = this.normalizeMacAddress(macAddress);
    const regex = this.macAddressRegex(macAddress);
    if (!regex) throw new BadRequestException('صيغة الماك أدرس غير صحيحة');

    let device = await this.deviceModel.findOne({ macAddress: { $regex: regex } }).exec();
    const customer = await this.customerModel
      .findOne({ 'subscriptions.macAddress': { $regex: regex } })
      .select('subscriptions.macAddress subscriptions.deviceKey')
      .exec();
    const matchingSubscription = customer?.subscriptions?.find(
      (subscription: any) => this.normalizeMacAddress(subscription.macAddress) === normalized,
    ) as any;
    const deviceKey = device?.deviceKey || String(suppliedDeviceKey || '').trim() || matchingSubscription?.deviceKey;

    if (!device && !deviceKey) {
      throw new NotFoundException('الجهاز غير موجود');
    }

    if (!device) {
      const now = new Date();
      device = new this.deviceModel({
        macAddress: this.formatMacAddress(normalized),
        deviceKey,
        status: DeviceStatus.REVOKED,
        revokedAt: now,
        revokeReason: 'admin',
        trialStartsAt: now,
        trialEndsAt: now,
      });
    } else {
      device.status = DeviceStatus.REVOKED;
      device.revokedAt = new Date();
      device.revokeReason = 'admin';
    }

    await device.save();
    const cleanup = await this.customerModel.updateMany(
      { 'subscriptions.macAddress': { $regex: regex } },
      { $pull: { subscriptions: { macAddress: { $regex: regex } } } },
    ).exec();

    return {
      success: true,
      macAddress: device.macAddress,
      status: device.status,
      removedSubscriptions: cleanup.modifiedCount,
    };
  }

  /**
   * Activates the app on this device for life: flags the device and sets every subscription
   * attached to this MAC to appActive=true with no expiry.
   */
  async activateLifetime(macAddress: string) {
    const regex = this.macAddressRegex(macAddress);
    if (!regex) throw new BadRequestException('صيغة الماك أدرس غير صحيحة');
    const device = await this.deviceModel.findOne({ macAddress: { $regex: regex } }).exec();
    if (!device) throw new NotFoundException('الجهاز غير موجود');
    if (device.status === DeviceStatus.REVOKED) {
      throw new BadRequestException('لا يمكن تفعيل جهاز مسحوب الصلاحية. أعد تفعيل سجله أولاً');
    }
    device.lifetimeActivatedAt = device.lifetimeActivatedAt || new Date();
    await device.save();
    await this.customerModel.updateMany(
      { 'subscriptions.macAddress': { $regex: regex } },
      { $set: { 'subscriptions.$[sub].appActive': true, 'subscriptions.$[sub].appExpiry': null } },
      { arrayFilters: [{ 'sub.macAddress': { $regex: regex } }] },
    ).exec();
    return { success: true, macAddress: device.macAddress, lifetimeActivatedAt: device.lifetimeActivatedAt };
  }

  /**
   * Adds app activation time to a device. The new period starts from the current expiry when it is
   * still in the future (device activation or any subscription on this MAC), otherwise from now.
   * Every subscription on this MAC gets the same expiry so all screens agree.
   */
  async addActivation(macAddress: string, months: number, actor: string) {
    if (!ACTIVATION_MONTHS.includes(months)) throw new BadRequestException('مدة التفعيل غير صحيحة');
    const regex = this.macAddressRegex(macAddress);
    if (!regex) throw new BadRequestException('صيغة الماك أدرس غير صحيحة');
    const device = await this.deviceModel.findOne({ macAddress: { $regex: regex } }).exec();
    if (!device) throw new NotFoundException('الجهاز غير موجود');
    if (device.status === DeviceStatus.REVOKED) throw new BadRequestException('هذا الجهاز مسحوب الصلاحية');
    if (device.lifetimeActivatedAt) throw new BadRequestException('هذا الجهاز مفعل مدى الحياة');

    const normalized = this.normalizeMacAddress(macAddress);
    const customers = await this.customerModel
      .find({ 'subscriptions.macAddress': { $regex: regex } })
      .select('subscriptions.macAddress subscriptions.appActive subscriptions.appExpiry')
      .lean()
      .exec();
    const now = Date.now();
    let base = device.activatedUntil ? new Date(device.activatedUntil).getTime() : 0;
    for (const customer of customers as any[]) {
      for (const sub of customer.subscriptions || []) {
        if (this.normalizeMacAddress(sub.macAddress || '') !== normalized || sub.appActive === false || !sub.appExpiry) continue;
        base = Math.max(base, new Date(sub.appExpiry).getTime());
      }
    }
    const start = new Date(Math.max(base, now));
    const expiry = new Date(start);
    expiry.setMonth(expiry.getMonth() + months);

    device.activatedUntil = expiry;
    device.activatedBy = actor || null;
    device.activatedAt = new Date();
    await device.save();
    await this.customerModel.updateMany(
      { 'subscriptions.macAddress': { $regex: regex } },
      { $set: { 'subscriptions.$[sub].appActive': true, 'subscriptions.$[sub].appExpiry': expiry } },
      { arrayFilters: [{ 'sub.macAddress': { $regex: regex } }] },
    ).exec();
    return { success: true, macAddress: device.macAddress, activatedUntil: expiry.toISOString(), activatedBy: device.activatedBy };
  }

  async restore(macAddress: string) {
    const device = await this.findByMac(macAddress);
    if (!device) throw new NotFoundException('الجهاز غير موجود');
    device.status = DeviceStatus.ACTIVE;
    device.revokedAt = null;
    device.revokeReason = null;
    await device.save();
    return { success: true, device };
  }
}
