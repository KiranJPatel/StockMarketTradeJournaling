import { INestApplication, Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../generated/prisma-client";

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    // Driver-adapter mode (see schema.prisma generator block): Prisma's
    // query planning runs as WASM, actual SQL execution goes through the
    // `pg` pool below. No native query-engine binary involved.
    super({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
    this.logger.log("Connected to database");
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /** Registers Nest's shutdown hooks so `app.close()` also closes Prisma's
   * connection pool — otherwise the process can hang on SIGTERM in
   * containers waiting for a pool that never releases. */
  async enableShutdownHooks(app: INestApplication): Promise<void> {
    process.on("beforeExit", () => {
      void app.close();
    });
  }
}
