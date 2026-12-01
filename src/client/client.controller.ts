import { Controller, Post, Body, Sse, Param, UseGuards, Req, Header } from '@nestjs/common';
import { takeUntil, timer } from 'rxjs';
import { DeviceEventsGuard } from './device-events.guard';
import { ClientService } from './client.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';
import { AdminRole } from '../schemas/admin.schema';

@Controller('client')
export class ClientController {
  constructor(private readonly clientService: ClientService) {}

  @Post('auth')
  @Header('Cache-Control', 'no-store')
  auth(@Body() body: { macAddress: string; deviceKey: string; clientTime?: string }) {
    return this.clientService.auth(body.macAddress, body.deviceKey, body.clientTime);
  }

  @Post('ping')
  ping(@Body() body: { macAddress: string; clientTime?: string }) {
    return this.clientService.ping(body.macAddress, body.clientTime);
  }

  @Post('register-device')
  registerDevice(@Body() body: { macAddress: string; deviceKey: string }) {
    return this.clientService.registerDevice(body.macAddress, body.deviceKey);
  }

  @Post('status')
  getStatus(@Body() body: { macAddress: string; deviceKey?: string }) {
    return this.clientService.getStatus(body.macAddress, body.deviceKey);
  }

  @Post('events/session')
  @Header('Cache-Control', 'no-store')
  createEventsSession(@Body() body: { macAddress: string; deviceKey: string }) {
    return this.clientService.createDeviceEventsSession(body.macAddress, body.deviceKey);
  }

  // The legacy address also requires authorization; a MAC address is not a credential.
  @Sse('events')
  @UseGuards(DeviceEventsGuard)
  sse(@Req() request: { deviceEvents: { mac: string; expiresAt: number } }) {
    return this.clientService.getDeviceSse(request.deviceEvents.mac).pipe(
      takeUntil(timer(Math.max(0, request.deviceEvents.expiresAt - new Date().getTime()))),
    );
  }

  @Post('devices/:macAddress/refresh')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(AdminRole.ADMIN, AdminRole.OWNER)
  triggerRefresh(@Param('macAddress') macAddress: string) {
    this.clientService.triggerDeviceRefresh(macAddress);
    return { success: true };
  }
}
