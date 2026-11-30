import { Module, forwardRef } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SchedulerModule } from '../schedular/scheduler.module';
import { AgentController } from './agent.controller';
import { AgentService } from './agent.service';

@Module({
  imports: [PrismaModule, forwardRef(() => SchedulerModule)],
  controllers: [AgentController],
  providers: [AgentService],
})
export class AgentModule {}
