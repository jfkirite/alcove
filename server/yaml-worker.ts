import { parentPort, workerData } from 'node:worker_threads'
import { parse } from 'yaml'
parentPort!.postMessage(JSON.stringify(parse(workerData, { maxAliasCount: 200 })))
