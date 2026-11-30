/// <reference types="jest" />
import { ServiceBusClient } from '@azure/service-bus';
import { AgentStatus } from '../prisma/enums';
import { SchedulerService } from './scheduler.service';

jest.mock('@nestjs/common', () => {
  const noopDecorator = () => () => {};
  class MockLogger {
    log() {}
    debug() {}
    warn() {}
    error() {}
  }
  return {
    Injectable: noopDecorator,
    Inject: noopDecorator,
    Optional: noopDecorator,
    forwardRef: (fn: () => unknown) => fn,
    Logger: MockLogger,
    BadRequestException: Error,
    NotFoundException: Error,
    HttpException: Error,
  };
});

jest.mock('@nestjs/schedule', () => ({
  Cron: () => () => {},
  CronExpression: {
    EVERY_10_SECONDS: '*/10 * * * * *',
    EVERY_MINUTE: '0 * * * * *',
  },
}));

jest.mock('@nestjs/swagger', () => {
  const noopDecorator = () => () => {};
  return {
    ApiProperty: noopDecorator,
    ApiPropertyOptional: noopDecorator,
    ApiTags: noopDecorator,
    ApiBearerAuth: noopDecorator,
    ApiOperation: noopDecorator,
    ApiParam: noopDecorator,
    ApiResponse: noopDecorator,
  };
});

jest.mock('@azure/service-bus', () => ({
  ServiceBusClient: jest.fn(),
}));

jest.mock('../appointment/appointment.service', () => ({
  AppointmentService: class {},
}));

jest.mock('../twilio/twilio.service', () => ({
  TwilioService: class {},
}));

