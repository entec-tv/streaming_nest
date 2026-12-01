import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

@Injectable()
export class DeviceEventsGuard implements CanActivate {
  constructor(private readonly jwt: JwtService) {}
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const authorization = String(request.headers.authorization || '');
    try {
      if (!authorization.startsWith('Bearer ')) throw new Error();
      const payload = this.jwt.verify(authorization.slice(7), { audience: 'entec-device-events', algorithms: ['HS256'] });
      if (payload.purpose !== 'device-events' || !/^[A-F0-9]{12}$/.test(payload.mac) || !Number.isFinite(payload.exp)) throw new Error();
      request.deviceEvents = { mac: payload.mac, expiresAt: payload.exp * 1000 };
      return true;
    } catch { throw new UnauthorizedException('A valid device events session is required.'); }
  }
}
