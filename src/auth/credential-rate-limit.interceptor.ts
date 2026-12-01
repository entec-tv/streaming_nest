import { CallHandler, ExecutionContext, HttpException, HttpStatus, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, tap } from 'rxjs';
import { createHash } from 'node:crypto';

type Counter = { failures: number; until: number };
@Injectable()
export class CredentialRateLimitInterceptor implements NestInterceptor {
  private readonly counters = new Map<string, Counter>();
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest();
    const response = context.switchToHttp().getResponse();
    const path = String(request.originalUrl || request.url || '').split('?')[0];
    if (!/\/(client\/(auth|register-device|events\/session)|portal\/(login|playlists(?:\/.*)?|subscription\/.*)|auth\/login)$/.test(path)) return next.handle();
    const rawMac = request.body?.macAddress ?? request.query?.macAddress;
    const mac = typeof rawMac === 'string' ? rawMac.toUpperCase().replace(/[^A-F0-9]/g, '') : '';
    const ipKey = `ip:${request.ip || request.socket?.remoteAddress || 'unknown'}`;
    // Admin panel login: also throttle per username (10 failures / 15 min).
    const rawUser = /\/auth\/login$/.test(path) ? request.body?.username : undefined;
    const user = typeof rawUser === 'string' ? rawUser.trim().toLowerCase() : '';
    const identityKey = /^[A-F0-9]{12}$/.test(mac)
      ? `device:${createHash('sha256').update(mac).digest('hex')}`
      : user ? `admin:${createHash('sha256').update(user).digest('hex')}` : null;
    const now = Date.now();
    for (const [key, entry] of this.counters) if (entry.until <= now) this.counters.delete(key);
    for (const [key, maximum] of [[ipKey, 500], [identityKey, 10]] as const) {
      const entry = key ? this.counters.get(key) : undefined;
      if (entry && entry.failures >= maximum) {
        response.setHeader('Retry-After', String(Math.max(1, Math.ceil((entry.until - now) / 1000))));
        throw new HttpException('Too many failed authentication attempts. Try again later.', HttpStatus.TOO_MANY_REQUESTS);
      }
    }
    return next.handle().pipe(tap({
      next: () => { if (identityKey) this.counters.delete(identityKey); },
      error: (error: unknown) => {
        if (!(error instanceof HttpException) || error.getStatus() !== HttpStatus.UNAUTHORIZED) return;
        for (const key of [ipKey, identityKey]) {
          if (!key) continue;
          const entry = this.counters.get(key);
          if (entry && entry.until > Date.now()) entry.failures++;
          else {
            if (this.counters.size >= 10000) this.counters.delete(this.counters.keys().next().value!);
            this.counters.set(key, { failures: 1, until: Date.now() + 15 * 60 * 1000 });
          }
        }
      },
    }));
  }
}
