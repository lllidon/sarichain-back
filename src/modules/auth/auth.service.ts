import { BadRequestException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model } from 'mongoose';
import { LoginDto } from './dto/login.dto';
import { LoginResponseDto } from './dto/login-response.dto';
import { hashPassword, verifyPassword } from './password';
import { User } from './schemas/user.schema';
import { randomUUID } from 'node:crypto';

export const tokenLifetimeSeconds = 3600;
const initialAdminUsername = 'milad';

@Injectable()
export class AuthService {
  constructor(
    @InjectModel(User.name) private readonly users: Model<User>,
    private readonly jwt: JwtService,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  private async writeLoginAudit(eventName: string, actorId?: string) {
    const now = new Date();
    try {
      await this.connection.db!.collection('audit_logs').insertOne({
        eventId: randomUUID(), eventName, actorType: 'panel_user',
        ...(actorId && { actorId }), occurredAt: now, createdAt: now,
        ...(!actorId && { metadata: { reason: 'invalid_credentials' } }),
      });
    } catch { /* Authentication must remain available if audit storage is temporarily unavailable. */ }
  }

  async migrateInitialAdmin(): Promise<void> {
    await this.users.updateOne({ username: initialAdminUsername, role: 'admin', branchId: null }, { $set: { role: 'management' } });
  }

  async initializeAdmin(password?: string): Promise<void> {
    if (!password || await this.users.exists({})) return;
    await this.users.init();
    const passwordHash = await hashPassword(password);

    // Check again after hashing. Parallel instances share the same bootstrap identity.
    if (await this.users.exists({})) return;
    try {
      await this.users.create({ username: initialAdminUsername, role: 'management', fullName: 'مدیر اصلی', type: 'management', passwordHash });
      Logger.log('Initial admin account created.', AuthService.name);
    } catch (error) {
      const duplicate = typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
      if (!duplicate || !await this.users.exists({})) throw error;
    }
  }

  async login({ phone, username, password }: LoginDto): Promise<LoginResponseDto> {
    if (Boolean(phone) === Boolean(username)) throw new BadRequestException('Provide either phone or username.');
    const user = await this.users.findOne(phone ? { phone } : { username }).select('+passwordHash').exec();
    const valid = await verifyPassword(password, user?.passwordHash);
    if (!user || user.isActive === false || !valid) {
      await this.writeLoginAudit('login_failed');
      throw new UnauthorizedException('Invalid username, phone or password');
    }
    await this.writeLoginAudit('login_succeeded', user.id);

    return {
      accessToken: await this.jwt.signAsync({ sub: user.id }, { expiresIn: tokenLifetimeSeconds }),
      tokenType: 'Bearer',
      expiresIn: tokenLifetimeSeconds,
    };
  }
}
