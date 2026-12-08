import cron from 'node-cron';
import { runInstallmentReminders } from './installmentReminders';
import { sweepFirstContacts } from '../services/enquiryIntake';
import { pollJustdialEmails } from '../services/gmailWatcher';
import { alertMissingSms } from '../services/justdialIntake';
import { runEnquiryFollowUps } from './enquiryFollowUps';

const safely = (name: string, fn: () => Promise<unknown>) => () => {
  fn().catch((error) => console.error(`[jobs] ${name} failed:`, error));
};

/**
 * Registers all scheduled jobs. Called once at server startup.
 */
export const registerJobs = (): void => {
  // Every day at 9:00 AM server time
  cron.schedule('0 9 * * *', safely('installmentReminders', runInstallmentReminders));

  // WhatsApp first message: retries anything queued but not yet sent
  // (restart mid-send, transient Meta error). Normal sends go out instantly.
  cron.schedule('* * * * *', safely('firstContactSweeper', sweepFirstContacts));

  // Justdial instant emails (no-op until the Gmail API credentials are set).
  cron.schedule('*/2 * * * *', safely('gmailJustdialWatcher', pollJustdialEmails));

  // Justdial email with no matching SMS after 30 minutes → forwarder phone may be off.
  cron.schedule('*/5 * * * *', safely('justdialMissingSms', alertMissingSms));

  // Day 1/3/7 follow-ups. Render runs in UTC: 05:30 UTC = 11:00 IST.
  cron.schedule('30 5 * * *', safely('enquiryFollowUps', runEnquiryFollowUps));

  console.log(
    '⏰ Scheduled jobs registered (installment reminders 9:00; first-contact sweeper 1m; Justdial Gmail 2m; missing-SMS check 5m)'
  );
};