describe('SchedulerService — parallel agent calling', () => {
  const origEnv = { ...process.env };

  type MockAgent = {
    _id: string;
    id: string;
    name: string;
    twilioPhoneNumber: string;
    twilioPhoneNumberExt: string;
    status: AgentStatus;
    startTime: Date | null;
    endTime: Date | null;
  };

  let agentsInDb: MockAgent[];
  let queuedMessages: Array<{ messageId: string; body: Record<string, any> }>;
  let completedMessageIds: string[];
  let abandonedMessageIds: string[];
  let createReceiverMock: jest.Mock;
  let prismaMock: any;
  let appointmentServiceMock: any;
  let twilioServiceMock: any;
  let mongoServiceMock: any;
  let service: SchedulerService;

  const makeAppointmentPayload = (id: number, patientId: string) => ({
    appointmentId: id,
    patient: {
      patientId,
      patientName: `Patient ${patientId}`,
    },
    benefitsInfo: {
      Preventive: { question: 'Preventive coverage?', rule: '' },
    },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...origEnv,
      SERVICE_BUS_CONNECTION_STRING:
        'Endpoint=sb://test.servicebus.windows.net/;SharedAccessKeyName=Root;SharedAccessKey=secret',
      SERVICE_BUS_QUEUE_NAME: 'appointments-queue',
      SSN_ENCRYPTION_KEY:
        '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    };
    delete process.env.NO_OF_AGENTS;

    agentsInDb = [];
    queuedMessages = [];
    completedMessageIds = [];
    abandonedMessageIds = [];

    createReceiverMock = jest.fn().mockImplementation(() => ({
      receiveMessages: jest
        .fn()
        .mockImplementation(async (maxCount: number) => {
          return queuedMessages.splice(0, maxCount);
        }),
      completeMessage: jest.fn().mockImplementation(async (msg: any) => {
        completedMessageIds.push(msg.messageId);
      }),
      abandonMessage: jest.fn().mockImplementation(async (msg: any) => {
        abandonedMessageIds.push(msg.messageId);
        queuedMessages.unshift(msg);
      }),
      deadLetterMessage: jest.fn().mockResolvedValue(undefined),
      close: jest.fn().mockResolvedValue(undefined),
    }));

    (ServiceBusClient as unknown as jest.Mock).mockImplementation(() => ({
      createReceiver: createReceiverMock,
      close: jest.fn().mockResolvedValue(undefined),
    }));

    prismaMock = {
      client: jest.fn().mockResolvedValue({
        orm: {
          Agent: {
            where: jest.fn().mockImplementation((filter: any) => ({
              all: jest.fn().mockImplementation(async () =>
                agentsInDb.filter((a) =>
                  filter.status ? a.status === filter.status : true,
                ),
              ),
              update: jest.fn().mockResolvedValue(undefined),
            })),
          },
        },
      }),
      withIds: jest.fn((val: any) => val),
    };

    const rawOrTransformedCollection = {
      findOne: jest.fn().mockResolvedValue(null),
      deleteMany: jest.fn().mockResolvedValue({ deletedCount: 0 }),
      insertOne: jest.fn().mockResolvedValue({ insertedId: 'mongo-doc-id' }),
    };

    const agentMongoCollection = {
      findOneAndUpdate: jest
        .fn()
        .mockImplementation(async (filter: any, update: any) => {
          const targetId = String(filter._id);
          const found = agentsInDb.find(
            (a) => a.id === targetId && a.status === filter.status,
          );
          if (!found) return null;
          Object.assign(found, update.$set);
          return { ...found };
        }),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
    };

    mongoServiceMock = {
      getDb: jest.fn().mockResolvedValue({
        collection: jest.fn().mockImplementation((name: string) => {
          if (name === 'Agent') return agentMongoCollection;
          return rawOrTransformedCollection;
        }),
      }),
      getSubrinaAppointmentsCollectionName: jest
        .fn()
        .mockReturnValue('sabrina_appointments'),
      appointmentsCollection: jest
        .fn()
        .mockResolvedValue(rawOrTransformedCollection),
      deleteVerificationData: jest.fn().mockResolvedValue(undefined),
    };

    twilioServiceMock = {
      hasActiveCallForAgent: jest.fn().mockReturnValue(false),
    };

    appointmentServiceMock = {
      create: jest.fn().mockResolvedValue({}),
    };

    service = new SchedulerService(
      prismaMock,
      appointmentServiceMock,
      twilioServiceMock,
      mongoServiceMock,
    );
  });

  afterEach(async () => {
    await service.onModuleDestroy();
    process.env = origEnv;
  });

  it('picks up the next queued call on an available READY agent while another agent is IN_PROGRESS', async () => {
    agentsInDb = [
      {
        _id: '507f1f77bcf86cd799439011',
        id: '507f1f77bcf86cd799439011',
        name: 'Agent 1',
        twilioPhoneNumber: '5550001111',
        twilioPhoneNumberExt: '+1',
        status: AgentStatus.IN_PROGRESS,
        startTime: new Date(),
        endTime: null,
      },
      {
        _id: '507f1f77bcf86cd799439012',
        id: '507f1f77bcf86cd799439012',
        name: 'Agent 2',
        twilioPhoneNumber: '5550002222',
        twilioPhoneNumberExt: '+1',
        status: AgentStatus.READY,
        startTime: null,
        endTime: null,
      },
    ];
    twilioServiceMock.hasActiveCallForAgent.mockImplementation(
      (id: string) => id === '507f1f77bcf86cd799439011',
    );

    queuedMessages = [
      { messageId: 'msg-2', body: makeAppointmentPayload(102, 'P-102') },
      { messageId: 'msg-3', body: makeAppointmentPayload(103, 'P-103') },
    ];

    await service.handleCron();

    expect(appointmentServiceMock.create).toHaveBeenCalledTimes(1);
    expect(appointmentServiceMock.create).toHaveBeenCalledWith(
      expect.objectContaining({
        appointmentId: 102,
        InsuranceCompany_Phone: '5550002222',
      }),
      '507f1f77bcf86cd799439012',
    );
    expect(completedMessageIds).toEqual(['msg-2']);
    // msg-3 stays untouched in the Service Bus queue for when an agent finishes
    expect(queuedMessages).toHaveLength(1);
    expect(queuedMessages[0].messageId).toBe('msg-3');
    expect(agentsInDb[0].status).toBe(AgentStatus.IN_PROGRESS);
    expect(agentsInDb[1].status).toBe(AgentStatus.IN_PROGRESS);
  });

  it('dispatches multiple calls concurrently across all READY agents in parallel', async () => {
    agentsInDb = [
      {
        _id: '507f1f77bcf86cd799439011',
        id: '507f1f77bcf86cd799439011',
        name: 'Agent 1',
        twilioPhoneNumber: '5550001111',
        twilioPhoneNumberExt: '+1',
        status: AgentStatus.READY,
        startTime: null,
        endTime: null,
      },
      {
        _id: '507f1f77bcf86cd799439012',
        id: '507f1f77bcf86cd799439012',
        name: 'Agent 2',
        twilioPhoneNumber: '5550002222',
        twilioPhoneNumberExt: '+1',
        status: AgentStatus.READY,
        startTime: null,
        endTime: null,
      },
    ];

    queuedMessages = [
      { messageId: 'msg-1', body: makeAppointmentPayload(201, 'P-201') },
      { messageId: 'msg-2', body: makeAppointmentPayload(202, 'P-202') },
    ];

    let inFlightCalls = 0;
    let maxConcurrentInFlight = 0;
    appointmentServiceMock.create.mockImplementation(async () => {
      inFlightCalls++;
      maxConcurrentInFlight = Math.max(maxConcurrentInFlight, inFlightCalls);
      await new Promise((r) => setTimeout(r, 25));
      inFlightCalls--;
      return {};
    });

    await service.handleCron();

    expect(appointmentServiceMock.create).toHaveBeenCalledTimes(2);
    expect(maxConcurrentInFlight).toBe(2);
    expect(completedMessageIds.sort()).toEqual(['msg-1', 'msg-2']);
    expect(agentsInDb.every((a) => a.status === AgentStatus.IN_PROGRESS)).toBe(
      true,
    );
  });

  it('does not read or remove messages from Service Bus when all agents are busy', async () => {
    agentsInDb = [
      {
        _id: '507f1f77bcf86cd799439011',
        id: '507f1f77bcf86cd799439011',
        name: 'Agent 1',
        twilioPhoneNumber: '5550001111',
        twilioPhoneNumberExt: '+1',
        status: AgentStatus.IN_PROGRESS,
        startTime: new Date(),
        endTime: null,
      },
    ];
    twilioServiceMock.hasActiveCallForAgent.mockReturnValue(true);
    queuedMessages = [
      { messageId: 'msg-wait', body: makeAppointmentPayload(301, 'P-301') },
    ];

    await service.handleCron();

    expect(createReceiverMock).not.toHaveBeenCalled();
    expect(queuedMessages).toHaveLength(1);
    expect(appointmentServiceMock.create).not.toHaveBeenCalled();
  });

  it('immediately picks up the next call when a busy agent finishes and is released', async () => {
    agentsInDb = [
      {
        _id: '507f1f77bcf86cd799439011',
        id: '507f1f77bcf86cd799439011',
        name: 'Agent 1',
        twilioPhoneNumber: '5550001111',
        twilioPhoneNumberExt: '+1',
        status: AgentStatus.IN_PROGRESS,
        startTime: new Date(),
        endTime: null,
      },
      {
        _id: '507f1f77bcf86cd799439012',
        id: '507f1f77bcf86cd799439012',
        name: 'Agent 2',
        twilioPhoneNumber: '5550002222',
        twilioPhoneNumberExt: '+1',
        status: AgentStatus.IN_PROGRESS,
        startTime: new Date(),
        endTime: null,
      },
    ];
    // Agent 1's call just ended; Agent 2 is still actively on a call
    twilioServiceMock.hasActiveCallForAgent.mockImplementation(
      (id: string) => id === '507f1f77bcf86cd799439012',
    );
    queuedMessages = [
      { messageId: 'msg-next', body: makeAppointmentPayload(350, 'P-350') },
    ];

    const released = await service.releaseAgent('507f1f77bcf86cd799439011');
    expect(released).toBe(true);
    expect(agentsInDb[0].status).toBe(AgentStatus.READY);

    await service.handleCron();

    expect(appointmentServiceMock.create).toHaveBeenCalledTimes(1);
    expect(appointmentServiceMock.create).toHaveBeenCalledWith(
      expect.objectContaining({ appointmentId: 350 }),
      '507f1f77bcf86cd799439011',
    );
    expect(completedMessageIds).toEqual(['msg-next']);
    expect(agentsInDb[0].status).toBe(AgentStatus.IN_PROGRESS);
    expect(agentsInDb[1].status).toBe(AgentStatus.IN_PROGRESS);
  });

  it('releases agent back to READY and abandons message to Service Bus if call initiation fails', async () => {
    agentsInDb = [
      {
        _id: '507f1f77bcf86cd799439011',
        id: '507f1f77bcf86cd799439011',
        name: 'Agent 1',
        twilioPhoneNumber: '5550001111',
        twilioPhoneNumberExt: '+1',
        status: AgentStatus.READY,
        startTime: null,
        endTime: null,
      },
    ];
    queuedMessages = [
      { messageId: 'msg-err', body: makeAppointmentPayload(401, 'P-401') },
    ];
    appointmentServiceMock.create.mockRejectedValueOnce(
      new Error('Twilio network error'),
    );

    await service.handleCron();

    expect(agentsInDb[0].status).toBe(AgentStatus.READY);
    expect(abandonedMessageIds).toEqual(['msg-err']);
    expect(completedMessageIds).toEqual([]);
    expect(queuedMessages).toHaveLength(1);
  });
});
