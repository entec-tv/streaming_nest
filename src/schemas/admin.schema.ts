import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type AdminDocument = Admin & Document;

export enum AdminRole {
  OWNER = 'owner',
  ADMIN = 'admin',
  VIEWER = 'viewer',
}

@Schema({ timestamps: true })
export class Admin {
  @Prop({ required: true, unique: true })
  username: string;

  @Prop({ required: true })
  password: string;

  @Prop({ type: String, enum: AdminRole, default: AdminRole.ADMIN, index: true })
  role: AdminRole;

  /** bcrypt hash of the pending password-reset code (never the code itself). */
  @Prop({ type: String, default: null, select: false })
  resetCodeHash?: string | null;

  @Prop({ type: Date, default: null, select: false })
  resetCodeExpiresAt?: Date | null;

  @Prop({ type: Number, default: 0, select: false })
  resetCodeAttempts?: number;

  @Prop({ type: Date, default: null, select: false })
  resetCodeSentAt?: Date | null;
}

export const AdminSchema = SchemaFactory.createForClass(Admin);
