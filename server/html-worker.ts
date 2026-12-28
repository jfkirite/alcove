// Reads a web page in a separate thread, so a huge page can't freeze the app.
import { parentPort, workerData } from 'node:worker_threads'
import { readPage } from './reader.ts'
parentPort!.postMessage(readPage(workerData.html, workerData.base))
