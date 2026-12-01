import { Module } from '@nestjs/common';
import { ClientService } from './client.service';
import { ClientController } from './client.controller';
import { CustomersModule } from '../customers/customers.module';
import { DevicesModule } from '../devices/devices.module';
import { HostsModule } from '../hosts/hosts.module';
import { AuthModule } from '../auth/auth.module';
import { DeviceEventsGuard } from './device-events.guard';

@Module({
  imports: [
    CustomersModule,
    DevicesModule,
    HostsModule,
    AuthModule,
  ],
  providers: [ClientService, DeviceEventsGuard],
  controllers: [ClientController],
})
export class ClientModule {}
