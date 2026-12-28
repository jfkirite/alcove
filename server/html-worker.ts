// Turns a web page into plain text in a separate thread, so a huge page can't freeze the app.
import { parentPort, workerData } from 'node:worker_threads'
import { htmlToText } from './net.ts'
parentPort!.postMessage(htmlToText(workerData.html, workerData.base))
