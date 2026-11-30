import { Module, OnApplicationBootstrap, forwardRef } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { SchedulerService } from './scheduler.service';
import { SchedulerController } from './scheduler.controller';
import { PrismaModule } from '../prisma/prisma.module';
import { AppointmentModule } from '../appointment/appointment.module';
import { TwilioModule } from '../twilio/twilio.module';
import { MongoModule } from '../mongo/mongo.module';

@Module({
  imports: [
    PrismaModule,
    ScheduleModule.forRoot(),
    forwardRef(() => AppointmentModule),
    forwardRef(() => TwilioModule),
    MongoModule,
  ],
  controllers: [SchedulerController],
  providers: [SchedulerService],
  exports: [SchedulerService],
})
export class SchedulerModule implements OnApplicationBootstrap {
  constructor(private readonly schedulerService: SchedulerService) {}

  onApplicationBootstrap(): void {
    this.schedulerService.triggerDispatch();
  }
}
