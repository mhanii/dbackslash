// @ts-check

import Metrics from '@overleaf/metrics'
import Settings from '@overleaf/settings'
import MongoUtils from '@overleaf/mongo-utils'
import { MongoClient, ObjectId } from 'mongodb'

export { ObjectId }

export const mongoClient = new MongoClient(
  Settings.mongo.url,
  Settings.mongo.options
)
const mongoDb = mongoClient.db()

export const db = {
  agentRuns: mongoDb.collection('agent_runs'),
  // the prompt of each LLM step, out of its run: a run of many steps would pass Mongo's 16 MB per document
  agentStepInputs: mongoDb.collection('agent_step_inputs'),
}

Metrics.mongodb.monitor(mongoClient)

export async function cleanupTestDatabase() {
  await MongoUtils.cleanupTestDatabase(mongoClient)
}
