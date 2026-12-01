import { BadRequestException } from '@nestjs/common';

/**
 * Cloudflare Turnstile ("I'm not a robot") server-side check.
 *
 * Enforced only when TURNSTILE_SECRET_KEY is set, so the API keeps working
 * until the real keys are configured in the environment.
 */
export function isTurnstileEnabled(): boolean {
  return Boolean(process.env.TURNSTILE_SECRET_KEY?.trim());
}

export async function verifyTurnstile(token: string | undefined, remoteIp?: string): Promise<void> {
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret) return;

  if (!token || typeof token !== 'string') {
    throw new BadRequestException('يرجى تأكيد أنك لست روبوتاً');
  }

  const form = new URLSearchParams({ secret, response: token });
  if (remoteIp) form.set('remoteip', remoteIp);

  let ok = false;
  try {
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(8000),
    });
    const data = (await res.json()) as { success?: boolean };
    ok = data.success === true;
  } catch {
    ok = false;
  }

  if (!ok) throw new BadRequestException('فشل التحقق من أنك لست روبوتاً، حاول مرة أخرى');
}
