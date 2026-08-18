import { Module } from "@nestjs/common";
import { CommunityController } from "./community.controller";
import { CommunityService } from "./community.service";

// PrismaService comes from the @Global() CommonModule (imported once in
// AppModule) — not redeclared here.
@Module({
  controllers: [CommunityController],
  providers: [CommunityService],
})
export class CommunityModule {}
