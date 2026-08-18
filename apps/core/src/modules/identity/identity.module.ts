import { Module } from "@nestjs/common";
import { JwtModule } from "@nestjs/jwt";
import { PassportModule } from "@nestjs/passport";
import { IdentityController } from "./identity.controller";
import { IdentityService } from "./identity.service";
import { JwtStrategy } from "./jwt.strategy";

// PrismaService/RedisService/AuditLogService come from the @Global()
// CommonModule (imported once in AppModule) — not redeclared here.
@Module({
  imports: [PassportModule, JwtModule.register({})],
  controllers: [IdentityController],
  providers: [IdentityService, JwtStrategy],
  exports: [IdentityService],
})
export class IdentityModule {}
