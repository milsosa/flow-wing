import { setTimeout as sleep } from 'node:timers/promises';
import { createFlow, createRunner, logTo } from '@flow-wing/core';
import { Keyv } from 'keyv';
import pThrottle from 'p-throttle';
import { pino as makeLogger } from 'pino';
import { caching } from './cache.ts';
import { limits, type Limit } from './limit.ts';
import { locks } from './lock.ts';
import { measure } from './measure.ts';

interface Withdrawal {
  account: string;
  currency: string;
  amount: number;
}
const tenPerSecond: Limit = pThrottle({ limit: 10, interval: 1000 })((work) => work());

export async function together() {
  const lines: string[] = [];
  const pino = () => makeLogger({}, { write: (line: string) => void lines.push(line) });
  const saved = { loads: 0, changes: 0, busy: 0, most: 0 };
  const loadRate = async (_: string) => {
    saved.loads++;
    await sleep(5);
    return 1.1;
  };
  const changeBalance = async (_: Withdrawal & { rate: number }) => {
    saved.changes++;
    saved.most = Math.max(saved.most, ++saved.busy);
    await sleep(5);
    saved.busy--;
  };
  // the sample
  const runner = createRunner({ hooks: [logTo(pino()), measure] });
  return { lines, runner, withdraw, saved };
}
