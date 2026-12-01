import { Injectable, UnauthorizedException, ConflictException, ForbiddenException, OnModuleInit, BadRequestException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { randomInt, timingSafeEqual } from 'node:crypto';
import { Admin, AdminDocument, AdminRole } from '../schemas/admin.schema';
import { sendResetCodeEmail } from './mailer';

const RESET_CODE_MINUTES = 10;
const RESET_CODE_MAX_ATTEMPTS = 5;
const RESET_CODE_RESEND_SECONDS = 60;
const MIN_PASSWORD_LENGTH = 8;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Injectable()
export class AuthService implements OnModuleInit {
  constructor(
    @InjectModel(Admin.name) private adminModel: Model<AdminDocument>,
    private jwtService: JwtService,
  ) {}

  async onModuleInit() {
    await this.adminModel.updateMany(
      { role: { $exists: false } },
      { $set: { role: AdminRole.ADMIN } },
    ).exec();

    const hasOwner = await this.adminModel.exists({ role: AdminRole.OWNER });
    if (hasOwner) return;

    const firstAdmin = await this.adminModel.findOne().sort({ createdAt: 1, _id: 1 }).exec();
    if (firstAdmin) {
      firstAdmin.role = AdminRole.OWNER;
      await firstAdmin.save();
    }
  }

  async login(username: string, password: string, remember = false) {
    const admin = await this.adminModel.findOne({ username });
    if (!admin) throw new UnauthorizedException('بيانات الدخول غير صحيحة');

    const isMatch = await bcrypt.compare(password, admin.password);
    if (!isMatch) throw new UnauthorizedException('بيانات الدخول غير صحيحة');

    const role = admin.role || AdminRole.ADMIN;
    const payload = { sub: admin._id.toString(), username: admin.username, role };
    return {
      // "Remember me" keeps the session for 30 days; otherwise the default 24h applies.
      access_token: remember ? this.jwtService.sign(payload, { expiresIn: '30d' }) : this.jwtService.sign(payload),
      admin: { username: admin.username, role },
    };
  }

  /**
   * Sends a 6-digit reset code to the admin's email (their username).
   * Always answers with the same message so the endpoint cannot be used to discover accounts.
   */
  async requestPasswordReset(username: string) {
    const generic = { message: 'إذا كان البريد مسجلاً لدينا فستصلك رسالة تحتوي على رمز التحقق' };
    const email = String(username || '').trim();
    if (!EMAIL_PATTERN.test(email)) throw new BadRequestException('يرجى إدخال بريد إلكتروني صحيح');

    const admin = await this.adminModel.findOne({ username: email }).select('+resetCodeSentAt');
    if (!admin) return generic;

    if (admin.resetCodeSentAt && Date.now() - admin.resetCodeSentAt.getTime() < RESET_CODE_RESEND_SECONDS * 1000) {
      return generic;
    }

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    admin.resetCodeHash = await bcrypt.hash(code, 10);
    admin.resetCodeExpiresAt = new Date(Date.now() + RESET_CODE_MINUTES * 60 * 1000);
    admin.resetCodeAttempts = 0;
    admin.resetCodeSentAt = new Date();
    await admin.save();

    await sendResetCodeEmail(email, code, RESET_CODE_MINUTES);
    return generic;
  }

  async resetPassword(username: string, code: string, newPassword: string) {
    const invalid = 'الرمز غير صحيح أو منتهي الصلاحية';
    const email = String(username || '').trim();
    if (!/^\d{6}$/.test(String(code || ''))) throw new BadRequestException(invalid);
    if (typeof newPassword !== 'string' || newPassword.length < MIN_PASSWORD_LENGTH) {
      throw new BadRequestException(`كلمة المرور يجب ألا تقل عن ${MIN_PASSWORD_LENGTH} أحرف`);
    }

    const admin = await this.adminModel
      .findOne({ username: email })
      .select('+resetCodeHash +resetCodeExpiresAt +resetCodeAttempts');
    if (!admin || !admin.resetCodeHash || !admin.resetCodeExpiresAt || admin.resetCodeExpiresAt.getTime() < Date.now()) {
      throw new BadRequestException(invalid);
    }

    if ((admin.resetCodeAttempts || 0) >= RESET_CODE_MAX_ATTEMPTS) {
      admin.resetCodeHash = null;
      admin.resetCodeExpiresAt = null;
      await admin.save();
      throw new BadRequestException('تم تجاوز عدد المحاولات، اطلب رمزاً جديداً');
    }

    const matches = await bcrypt.compare(code, admin.resetCodeHash);
    if (!matches) {
      admin.resetCodeAttempts = (admin.resetCodeAttempts || 0) + 1;
      await admin.save();
      throw new BadRequestException(invalid);
    }

    admin.password = await bcrypt.hash(newPassword, 10);
    admin.resetCodeHash = null;
    admin.resetCodeExpiresAt = null;
    admin.resetCodeAttempts = 0;
    await admin.save();
    return { message: 'تم تغيير كلمة المرور بنجاح، يمكنك تسجيل الدخول الآن' };
  }

  async createAdmin(username: string, password: string, role: AdminRole = AdminRole.ADMIN) {
    this.assertValidRole(role);
    const exists = await this.adminModel.findOne({ username });
    if (exists) throw new ConflictException('المستخدم موجود بالفعل');

    const hashed = await bcrypt.hash(password, 10);
    const admin = new this.adminModel({ username, password: hashed, role });
    await admin.save();
    return { _id: admin._id, username: admin.username, role: admin.role, createdAt: (admin as any).createdAt };
  }

  async createInitialAdmin(username: string, password: string, setupKey: string) {
    const configuredKey = process.env.ADMIN_SETUP_SECRET?.trim();
    if (!configuredKey || !setupKey) {
      throw new ForbiddenException('إعداد المدير الأول غير مفعّل');
    }

    const supplied = Buffer.from(setupKey);
    const expected = Buffer.from(configuredKey);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new ForbiddenException('رمز الإعداد غير صحيح');
    }

    if (await this.adminModel.exists({})) {
      throw new ForbiddenException('تم إعداد حساب المدير مسبقاً');
    }

    return this.createAdmin(username, password, AdminRole.OWNER);
  }

  async getAdmins() {
    return this.adminModel.find({}, '-password').sort({ createdAt: -1 });
  }

  async updateAdmin(id: string, updateData: { username?: string; password?: string; role?: AdminRole }, actorId?: string) {
    if (updateData.role !== undefined) this.assertValidRole(updateData.role);
    const admin = await this.adminModel.findById(id);
    if (!admin) throw new ConflictException('المدير غير موجود');

    if (actorId === id && updateData.role && updateData.role !== admin.role) {
      throw new ForbiddenException('لا يمكن تغيير صلاحية حسابك بنفسك؛ استخدم حساب مالك آخر');
    }

    if (updateData.username && updateData.username !== admin.username) {
      const exists = await this.adminModel.findOne({ username: updateData.username });
      if (exists) throw new ConflictException('اسم المستخدم موجود بالفعل');
      admin.username = updateData.username;
    }

    if (updateData.password) {
      admin.password = await bcrypt.hash(updateData.password, 10);
    }

    if (updateData.role && updateData.role !== admin.role) {
      if (admin.role === AdminRole.OWNER && updateData.role !== AdminRole.OWNER) {
        const owners = await this.adminModel.countDocuments({ role: AdminRole.OWNER });
        if (owners <= 1) throw new ConflictException('يجب الإبقاء على مالك واحد على الأقل');
      }
      admin.role = updateData.role;
    }

    await admin.save();
    return { _id: admin._id, username: admin.username, role: admin.role, updatedAt: (admin as any).updatedAt };
  }

  async deleteAdmin(id: string, actorId?: string) {
    const admin = await this.adminModel.findById(id);
    if (!admin) throw new ConflictException('المدير غير موجود');
    if (actorId === id) throw new ForbiddenException('لا يمكن حذف حسابك الحالي؛ استخدم حساب مالك آخر');
    
    // Prevent deleting the last admin
    const count = await this.adminModel.countDocuments();
    if (count <= 1) throw new ConflictException('لا يمكن حذف المدير الوحيد في النظام');

    if (admin.role === AdminRole.OWNER) {
      const owners = await this.adminModel.countDocuments({ role: AdminRole.OWNER });
      if (owners <= 1) throw new ConflictException('يجب الإبقاء على مالك واحد على الأقل');
    }

    await this.adminModel.findByIdAndDelete(id);
    return { message: 'تم الحذف بنجاح' };
  }

  async getCurrentAdmin(id: string) {
    if (!Types.ObjectId.isValid(id)) return null;
    const admin = await this.adminModel.findById(id).select('username role').lean().exec();
    if (!admin) return null;
    return { _id: String(admin._id), username: admin.username, role: admin.role || AdminRole.ADMIN };
  }

  private assertValidRole(role: AdminRole) {
    if (!Object.values(AdminRole).includes(role)) {
      throw new BadRequestException('صلاحية المدير غير صحيحة');
    }
  }
}
