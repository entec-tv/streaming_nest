import { Controller, Post, Body, Get, Put, Delete, Param, UseGuards, Headers, Req } from '@nestjs/common';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { RolesGuard } from './roles.guard';
import { Roles } from './roles.decorator';
import { AdminRole } from '../schemas/admin.schema';
import { verifyTurnstile } from './turnstile';

type CaptchaBody = { turnstileToken?: string };

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('login')
  async login(@Body() body: { username: string; password: string; remember?: boolean } & CaptchaBody, @Req() request: any) {
    await verifyTurnstile(body.turnstileToken, request.ip);
    return this.authService.login(body.username, body.password, body.remember === true);
  }

  @Post('forgot-password')
  async forgotPassword(@Body() body: { username: string } & CaptchaBody, @Req() request: any) {
    await verifyTurnstile(body.turnstileToken, request.ip);
    return this.authService.requestPasswordReset(body.username);
  }

  @Post('reset-password')
  resetPassword(@Body() body: { username: string; code: string; newPassword: string }) {
    return this.authService.resetPassword(body.username, body.code, body.newPassword);
  }

  @Post('setup')
  createAdmin(@Body() body: { username: string; password: string }, @Headers('x-admin-setup-key') setupKey?: string) {
    return this.authService.createInitialAdmin(body.username, body.password, setupKey || '');
  }

  @UseGuards(JwtAuthGuard)
  @Get('me')
  getCurrentAdmin(@Req() request: any) {
    return { _id: request.user.sub, username: request.user.username, role: request.user.role };
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(AdminRole.OWNER)
  @Get('admins')
  getAdmins() {
    return this.authService.getAdmins();
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(AdminRole.OWNER)
  @Post('admins')
  addAdmin(@Body() body: { username: string; password: string; role?: AdminRole }) {
    return this.authService.createAdmin(body.username, body.password, body.role || AdminRole.ADMIN);
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(AdminRole.OWNER)
  @Put('admins/:id')
  updateAdmin(@Param('id') id: string, @Body() body: { username?: string; password?: string; role?: AdminRole }, @Req() request: any) {
    return this.authService.updateAdmin(id, body, String(request.user.sub));
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(AdminRole.OWNER)
  @Delete('admins/:id')
  deleteAdmin(@Param('id') id: string, @Req() request: any) {
    return this.authService.deleteAdmin(id, String(request.user.sub));
  }
}
