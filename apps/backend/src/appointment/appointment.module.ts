import { Module, forwardRef } from '@nestjs/common';
import { PrismaModule } from 'src/prisma/prisma.module';
import { MongoModule } from 'src/mongo/mongo.module';
import { TwilioModule } from 'src/twilio/twilio.module';
import { SchedulerModule } from 'src/schedular/scheduler.module';
import { AppointmentController } from './appointment.controller';
import { AppointmentService } from './appointment.service';
import { VerificationModule } from 'src/verification/verification.module';

@Module({
  imports: [
    PrismaModule,
    MongoModule,
    forwardRef(() => VerificationModule),
    forwardRef(() => TwilioModule),
    forwardRef(() => SchedulerModule),
  ],
  controllers: [AppointmentController],
  providers: [AppointmentService],
  exports: [AppointmentService],
})
export class AppointmentModule {}
