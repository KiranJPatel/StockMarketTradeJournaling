import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Client, Connection, WorkflowNotFoundError } from "@temporalio/client";

/**
 * apps/core never runs workflow or activity code — it only starts
 * workflows and sends signals, via this thin client wrapper. The actual
 * BrokerSyncWorkflow/CorporateActionReconciliationWorkflow definitions
 * and their activities live in apps/workflows, a separate deployable
 * (architecture doc §22: "apps/workflows ... do not implement these as
 * BullMQ jobs"). Not connectable/testable in this environment — no
 * running Temporal server here — so this class is structurally complete
 * but unexercised beyond typechecking.
 */
@Injectable()
export class TemporalClientService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TemporalClientService.name);
  private connection: Connection | null = null;
  private client: Client | null = null;

  constructor(private readonly config: ConfigService) {}

  async onModuleInit(): Promise<void> {
    this.connection = await Connection.connect({
      address: this.config.get<string>("TEMPORAL_ADDRESS", "localhost:7233"),
    });
    this.client = new Client({
      connection: this.connection,
      namespace: this.config.get<string>("TEMPORAL_NAMESPACE", "default"),
    });
    this.logger.log("Connected to Temporal");
  }

  async onModuleDestroy(): Promise<void> {
    await this.connection?.close();
  }

  getClient(): Client {
    if (!this.client) throw new Error("TemporalClientService used before onModuleInit ran");
    return this.client;
  }

  get taskQueue(): string {
    return this.config.get<string>("TEMPORAL_TASK_QUEUE", "broker-sync");
  }

  /** True if a workflow with this ID is currently running — used to
   * distinguish "already syncing, that's fine" from a genuine start
   * failure when triggerSync collides with an in-flight run. */
  async isRunning(workflowId: string): Promise<boolean> {
    try {
      const handle = this.getClient().workflow.getHandle(workflowId);
      const description = await handle.describe();
      return description.status.name === "RUNNING";
    } catch (error) {
      if (error instanceof WorkflowNotFoundError) return false;
      throw error;
    }
  }
}
