import { Module } from "@nestjs/common";
import { JournalController } from "./journal.controller";
import { JournalService } from "./journal.service";
import { StorageService } from "./storage.service";

// PrismaService/RedisService come from the @Global() CommonModule
// (imported once in AppModule) — not redeclared here.
@Module({
  controllers: [JournalController],
  providers: [JournalService, StorageService],
  exports: [JournalService],
})
export class JournalModule {}
