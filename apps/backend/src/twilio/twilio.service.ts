import { BadRequestException, HttpException, Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import twilio from 'twilio';
import { v4 as uuidv4 } from 'uuid';
import FormData from 'form-data';
import { AgentDto } from 'src/schedular/dto/agent.dto';

const accountSid = (process.env.TWILIO_ACCOUNT_SID ?? '').trim();
const authToken = (process.env.TWILIO_AUTH_TOKEN ?? '').trim();
const fromNumber = process.env.TWILIO_PHONE_NUMBER;
const backendBaseUrl = process.env.BACKEND_URL;
const apiToken = process.env.VERIFICATIONS_API_TOKEN?.trim();

const client = twilio(accountSid, authToken);

/** In-memory map: call SID → stream context when Twilio omits query params on the WebSocket URL. */
export type CallStreamContext = {
  PatientID: string;
  AppointmentID: string | null;
  AgentId: string;
};

const callSidToStreamContext = new Map<string, CallStreamContext>();

@Injectable()
export class TwilioService {
  private readonly logger = new Logger(TwilioService.name);
  private twilioClient: ReturnType<typeof twilio> | null = null;
  private cachedCredsKey = '';
  /** Verification calls already redirected into a barge conference (idempotent bridge). */
  private readonly verificationCallsBridgedToConference = new Set<string>();

  private getClient() {
    const sid = (process.env.TWILIO_ACCOUNT_SID ?? accountSid ?? '').trim();
    const token = (process.env.TWILIO_AUTH_TOKEN ?? authToken ?? '').trim();
    const key = `${sid}:${token}`;
    if (!this.twilioClient || this.cachedCredsKey !== key) {
      this.twilioClient = twilio(sid, token);
      this.cachedCredsKey = key;
    }
    return this.twilioClient;
  }

  private getFromNumber(): string | undefined {
    return process.env.TWILIO_PHONE_NUMBER?.trim() || fromNumber;
  }

  private getBackendBaseUrl(): string | undefined {
    return process.env.BACKEND_URL?.trim() || backendBaseUrl;
  }

  /**
   * Resolve payeeId + optional appointmentId for an outbound call from its Twilio call SID.
   * Used when the media stream WebSocket URL omits query params.
   */
  getStreamContextForCall(callSid: string | null) {
    if (!callSid?.trim()) return null;

    return callSidToStreamContext.get(callSid) ?? null;
  }

  hasActiveCallForAgent(agentId: string | null | undefined): boolean {
    const target = agentId?.trim();
    if (!target) return false;
    for (const ctx of callSidToStreamContext.values()) {
      if (ctx.AgentId === target) {
        return true;
      }
    }
    return false;
  }

  removeStreamContext(callSid: string | null) {
    if (!callSid?.trim()) return;

    callSidToStreamContext.delete(callSid);
    this.verificationCallsBridgedToConference.delete(callSid.trim());
  }

  /** @deprecated Prefer getStreamContextForCall */
  getPayeeIdForCall(callSid: string | null): string | null {
    return this.getStreamContextForCall(callSid)?.PatientID ?? null;
  }

  /**
   * Legacy step prompts (TwiML /twilio/step flow only). Main EVA flow uses media-stream + getNextConversationTurn.
   * Reena from Went Dentals; collects coverage, deductible, copay, validity. Values stored as $ for dollars, % for percent.
   */
  steps: string[] = [
    'Hi, I am Reena from Went Dentals. How are you doing today?',
    'I want to verify the benefits of a patient.',
    'Can I get the coverage?',
    'Can you provide the deductible?',
    'What is the copay?',
    'What is the validity of the insurance?',
    "Thank you for confirming the details. That's all I have. Have a good day.",
  ];

  /**
   * Hang up an active call by SID (e.g. when EVA has collected all details).
   */
  async hangUp(callSid: string): Promise<void> {
    if (!callSid?.trim()) return;
    await this.getClient().calls(callSid).update({ status: 'completed' });
  }

  /**
   * Redirect an in-progress call to a new TwiML URL (e.g. TPA IVR DTMF then reconnect stream).
   */
  async redirectCall(callSid: string, twimlUrl: string): Promise<void> {
    if (!callSid?.trim() || !twimlUrl?.trim()) return;
    await this.getClient().calls(callSid).update({ url: twimlUrl, method: 'POST' });
  }

  /**
   * Put an in-progress call on hold via Twilio REST: redirect to TwiML that plays hold music in a loop.
   * Note: this replaces the current TwiML (e.g. `<Connect><Stream>` ends; resume by redirecting back to your stream URL).
   */
  async putCallOnHold(callSid: string): Promise<void> {
    if (!callSid?.trim()) return;
    const activeBackendUrl = this.getBackendBaseUrl();
    if (!activeBackendUrl) {
      throw new Error('BACKEND_URL environment variable is not set.');
    }
    const base = activeBackendUrl.replace(/\/+$/, '');
    const holdUrl = `${base}/twilio/hold-music`;
    await this.getClient().calls(callSid).update({ url: holdUrl, method: 'POST' });
  }

  /** Stable conference name for a verification call SID (Twilio-safe characters only). */
  conferenceNameForCall(callSid: string): string {
    const sid = callSid.trim().replace(/\W/g, '');
    return `eva-barge-${sid}`.slice(0, 128);
  }

  /**
   * Human supervisor barge-in: dial supervisor first; when they answer, bridge the TPA leg into
   * the same conference (ends EVA media stream at bridge time). EVA should be silenced before this runs.
   */
  async bargeInSupervisor(
    callSid: string,
    supervisorPhone: string,
  ): Promise<{ conferenceName: string; supervisorCallSid: string }> {
    if (!callSid?.trim()) {
      throw new Error('callSid is required.');
    }
    const to = supervisorPhone?.trim();
    if (!to) {
      throw new Error('supervisorPhone is required.');
    }
    const activeFromNumber = this.getFromNumber();
    if (!activeFromNumber) {
      throw new Error('TWILIO_PHONE_NUMBER environment variable is not set.');
    }
    const activeBackendUrl = this.getBackendBaseUrl();
    if (!activeBackendUrl) {
      throw new Error('BACKEND_URL environment variable is not set.');
    }

    const base = activeBackendUrl.replace(/\/+$/, '');
    const conferenceName = this.conferenceNameForCall(callSid);
    const joinUrl = (role: 'verification' | 'supervisor') =>
      `${base}/twilio/conference-join?room=${encodeURIComponent(conferenceName)}&role=${role}`;

    const statusCallback = `${base}/twilio/barge-supervisor-status?verificationCallSid=${encodeURIComponent(callSid.trim())}`;

    const supervisorCall = await this.getClient().calls.create({
      to,
      from: activeFromNumber,
      url: joinUrl('supervisor'),
      method: 'GET',
      statusCallback,
      statusCallbackEvent: ['answered', 'completed'],
      statusCallbackMethod: 'POST',
    });

    this.logger.log(
      `Supervisor barge dial started verificationCallSid=${callSid} supervisorCallSid=${supervisorCall.sid} conference=${conferenceName}`,
    );

    return {
      conferenceName,
      supervisorCallSid: supervisorCall.sid,
    };
  }

  /** Move the live TPA/verification leg into the barge conference (after supervisor answers). */
  async bridgeVerificationCallToConference(
    verificationCallSid: string,
  ): Promise<void> {
    const sid = verificationCallSid?.trim();
    if (!sid) return;
    if (this.verificationCallsBridgedToConference.has(sid)) {
      return;
    }
    const activeBackendUrl = this.getBackendBaseUrl();
    if (!activeBackendUrl) {
      throw new Error('BACKEND_URL environment variable is not set.');
    }

    const base = activeBackendUrl.replace(/\/+$/, '');
    const conferenceName = this.conferenceNameForCall(sid);
    const joinUrl = `${base}/twilio/conference-join?room=${encodeURIComponent(conferenceName)}&role=verification`;

    this.verificationCallsBridgedToConference.add(sid);
    await this.getClient().calls(sid).update({
      url: joinUrl,
      method: 'GET',
    });
    this.logger.log(
      `Bridged verification call ${sid} into conference ${conferenceName}`,
    );
  }

  /**
   * Make outbound call using Twilio telephony infrastructure.
   * Stores payeeId (and optional appointmentId) by call SID for the media stream when the WS URL omits query params.
   */
  async makeCall(
    to: string,
    PatientID: string,
    AgentId: string,
    AppointmentID?: string | null,
    options?: { navigateTpaIvr?: boolean },
  ) {
    const activeFromNumber = this.getFromNumber();
    if (!activeFromNumber) {
      throw new Error('TWILIO_PHONE_NUMBER environment variable is not set.');
    }
    const activeBackendUrl = this.getBackendBaseUrl();
    if (!activeBackendUrl) {
      throw new Error('BACKEND_URL environment variable is not set.');
    }
    const base = activeBackendUrl.replace(/\/+$/, '');

    const apptId = AppointmentID?.trim();
    const apptQ = apptId ? `&appointmentId=${encodeURIComponent(apptId)}` : '';
    const modeQ = options?.navigateTpaIvr === true ? '&mode=tpa-ivr' : '';
    this.logger.log(
      `Status Callback URL: ${base}/appointments/status-callback`,
    );
    const call = await this.getClient().calls.create({
      to,
      from: activeFromNumber,
      url: `${base}/twilio/inbound-stream?patientId=${encodeURIComponent(PatientID)}${apptQ}${modeQ}`,
      record: true,
      statusCallback: `${base}/appointments/status-callback`,
      statusCallbackMethod: 'POST',
      statusCallbackEvent: ['completed'],
    });

    if (call?.sid && PatientID) {
      callSidToStreamContext.set(call.sid, {
        PatientID,
        AppointmentID: apptId || null,
        AgentId: AgentId, // Store agent ID if provided
      });
    }
    this.logger.log(`Stored context: CallSid=${call.sid}, AgentId=${AgentId}`);
    return call;
  }

  /**
   * STEP 3: Handle recording from Twilio
   * Downloads recording and forwards to verification API
   */
  async handleRecording(recordingUrl: string, PatientID: string) {
    try {
      const localPath = await this.downloadRecording(recordingUrl);

      const form = new FormData();
      form.append('file', fs.createReadStream(localPath));

      await axios.post(
        `${backendBaseUrl}/verifications/from-audio/${PatientID}`,
        form,
        {
          headers: {
            ...form.getHeaders(),
            Authorization: `Bearer ${apiToken}`,
          },
        },
      );

      // Delete local copy after upload
      fs.unlinkSync(localPath);
    } catch (err) {
      console.error('Error handling recording:', err);
      throw new HttpException('Failed to handle recording', 500);
    }
  }

  /**
   * STEP 4: Download recording from Twilio
   */
  private assertTwilioRecordingUrl(raw: string): URL {
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new BadRequestException('Invalid recording URL');
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      throw new BadRequestException('Recording URL must be https and must not include credentials');
    }
    if (parsed.hostname.toLowerCase() !== 'api.twilio.com') {
      throw new BadRequestException('Recording host is not allowed');
    }
    return parsed;
  }

  private async downloadRecording(url: string): Promise<string> {
    const recording = this.assertTwilioRecordingUrl(url);
    const uploadDir = path.join(process.cwd(), 'uploads', 'calls');
    if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

    const fileName = `${uuidv4()}.wav`;
    const filePath = path.join(uploadDir, fileName);

    const writer = fs.createWriteStream(filePath);
    const maxBytes = 25 * 1024 * 1024;

    const response = await axios({
      url: `${recording.toString()}.wav`,
      method: 'GET',
      responseType: 'stream',
      timeout: 30_000,
      maxRedirects: 0,
      maxContentLength: maxBytes,
      maxBodyLength: maxBytes,
      headers: {
        Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString('base64')}`,
      },
    });

    return new Promise((resolve, reject) => {
      response.data.pipe(writer);
      writer.on('finish', () => resolve(filePath));
      writer.on('error', reject);
    });
  }
}
