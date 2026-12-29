import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { MongoService } from '../mongo/mongo.service';
import {
  passwordHistoryCount,
  passwordMaxAgeDays,
  passwordPolicyError,
  type PasswordIdentity,
} from '../common/security/password';

export type PasswordChangeReason = 'first-login' | 'expired';

export type PasswordSecurityStatus = {
  mustChangePassword: boolean;
  expired: boolean;
  changeRequired: boolean;
  reason: PasswordChangeReason | null;
  passwordChangedAt: Date | null;
};

type PasswordSecurityDoc = {
  userId: string;
  mustChangePassword: boolean;
  passwordChangedAt: Date | null;
  passwordHistory: string[];
  updatedAt: Date;
};

@Injectable()
export class PasswordSecurityService implements OnModuleInit {
  private indexesReady?: Promise<void>;

  constructor(private readonly mongo: MongoService) {}

  onModuleInit() {
    void this.collection();
  }

  private async collection() {
    const db = await this.mongo.getDb();
    const col = db.collection<PasswordSecurityDoc>('user_password_security');
    this.indexesReady ??= col
      .createIndex({ userId: 1 }, { unique: true })
      .then(() => undefined)
      .catch((err) => {
        this.indexesReady = undefined;
        throw err;
      });
    await this.indexesReady;
    return col;
  }

  assertNewPassword(password: string, identity: PasswordIdentity) {
    const error = passwordPolicyError(password, identity);
    if (error) throw new BadRequestException(error);
  }

  async recordInitialPassword(
    userId: string,
    passwordHash: string,
    mustChangePassword: boolean,
  ) {
    const col = await this.collection();
    const now = new Date();
    await col.updateOne(
      { userId },
      {
        $set: {
          mustChangePassword,
          passwordChangedAt: now,
          passwordHistory: [passwordHash],
          updatedAt: now,
        },
        $setOnInsert: { userId },
      },
      { upsert: true },
    );
  }

  /**
   * Accounts created before this policy have no record. The next login treats
   * that as a first-time password change so the new rules take effect.
   */
  async ensureRecord(userId: string, currentHash: string): Promise<PasswordSecurityDoc> {
    const col = await this.collection();
    const existing = await col.findOne({ userId });
    if (existing) return existing;
    const now = new Date();
    const doc: PasswordSecurityDoc = {
      userId,
      mustChangePassword: true,
      passwordChangedAt: null,
      passwordHistory: currentHash ? [currentHash] : [],
      updatedAt: now,
    };
    try {
      await col.insertOne(doc);
      return doc;
    } catch (err) {
      if ((err as { code?: number }).code === 11000) {
        return (await col.findOne({ userId })) ?? doc;
      }
      throw err;
    }
  }

  statusFrom(doc: PasswordSecurityDoc | null): PasswordSecurityStatus {
    if (!doc) {
      return {
        mustChangePassword: true,
        expired: false,
        changeRequired: true,
        reason: 'first-login',
        passwordChangedAt: null,
      };
    }
    const expired = this.isExpired(doc);
    const mustChangePassword = doc.mustChangePassword === true;
    const changeRequired = mustChangePassword || expired;
    return {
      mustChangePassword,
      expired,
      changeRequired,
      reason: mustChangePassword ? 'first-login' : expired ? 'expired' : null,
      passwordChangedAt: doc.passwordChangedAt ?? null,
    };
  }

  async statusFor(userId: string, currentHash?: string): Promise<PasswordSecurityStatus> {
    const doc = currentHash
      ? await this.ensureRecord(userId, currentHash)
      : await (await this.collection()).findOne({ userId });
    return this.statusFrom(doc);
  }

  async assertNotReused(userId: string, newPassword: string, currentHash: string) {
    const hashes = await this.recentHashes(userId, currentHash);
    for (const hash of hashes) {
      if (await bcrypt.compare(newPassword, hash)) {
        throw new BadRequestException('You cannot reuse a previous password');
      }
    }
  }

  async recordPasswordChange(userId: string, newHash: string, previousHash: string) {
    const col = await this.collection();
    const existing = await col.findOne({ userId });
    const history = [newHash, previousHash, ...(existing?.passwordHistory ?? [])]
      .filter((hash, index, all) => hash && all.indexOf(hash) === index)
      .slice(0, passwordHistoryCount());
    const now = new Date();
    await col.updateOne(
      { userId },
      {
        $set: {
          mustChangePassword: false,
          passwordChangedAt: now,
          passwordHistory: history,
          updatedAt: now,
        },
        $setOnInsert: { userId },
      },
      { upsert: true },
    );
  }

  private isExpired(doc: PasswordSecurityDoc): boolean {
    const maxAgeDays = passwordMaxAgeDays();
    if (maxAgeDays <= 0) return false;
    if (doc.mustChangePassword) return false;
    const changedAt = doc.passwordChangedAt ? new Date(doc.passwordChangedAt).getTime() : 0;
    if (!changedAt) return true;
    return Date.now() - changedAt > maxAgeDays * 24 * 60 * 60 * 1000;
  }

  private async recentHashes(userId: string, currentHash: string): Promise<string[]> {
    const col = await this.collection();
    const doc = await col.findOne({ userId });
    return [currentHash, ...(doc?.passwordHistory ?? [])]
      .filter((hash, index, all) => hash && all.indexOf(hash) === index)
      .slice(0, passwordHistoryCount());
  }
}
