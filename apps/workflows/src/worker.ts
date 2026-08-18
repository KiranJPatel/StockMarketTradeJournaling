import "dotenv/config";
import { NativeConnection, Worker } from "@temporalio/worker";
import * as brokerActivities from "./activities/broker-activities";
import * as corporateActionActivities from "./activities/corporate-action-activities";
import { closePool } from "./infra/db";

async function run(): Promise<void> {
  const connection = await NativeConnection.connect({
    address: process.env.TEMPORAL_ADDRESS ?? "localhost:7233",
  });

  const worker = await Worker.create({
    connection,
    namespace: process.env.TEMPORAL_NAMESPACE ?? "default",
    taskQueue: process.env.TEMPORAL_TASK_QUEUE ?? "broker-sync",
    workflowsPath: require.resolve("./workflows"),
    activities: { ...brokerActivities, ...corporateActionActivities },
  });

  console.log(
    `Temporal worker started — task queue "${process.env.TEMPORAL_TASK_QUEUE ?? "broker-sync"}"`,
  );

  const shutdown = async (): Promise<void> => {
    worker.shutdown();
    await connection.close();
    await closePool();
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());

  await worker.run();
}

run().catch((error) => {
  console.error("Temporal worker failed to start", error);
  process.exit(1);
});
