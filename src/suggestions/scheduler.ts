import type { DatabaseSync } from "node:sqlite";
import type { RunYtDlp } from "../download/ytdlp.ts";
import { insertSuggestions } from "../store/suggestions.ts";
import { getTopic, listDueTopics, markTopicSearched, type Topic } from "../store/topics.ts";
import { searchTopic } from "./search.ts";

/** How often the scheduler looks for due topics. */
export const SCHEDULER_CHECK_MS = 60 * 60 * 1000;

export type SchedulerDeps = {
  db: DatabaseSync;
  run: RunYtDlp;
  now: () => Date;
  log: (m: string) => void;
  checkEveryMs?: number;
};

/**
 * Start the suggestions scheduler. Every search runs on one serial promise
 * chain so no two searches ever overlap: seeds queue behind a running daily
 * pass. Per-topic errors are logged and recorded on the topic, never thrown.
 */
export function startSuggestionScheduler(deps: SchedulerDeps): {
  seed(topicId: number): Promise<void>;
  runDue(): Promise<void>;
  stop(): void;
} {
  const { db, run, now, log } = deps;
  const checkEveryMs = deps.checkEveryMs ?? SCHEDULER_CHECK_MS;

  let chain: Promise<void> = Promise.resolve();
  const enqueue = (task: () => Promise<void>): Promise<void> => {
    const next = chain.then(task);
    // Absorb failures so the chain keeps serving later tasks.
    chain = next.catch(() => {});
    return next;
  };

  const searchAndStore = async (topic: Topic, mode: "relevance" | "date"): Promise<void> => {
    const { results, error } = await searchTopic(run, topic.query, mode);
    if (error !== null) {
      log(`suggestion search failed for topic ${topic.id} (${topic.query}): ${error}`);
    } else {
      insertSuggestions(db, topic.id, results, now());
    }
    markTopicSearched(db, topic.id, { seeded: mode === "relevance", error }, now());
  };

  const seed = (topicId: number): Promise<void> =>
    enqueue(async () => {
      const topic = getTopic(db, topicId);
      if (topic === null || topic.status !== "active") {
        return;
      }
      await searchAndStore(topic, "relevance");
    });

  const runDue = (): Promise<void> =>
    enqueue(async () => {
      for (const { topic, mode } of listDueTopics(db, now())) {
        await searchAndStore(topic, mode);
      }
    });

  const tick = () => {
    runDue().catch(() => {});
  };
  tick();
  const timer = setInterval(tick, checkEveryMs);
  timer.unref();

  return {
    seed,
    runDue,
    stop: () => {
      clearInterval(timer);
    },
  };
}
