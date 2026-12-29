import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  forwardRef,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  ServiceBusClient,
  type ServiceBusReceivedMessage,
  type ServiceBusReceiver,
} from '@azure/service-bus';
import { ObjectId } from 'mongodb';
import axios from 'axios';
import { PrismaService } from '../prisma/prisma.service';
import { AgentStatus } from '../prisma/enums';
import { AgentDto } from './dto/agent.dto';
import {
  AppointmentDetailsDto,
  VerificationField,
} from '../appointment/dto/appointment-details.dto';
import { AppointmentService } from '../appointment/appointment.service';
import { TwilioService } from '../twilio/twilio.service';
import { MongoService } from '../mongo/mongo.service';
import {
  sabrinaApiBase,
  sabrinaVerificationCode,
} from '../common/security/sabrina-config';
import { getSabrinaSubscriptionKey } from '../common/security/sabrina-subscription-key';
import { encryptSsnFields } from '../common/security/ssn';

/** Default stale threshold (45 min) for recovering an agent stuck in IN_PROGRESS without an active call. */
const DEFAULT_STALE_AGENT_TIMEOUT_MS = 45 * 60 * 1000;

@Injectable()
export class SchedulerService implements OnModuleDestroy {
  private readonly logger = new Logger(SchedulerService.name);
  private isProcessing = false;
  private pendingDispatch = false;
  private isDestroyed = false;
  private serviceBusClient: ServiceBusClient | null = null;
  private serviceBusConnStr: string | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(forwardRef(() => AppointmentService))
    private readonly appointmentService: AppointmentService,
    @Inject(forwardRef(() => TwilioService))
    private readonly twilioService: TwilioService,
    private readonly mongoService: MongoService,
  ) {}

  async onModuleDestroy(): Promise<void> {
    this.isDestroyed = true;
    await this.closeServiceBusClient();
  }

  /**
   * Non-blocking trigger invoked when an agent becomes READY (e.g. call completed, agent created/enabled)
   * or via manual scheduler endpoint so the next queued Service Bus call starts immediately.
   */
  triggerDispatch(): void {
    if (this.isDestroyed) return;
    if (this.isProcessing) {
      this.pendingDispatch = true;
      return;
    }
    void this.handleCron();
  }

  @Cron(CronExpression.EVERY_10_SECONDS)
  async handleCron(): Promise<void> {
    if (this.isDestroyed) return;
    if (this.isProcessing) {
      this.pendingDispatch = true;
      this.logger.debug(
        'Dispatch cycle already running; queued immediate follow-up check.',
      );
      return;
    }

    this.isProcessing = true;
    try {
      await this.releaseStaleAgentsIfAny();

      const availableAgents = await this.getAvailableAgents();
      if (availableAgents.length === 0) {
        this.logger.debug(
          'No READY agents available; leaving queued calls in Service Bus.',
        );
        return;
      }

      await this.dispatchFromServiceBus(availableAgents);
    } catch (error) {
      this.logger.error(
        'Scheduler dispatch cycle failed',
        error instanceof Error ? error.message : error,
      );
    } finally {
      this.isProcessing = false;
      if (this.pendingDispatch && !this.isDestroyed) {
        this.pendingDispatch = false;
        setImmediate(() => this.triggerDispatch());
      }
    }
  }

  /**
   * Returns all READY agents sorted by least-recently-used (`endTime` ascending),
   * capped by `NO_OF_AGENTS` total active calls only if `NO_OF_AGENTS` is explicitly configured.
   */
  async getAvailableAgents(): Promise<AgentDto[]> {
    const db = await this.prisma.client();
    const readyRaw = await db.orm.Agent.where({
      status: AgentStatus.READY,
    }).all();
    const readyAgents = (this.prisma.withIds(readyRaw) as AgentDto[]).sort(
      (a, b) => {
        const aTime = a.endTime ? new Date(a.endTime).getTime() : 0;
        const bTime = b.endTime ? new Date(b.endTime).getTime() : 0;
        if (aTime !== bTime) return aTime - bTime;
        return (a.name ?? '').localeCompare(b.name ?? '');
      },
    );

    if (readyAgents.length === 0) {
      return [];
    }

    const maxConfiguredRaw = process.env.NO_OF_AGENTS?.trim();
    const maxConfigured = maxConfiguredRaw
      ? Number.parseInt(maxConfiguredRaw, 10)
      : NaN;

    if (!Number.isFinite(maxConfigured) || maxConfigured <= 0) {
      return readyAgents;
    }

    const inProgressRaw = await db.orm.Agent.where({
      status: AgentStatus.IN_PROGRESS,
    }).all();
    const inProgressCount = Array.isArray(inProgressRaw)
      ? inProgressRaw.length
      : 0;

    if (
      maxConfigured === 1 &&
      readyAgents.length + inProgressCount > 1
    ) {
      this.logger.warn(
        `NO_OF_AGENTS=1 is capping parallel calls to 1 despite ${readyAgents.length + inProgressCount} configured agents. Increase or unset NO_OF_AGENTS to allow parallel calls.`,
      );
    }

    const openSlots = Math.max(0, maxConfigured - inProgressCount);
    return readyAgents.slice(0, openSlots);
  }

  /**
   * Atomically transitions an agent from READY -> IN_PROGRESS so concurrent triggers
   * can never assign two calls to the same agent.
   */
  async claimAgent(agentId: string): Promise<boolean> {
    const trimmed = agentId?.trim();
    if (!trimmed) return false;

    const mongoDb = await this.mongoService.getDb();
    const idFilter = ObjectId.isValid(trimmed)
      ? new ObjectId(trimmed)
      : trimmed;

    const updated = await mongoDb.collection('Agent').findOneAndUpdate(
      { _id: idFilter as any, status: AgentStatus.READY },
      {
        $set: {
          status: AgentStatus.IN_PROGRESS,
          startTime: new Date(),
        },
      },
      { returnDocument: 'after' },
    );

    return updated != null;
  }

  /**
   * Releases an agent from IN_PROGRESS -> READY (if it has no active call in memory).
   * Preserves SUSPENDED if an administrator suspended the agent during a call.
   * Returns true if the agent transitioned to READY.
   */
  async releaseAgent(agentId: string): Promise<boolean> {
    const trimmed = agentId?.trim();
    if (!trimmed) return false;

    if (this.twilioService.hasActiveCallForAgent(trimmed)) {
      this.logger.debug(
        `Agent ${trimmed} still has an active call context; skipping release.`,
      );
      return false;
    }

    const mongoDb = await this.mongoService.getDb();
    const idFilter = ObjectId.isValid(trimmed)
      ? new ObjectId(trimmed)
      : trimmed;
    const now = new Date();

    const updated = await mongoDb.collection('Agent').findOneAndUpdate(
      { _id: idFilter as any, status: AgentStatus.IN_PROGRESS },
      {
        $set: {
          status: AgentStatus.READY,
          endTime: now,
        },
      },
      { returnDocument: 'after' },
    );

    if (updated != null) {
      return true;
    }

    // If admin set status to SUSPENDED mid-call, still record endTime without overwriting SUSPENDED.
    await mongoDb.collection('Agent').updateOne(
      { _id: idFilter as any, status: AgentStatus.SUSPENDED },
      { $set: { endTime: now } },
    );
    return false;
  }

  /**
   * Recovers agents stranded in IN_PROGRESS (e.g. after process restart or missed webhook)
   * when they have no active call context and exceeded AGENT_STALE_TIMEOUT_MS.
   */
  private async releaseStaleAgentsIfAny(): Promise<void> {
    const rawTimeout = process.env.AGENT_STALE_TIMEOUT_MS?.trim();
    const parsedTimeout = rawTimeout ? Number.parseInt(rawTimeout, 10) : NaN;
    const staleTimeoutMs =
      Number.isFinite(parsedTimeout) && parsedTimeout > 0
        ? parsedTimeout
        : DEFAULT_STALE_AGENT_TIMEOUT_MS;

    const db = await this.prisma.client();
    const inProgressRaw = await db.orm.Agent.where({
      status: AgentStatus.IN_PROGRESS,
    }).all();
    const inProgress = this.prisma.withIds(inProgressRaw) as AgentDto[];
    if (!inProgress.length) return;

    const now = Date.now();
    for (const agent of inProgress) {
      if (this.twilioService.hasActiveCallForAgent(agent.id)) {
        continue;
      }
      const startedAt = agent.startTime
        ? new Date(agent.startTime).getTime()
        : 0;
      if (!startedAt || now - startedAt >= staleTimeoutMs) {
        const released = await this.releaseAgent(agent.id);
        if (released) {
          this.logger.warn(
            `Recovered stale IN_PROGRESS agent ${agent.name} (${agent.id}) back to READY.`,
          );
        }
      }
    }
  }

  private getServiceBusClient(connectionString: string): ServiceBusClient {
    if (!this.serviceBusClient || this.serviceBusConnStr !== connectionString) {
      void this.closeServiceBusClient();
      this.serviceBusClient = new ServiceBusClient(connectionString);
      this.serviceBusConnStr = connectionString;
    }
    return this.serviceBusClient;
  }

  private async closeServiceBusClient(): Promise<void> {
    const client = this.serviceBusClient;
    this.serviceBusClient = null;
    this.serviceBusConnStr = null;
    if (client) {
      await client.close().catch(() => {});
    }
  }

  /**
   * Pulls up to `availableAgents.length` messages from Azure Service Bus in peekLock mode
   * and dispatches each message to a distinct READY agent in parallel.
   */
  private async dispatchFromServiceBus(
    availableAgents: AgentDto[],
  ): Promise<void> {
    const connectionString = process.env.SERVICE_BUS_CONNECTION_STRING?.trim();
    const queueName = process.env.SERVICE_BUS_QUEUE_NAME?.trim();

    if (!connectionString || !queueName) {
      this.logger.debug(
        'Azure Service Bus connection settings are not configured.',
      );
      return;
    }

    const client = this.getServiceBusClient(connectionString);
    const receiver = client.createReceiver(queueName, {
      receiveMode: 'peekLock',
    });

    try {
      let agentIndex = 0;
      const dispatchTasks: Promise<void>[] = [];

      while (agentIndex < availableAgents.length) {
        const remainingSlots = availableAgents.length - agentIndex;
        const waitMs = agentIndex === 0 ? 4000 : 1000;
        const messages = await receiver.receiveMessages(remainingSlots, {
          maxWaitTimeInMs: waitMs,
        });

        if (!messages || messages.length === 0) {
          break;
        }

        this.logger.log(
          `Fetched ${messages.length} message(s) from Service Bus (${remainingSlots} READY agent slot(s)).`,
        );

        for (const message of messages) {
          const agent = availableAgents[agentIndex++];
          if (!agent) {
            await receiver.abandonMessage(message).catch(() => {});
            continue;
          }
          dispatchTasks.push(
            this.dispatchMessageToAgent(receiver, message, agent),
          );
        }
      }

      if (dispatchTasks.length === 0) {
        this.logger.debug('No appointments waiting in Service Bus queue.');
      } else {
        await Promise.allSettled(dispatchTasks);
      }
    } catch (error) {
      this.logger.warn(
        'Unable to read appointment data from Azure Service Bus.',
        error instanceof Error ? error.message : error,
      );
      await this.closeServiceBusClient();
    } finally {
      await receiver.close().catch(() => {});
    }
  }

  private async dispatchMessageToAgent(
    receiver: ServiceBusReceiver,
    message: ServiceBusReceivedMessage,
    agent: AgentDto,
  ): Promise<void> {
    const rawPayload = this.parseServiceBusPayload(message);
    if (
      !rawPayload ||
      Array.isArray(rawPayload) ||
      !rawPayload.patient?.patientId
    ) {
      this.logger.warn(
        `Invalid or empty appointment payload in Service Bus message ${String(message.messageId ?? 'unknown')}; dead-lettering.`,
      );
      await receiver
        .deadLetterMessage(message, {
          deadLetterReason: 'InvalidAppointmentPayload',
          deadLetterErrorDescription:
            'Message body could not be parsed as an appointment with patient.patientId',
        })
        .catch(() => receiver.completeMessage(message).catch(() => {}));
      this.pendingDispatch = true;
      return;
    }

    const claimed = await this.claimAgent(agent.id);
    if (!claimed) {
      this.logger.warn(
        `Agent ${agent.name} (${agent.id}) is no longer READY; returning message ${String(message.messageId ?? 'unknown')} to Service Bus.`,
      );
      await receiver.abandonMessage(message).catch(() => {});
      this.pendingDispatch = true;
      return;
    }

    try {
      const appointmentData = this.enrichServiceBusAppointment(rawPayload);
      await this.saveRawAppointmentDataToMongo(appointmentData);

      const hasBenefitsInfo =
        appointmentData.benefitsInfo &&
        typeof appointmentData.benefitsInfo === 'object' &&
        Object.keys(appointmentData.benefitsInfo).length > 0;

      const finalAppointment: AppointmentDetailsDto = hasBenefitsInfo
        ? (appointmentData as AppointmentDetailsDto)
        : this.transformAppointmentDataToVerificationFields(appointmentData);

      await this.saveTransformedAppointmentDataToMongo(finalAppointment);
      await this.mongoService.deleteVerificationData(
        String(appointmentData.appointmentId),
        String(appointmentData.patient.patientId),
      );

      finalAppointment.InsuranceCompany_Phone =
        agent.twilioPhoneNumber ||
        finalAppointment.InsuranceCompany_Phone ||
        process.env.INSURANCE_COMPANY_PHONENUMBER;

      finalAppointment.InsuranceCompany_Phone_Ext =
        agent.twilioPhoneNumberExt ||
        finalAppointment.InsuranceCompany_Phone_Ext ||
        process.env.INSURANCE_COMPANY_PHONENUMBER_EXT;

      if (!(finalAppointment.InsuranceCompany_Phone ?? '').trim()) {
        this.logger.error(
          `No destination phone number configured for agent ${agent.name} or appointment ${finalAppointment.appointmentId}; releasing agent.`,
        );
        await this.releaseAgent(agent.id);
        await receiver
          .deadLetterMessage(message, {
            deadLetterReason: 'MissingPhoneNumber',
            deadLetterErrorDescription:
              'Neither agent.twilioPhoneNumber nor InsuranceCompany_Phone is configured',
          })
          .catch(() => receiver.completeMessage(message).catch(() => {}));
        this.pendingDispatch = true;
        return;
      }

      this.logger.log(
        `Initiating parallel call for patient ${finalAppointment.patient.patientName} (appointment=${finalAppointment.appointmentId}) with agent ${agent.name} (${agent.id})`,
      );

      await this.appointmentService.create(finalAppointment, agent.id);
      await receiver.completeMessage(message);

      this.logger.log(
        `Call active and Service Bus message completed for appointment ${finalAppointment.appointmentId} on agent ${agent.name}`,
      );
    } catch (error) {
      this.logger.error(
        `Failed to initiate call for appointment ${rawPayload?.appointmentId ?? 'unknown'} with agent ${agent.name}; releasing agent and returning message to Service Bus.`,
        error instanceof Error ? error.message : error,
      );
      await this.releaseAgent(agent.id).catch(() => {});
      await receiver.abandonMessage(message).catch(() => {});
    }
  }

  private enrichServiceBusAppointment(
    rawPayload: Record<string, any>,
  ): Record<string, any> {
    const benefitsFromEnv = process.env.FIELDS_TO_BE_COLLECTED1?.trim();
    if (benefitsFromEnv) {
      return {
        ...rawPayload,
        benefitsInfo: JSON.parse(benefitsFromEnv),
      };
    }
    return { ...rawPayload };
  }

  async callAppointmentApi(
    agent: AgentDto,
    appointment: AppointmentDetailsDto,
  ) {
    this.logger.log(
      `Calling appointment API for ${appointment.patient.patientName} with agent ${agent.name}`,
    );
    const claimed = await this.claimAgent(agent.id);
    if (!claimed) {
      const db = await this.prisma.client();
      await db.orm.Agent.where({ _id: agent.id }).update({
        status: AgentStatus.IN_PROGRESS,
        startTime: new Date(),
      });
    }

    try {
      await this.appointmentService.create(appointment, agent.id);
    } catch (err) {
      await this.releaseAgent(agent.id).catch(() => {});
      throw err;
    }
  }

  async loginToSabrina() {
    const loginUrl = `${sabrinaApiBase()}/login/login`;

    const payload = {
      username: process.env.SABRINA_USERNAME,
      password: process.env.SABRINA_PASSWORD,
      verificationCode: sabrinaVerificationCode(),
    };

    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Ocp-Apim-Subscription-Key': await getSabrinaSubscriptionKey(),
    };

    try {
      const response = await axios.post(loginUrl, payload, {
        headers,
      });

      return response.data;
    } catch (error: any) {
      this.logger.error(`Status: ${error?.response?.status}`);
      this.logger.error(`Status Text: ${error?.response?.statusText}`);
      this.logger.error(`Axios Message: ${error?.message}`);

      throw error;
    }
  }

  async getAppointments(): Promise<AppointmentDetailsDto | null> {
    try {
      const serviceBusAppointment =
        await this.tryReadAppointmentFromServiceBus();

      this.logger.debug(
        `Service bus appointment ${serviceBusAppointment?.appointmentId ?? 'none'}`,
      );

      if (serviceBusAppointment) {
        return this.enrichServiceBusAppointment(
          serviceBusAppointment,
        ) as AppointmentDetailsDto;
      }

      this.logger.log('No appointments left to verify.');
      return null;
    } catch (error) {
      this.logger.error(
        'Failed to fetch appointment data',
        error instanceof Error ? error.message : error,
      );
      throw error;
    }
  }

  parseServiceBusPayload(
    message: Record<string, any>,
  ): Record<string, any> | null {
    const body = message?.body;

    if (body == null) {
      return null;
    }

    if (typeof body === 'string') {
      try {
        return JSON.parse(body) as Record<string, any>;
      } catch {
        return null;
      }
    }

    if (Buffer.isBuffer(body)) {
      try {
        return JSON.parse(body.toString('utf8')) as Record<string, any>;
      } catch {
        return null;
      }
    }

    if (typeof body === 'object') {
      return body as Record<string, any>;
    }

    return null;
  }

  private async tryReadAppointmentFromServiceBus(): Promise<Record<
    string,
    any
  > | null> {
    const connectionString = process.env.SERVICE_BUS_CONNECTION_STRING?.trim();
    const queueName = process.env.SERVICE_BUS_QUEUE_NAME?.trim();
    if (!connectionString || !queueName) {
      this.logger.debug(
        'Azure Service Bus connection settings are not configured.',
      );
      return null;
    }

    const client = this.getServiceBusClient(connectionString);
    const receiver = client.createReceiver(queueName, {
      receiveMode: 'peekLock',
    });

    try {
      const messages = await receiver.receiveMessages(1, {
        maxWaitTimeInMs: 5000,
      });
      const message = messages[0];

      if (!message) {
        return null;
      }

      const payload = this.parseServiceBusPayload(message);
      await receiver.completeMessage(message);
      return payload;
    } catch (error) {
      this.logger.warn(
        'Unable to read appointment data from Azure Service Bus.',
        error instanceof Error ? error.message : error,
      );
      return null;
    } finally {
      await receiver.close().catch(() => {});
    }
  }

  private async saveRawAppointmentDataToMongo(
    appointmentData: Record<string, any>,
  ) {
    const db = await this.mongoService.getDb();
    const collection = db.collection(
      this.mongoService.getSubrinaAppointmentsCollectionName(),
    );

    const appointmentId = appointmentData?.appointmentId as
      | string
      | number
      | undefined;
    const patientId = appointmentData?.patient?.patientId as string | undefined;
    if (appointmentId != null && patientId != null) {
      const query = {
        patientId: patientId,
        appointmentId: Number(appointmentId),
      };
      const existing = await collection.findOne(query);

      if (existing) {
        await collection.deleteMany(query);
      }
    }

    const document = encryptSsnFields({
      ...appointmentData,
      savedAt: new Date(),
      source: 'scheduler',
    });
    const result = await collection.insertOne(document);
    this.logger.log(
      `Saved raw appointment data to MongoDB: ${result.insertedId}`,
    );
    return result;
  }

  private async saveTransformedAppointmentDataToMongo(
    appointmentData: Record<string, any>,
  ) {
    const collection = await this.mongoService.appointmentsCollection();

    const appointmentId = appointmentData?.appointmentId as
      | string
      | number
      | undefined;
    const patientId = appointmentData?.patient?.patientId as string | undefined;
    if (appointmentId != null && patientId != null) {
      const query = {
        'patient.patientId': patientId,
        appointmentId: Number(appointmentId),
      };
      const existing = await collection.findOne(query);

      if (existing) {
        await collection.deleteMany(query);
      }
    }

    const document = encryptSsnFields({
      ...appointmentData,
      savedAt: new Date(),
      source: 'scheduler',
    });
    const result = await collection.insertOne(document);
    this.logger.log(
      `Saved transformed appointment data to MongoDB: ${result.insertedId}`,
    );
    return result;
  }

  transformAppointmentDataToVerificationFields(
    appointmentData: Record<string, any>,
  ): AppointmentDetailsDto {
    const transformedData: any = { ...appointmentData };

    const verificationFields: VerificationField[] = [];
    let order = 1;

    for (const [key, value] of Object.entries(appointmentData)) {
      if (key === 'history') continue;
      const history = Array.isArray((appointmentData as any).history)
        ? (appointmentData as any).history
        : [];

      for (const item of history) {
        verificationFields.push({
          field: `history.${item.procedureCode}`,
          question: item.question,
          rule: item.rule,
          order: verificationFields.length + 1,
        });
      }

      if (typeof value === 'object' && value !== null && 'question' in value) {
        verificationFields.push({
          question: value.question,
          field: key,
          rule: value.rule || '',
          order,
        });

        delete transformedData[key];

        order++;
      }
    }

    if (
      Array.isArray(appointmentData.history) &&
      appointmentData.history.length > 0
    ) {
      verificationFields.push({
        question: 'Does this patient have any history?',
        field: 'history-list',
        rule: 'Answer should be "Yes" or "No"',
        order,
      });

      order++;

      for (const historyItem of appointmentData.history) {
        if (historyItem.question && historyItem.procedureCode) {
          verificationFields.push({
            question: historyItem.question,
            field: `history.${historyItem.procedureCode}`,
            procedureCode: historyItem.procedureCode,
            dependencies: historyItem.dependencies ?? [],
            rule: historyItem.rule ?? '',
            order,
          });

          order++;
        }
      }
    }

    transformedData.verificationFields = verificationFields;

    return transformedData as AppointmentDetailsDto;
  }
}
