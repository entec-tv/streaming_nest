import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { CredentialRateLimitInterceptor } from './auth/credential-rate-limit.interceptor';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.useGlobalInterceptors(new CredentialRateLimitInterceptor());

  // Enable CORS for the admin frontend
  app.enableCors();

  // Global API prefix
  app.setGlobalPrefix('api');

  const port = process.env.PORT ?? 3000;
  await app.listen(port);
  console.log(`🚀 IPTV Manager server started on port ${port}`);
}
bootstrap();
