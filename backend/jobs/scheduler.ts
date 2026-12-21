import cron from 'node-cron';
import { escalationJob } from './escalation.job';
import { reminderJob } from './reminder.job';

let isRunning = false;

export const initScheduler = () => {
  // Run everyday at midnight (0 0 * * *)
  cron.schedule('0 0 * * *', async () => {
    if (isRunning) {
      console.warn('[Scheduler] Previous daily job run still in progress; skipping overlap.');
      return;
    }
    isRunning = true;
    try {
      console.log('[Scheduler] Running daily jobs...');
      await escalationJob();
      await reminderJob();
    } finally {
      isRunning = false;
    }
  });

  console.log('[Scheduler] Jobs initialized.');
};
