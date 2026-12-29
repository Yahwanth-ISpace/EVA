// src/app.module.ts
import { Module } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AuditModule } from './audit/audit.module';
import { AuditInterceptor } from './audit/audit.interceptor';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { JwtAuthGuard } from './auth/guards/jwtAuthGuard';
import { RolesGuard } from './auth/guards/roles.guard';
import { PasswordChangeGuard } from './auth/guards/password-change.guard';

import { PrismaModule } from './prisma/prisma.module';
import { PayeeModule } from './payee/payee.module';
import { VerificationModule } from './verification/verification.module';
import { AiModule } from './ai/ai.module';
import { AuthModule } from './auth/auth.module';
import { UserModule } from './user/user.module';
import { PayerModule } from './payer/payer.module';
import { AppointmentModule } from './appointment/appointment.module';
import { OfficeModule } from './offices/office.module';
import { ProviderModule } from './providers/provider.module';
import { TwilioModule } from './twilio/twilio.module';
import { VerificationRequirementModule } from './verification-requirement/verification-requirement.module';
import { ChatModule } from './chat/chat.module';
import { SchedulerModule } from './schedular/scheduler.module';
import { BotTrackerModule } from './bot-tracker/bot-tracker.module';
import { BargeInModule } from './barge-in/barge-in.module';
import { AgentModule } from './agent/agent.module';
import { AppController } from './app.controller';
import { AppService } from './app.service';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),
    AuditModule,
    PrismaModule,
    PayeeModule,
    ProviderModule,
    AppointmentModule,
    OfficeModule,
    PayerModule,
    VerificationModule,
    VerificationRequirementModule,
    AiModule,
    AuthModule,
    UserModule,
    TwilioModule,
    ChatModule,
    SchedulerModule,
    BotTrackerModule,
    BargeInModule,
    AgentModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: PasswordChangeGuard },
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
  ],
})
export class AppModule {}
